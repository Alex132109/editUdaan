import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import type { AppMode, Project, RunConfig, RunMode, RunState } from '../shared/types.js'
import { broadcast, clearLogs, pushLog } from './bus.js'
import { saveProjects } from './store.js'
import {
  PREVIEW_PORT,
  WORKSPACES_DIR,
  ensureDir,
  execFileSafe,
  getFreePort,
  isPortFree,
  stripAnsi,
  urlResponds,
} from './util.js'
import { isDockerAvailable, markNeedsConfig, refreshProjectStack } from './projects.js'
import { commandBinary, nodeCli, tokenizeRunCommand } from './detect.js'

interface Runtime {
  child: ChildProcess | null
  staticServer: http.Server | null
  docker: boolean
  target: string | null
  stopping: boolean
  chosenPort: number | null
}

const runtimes = new Map<string, Runtime>()
const prebuilds = new Map<string, Promise<void>>()

export function getTarget(projectId: string): string | null {
  return runtimes.get(projectId)?.target ?? null
}

export function getRuntime(projectId: string): Runtime | undefined {
  return runtimes.get(projectId)
}

function updateRun(project: Project, patch: Partial<RunState>) {
  project.run = { ...project.run, ...patch }
  saveProjects()
  broadcast({ type: 'project', project })
}

function runtime(project: Project): Runtime {
  let rt = runtimes.get(project.id)
  if (!rt) {
    rt = { child: null, staticServer: null, docker: false, target: null, stopping: false, chosenPort: null }
    runtimes.set(project.id, rt)
  }
  return rt
}

function killTree(child: ChildProcess, signal: NodeJS.Signals = 'SIGTERM') {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      child.kill()
    }
  } else {
    try {
      process.kill(-child.pid, signal)
    } catch {
      child.kill(signal)
    }
  }
}

export function isProjectRunning(project: Project): boolean {
  return project.run.status === 'running' || project.run.status === 'starting' || project.run.status === 'installing'
}

interface ProcessEntry {
  pid: number
  command: string
}

async function listCandidateProcesses(): Promise<ProcessEntry[]> {
  try {
    if (process.platform === 'win32') {
      const script =
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.Name -match '^(node|cmd|npm|pnpm|yarn|bun)(\\.exe|\\.cmd)?$' } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"
      const { stdout } = await execFileSafe(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { timeout: 20_000 },
      )
      const parsed = JSON.parse(stdout.trim() || '[]') as
        | { ProcessId?: number; CommandLine?: string }
        | Array<{ ProcessId?: number; CommandLine?: string }>
      const list = Array.isArray(parsed) ? parsed : [parsed]
      return list
        .map((entry) => ({ pid: Number(entry.ProcessId), command: String(entry.CommandLine ?? '') }))
        .filter((entry) => Number.isInteger(entry.pid) && entry.pid > 0)
    }
    const { stdout } = await execFileSafe('ps', ['-eo', 'pid=,args='], { timeout: 10_000 })
    return stdout
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(.+)$/))
      .filter((match): match is RegExpMatchArray => Boolean(match))
      .map((match) => ({ pid: Number(match[1]), command: match[2] }))
  } catch {
    return []
  }
}

function killPidTree(pid: number) {
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
    } catch {
      // Process already exited.
    }
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // Process already exited.
  }
}

/**
 * Project dev servers survive a bridge restart (for example when `tsx watch`
 * reloads). With no runtime attached, they are unreachable but keep their
 * ports and Next.js locks busy. Stop anything still running from a managed
 * workspace before the new bridge starts serving requests.
 */
export async function cleanupOrphanedProjects(projects: Project[]): Promise<number> {
  const managedRoot = path.resolve(WORKSPACES_DIR).toLowerCase()
  const dirs = projects
    .map((project) => path.resolve(project.dir))
    .filter((dir) => dir.toLowerCase().startsWith(managedRoot))
    .map((dir) => ({
      native: dir.toLowerCase() + path.sep,
      portable: dir.toLowerCase().replace(/\\/g, '/') + '/',
    }))
  if (!dirs.length) return 0

  const processes = await listCandidateProcesses()
  const stale = processes.filter((entry) => {
    if (entry.pid === process.pid) return false
    const command = entry.command.toLowerCase()
    return dirs.some(({ native, portable }) => command.includes(native) || command.includes(portable))
  })
  if (!stale.length) return 0

  const seen = new Set<number>()
  for (const entry of stale) {
    if (seen.has(entry.pid)) continue
    seen.add(entry.pid)
    killPidTree(entry.pid)
  }
  // Give Windows a moment to release the ports before the first run.
  await new Promise((resolve) => setTimeout(resolve, 900))
  return seen.size
}

export async function startProject(
  project: Project,
  options: { docker?: boolean; port?: number } = {},
): Promise<void> {
  if (isProjectRunning(project)) {
    // If the status says running/starting/installing but the runtime is gone
    // (for example after a bridge restart or a crashed dev server), clear the
    // stale state so the user can start again instead of being locked out.
    const rt = runtimes.get(project.id)
    const isActuallyAlive =
      rt && (rt.child != null || rt.staticServer != null || rt.target != null)
    if (isActuallyAlive) {
      throw new Error('This project is already running or starting.')
    }
    // Stale running state — clear it and allow a fresh start.
    updateRun(project, {
      status: 'idle',
      mode: null,
      port: null,
      url: null,
      error: null,
      startedAt: null,
    })
    pushLog(project.id, '▸ Cleared stale run state. You can start again.')
  }
  const rt = runtime(project)
  rt.stopping = false
  clearLogs(project.id)
  // Re-detect the stack so older imports (and Python projects) resolve correctly.
  refreshProjectStack(project.id)

  const config = project.runConfig?.confirmed ? project.runConfig : null
  if (!config && (project.stack.needsSetup || project.stack.mode === 'unknown')) {
    const message =
      project.setup?.phase === 'needs-config' && project.setup.detail
        ? project.setup.detail
        : 'LiveGrid needs to confirm how this project should run before starting it.'
    updateRun(project, {
      status: 'error',
      mode: null,
      error: `${message} Choose the framework, folder, and command, then press Confirm and Run.`,
    })
    pushLog(project.id, `✕ ${message}`)
    return
  }

  if (config) {
    const problem = validateRunConfig(project, config)
    if (problem) {
      markNeedsConfig(project, problem)
      updateRun(project, {
        status: 'error',
        mode: null,
        error: `${problem} Choose the setup again to fix it.`,
      })
      return
    }
  }

  const wantDocker = Boolean(options.docker && project.stack.hasCompose && isDockerAvailable())
  const automatic: RunMode =
    project.stack.mode === 'static' || project.stack.isStatic
      ? 'static'
      : project.stack.mode === 'python' || project.stack.python
        ? 'python'
        : project.stack.mode === 'java'
          ? 'java'
          : project.stack.mode === 'docker'
            ? 'docker'
            : 'host'
  const mode: RunMode = wantDocker
    ? 'docker'
    : config
      ? config.mode === 'node'
        ? 'host'
        : config.mode === 'unknown'
          ? automatic
          : config.mode
      : automatic

  const appRoot = path.join(project.dir, config?.root ?? project.stack.root ?? '')
  const runScript =
    mode === 'host' && !config?.command
      ? resolveRunScript(appRoot, config?.runScript ?? project.stack.devScript)
      : null
  const directCli =
    mode === 'host' && !config?.command && !runScript
      ? nodeCli(config?.framework ?? project.stack.framework)
      : null
  if (mode === 'host' && !runScript && !config?.command && !directCli) {
    updateRun(project, {
      status: 'error',
      mode: null,
      error:
        'No dev/start/serve script was found in package.json. Choose a custom command in Setup, or run this project with Docker.',
    })
    return
  }
  if (mode === 'host' && runScript) project.stack.devScript = runScript
  if (mode === 'python' && !config?.command && !config?.entryFile && !project.stack.pythonEntry) {
    updateRun(project, {
      status: 'error',
      mode: null,
      error:
        'This looks like a Python project, but no entry file (app.py, main.py, manage.py or a Streamlit script) was found. Choose the entry file in Setup.',
    })
    return
  }

  const preferredPort = options.port ?? config?.preferredPort ?? undefined
  if (preferredPort !== undefined) {
    if (!Number.isInteger(preferredPort) || preferredPort < 1024 || preferredPort > 65535) {
      updateRun(project, { status: 'error', mode: null, error: 'Choose a port between 1024 and 65535.' })
      return
    }
    if (!(await isPortFree(preferredPort))) {
      const message = `Port ${preferredPort} is already in use. Choose another port.`
      updateRun(project, { status: 'error', mode: null, error: message })
      pushLog(project.id, `✕ ${message}`)
      return
    }
  }

  ensureDir(path.dirname(project.dir))
  updateRun(project, {
    status: mode === 'static' ? 'starting' : 'installing',
    mode,
    error: null,
    url: null,
    port: null,
    startedAt: null,
  })
  pushLog(
    project.id,
    `▸ Starting ${project.name} in ${mode} mode${
      config ? ` · ${config.framework} in ${config.root || 'repository root'}` : ''
    }`,
  )

  if (mode === 'docker') {
    await startDocker(project, rt, preferredPort)
    return
  }
  if (mode === 'static') {
    if (config?.command) {
      await startCommand(project, rt, config.command, appRoot, preferredPort, 'Static app')
      return
    }
    await startStatic(project, rt, preferredPort, config)
    return
  }
  if (mode === 'python') {
    await startPython(project, rt, preferredPort, config)
    return
  }
  if (mode === 'java') {
    await startJava(project, rt, preferredPort, config)
    return
  }
  await startHost(project, rt, preferredPort, runScript ?? undefined, 0, config)
}

function validateRunConfig(project: Project, config: RunConfig): string | null {
  const rootAbs = path.join(project.dir, config.root)
  if (!fs.existsSync(rootAbs) || !fs.statSync(rootAbs).isDirectory()) {
    return `The configured project folder "${config.root || 'repository root'}" no longer exists.`
  }
  if (config.mode === 'node' && !fs.existsSync(path.join(rootAbs, 'package.json'))) {
    return 'The selected folder no longer has a package.json.'
  }
  if (config.mode === 'python') {
    if (!config.entryFile) return 'The Python entry file is missing from the saved setup.'
    if (!fs.existsSync(path.join(project.dir, config.entryFile))) {
      return `The entry file "${config.entryFile}" no longer exists.`
    }
  }
  if (config.mode === 'java') {
    const hasBuild = ['pom.xml', 'build.gradle', 'build.gradle.kts'].some((name) =>
      fs.existsSync(path.join(rootAbs, name)),
    )
    if (!hasBuild) return 'The selected folder no longer has a pom.xml or build.gradle.'
  }
  if (config.mode === 'docker' && !project.stack.hasCompose) {
    return 'The Docker Compose file is missing from this workspace.'
  }
  if (config.command && !tokenizeRunCommand(config.command)) {
    return 'The saved run command is not allowed.'
  }
  return null
}

/** Strip folders and Windows extensions so "./mvnw.cmd" becomes "mvnw". */
function runBinary(name: string): string {
  const base = commandBinary(name)
  if (process.platform !== 'win32') return name
  if (['npm', 'npx', 'pnpm', 'yarn', 'mvnw', 'gradlew'].includes(base)) return `${base}.cmd`
  if (['bun', 'bunx'].includes(base)) return `${base}.exe`
  if (['python', 'python3', 'py'].includes(base)) return 'python'
  return name
}

function pythonAwareTokens(command: string, venvPython: string | null): string[] | null {
  const tokens = tokenizeRunCommand(command)
  if (!tokens) return null
  if (!venvPython) return tokens
  const base = commandBinary(tokens[0])
  if (['python', 'python3', 'py'].includes(base)) return [venvPython, ...tokens.slice(1)]
  if (base === 'django-admin') return [venvPython, '-m', 'django', ...tokens.slice(1)]
  if (['uvicorn', 'flask', 'streamlit'].includes(base)) {
    return [venvPython, '-m', tokens[0], ...tokens.slice(1)]
  }
  return tokens
}

function startStatic(
  project: Project,
  rt: Runtime,
  preferredPort?: number,
  config?: RunConfig | null,
): Promise<void> {
  return new Promise(async (resolve) => {
    try {
      const port = preferredPort ?? (await getFreePort())
      const rootDir = path.resolve(project.dir, config?.root ?? project.stack.root ?? '')
      const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
        let filePath = path.join(rootDir, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''))
        if (urlPath === '/' || urlPath === '') filePath = path.join(rootDir, 'index.html')
        if (!filePath.startsWith(rootDir)) {
          res.writeHead(403).end('Forbidden')
          return
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
          filePath = path.join(filePath, 'index.html')
        }
        if (!fs.existsSync(filePath) && !path.extname(urlPath)) {
          filePath = path.join(rootDir, 'index.html')
        }
        if (!fs.existsSync(filePath)) {
          res.writeHead(404, { 'content-type': 'text/html' })
          res.end('<h1>404</h1><p>File not found in this static project.</p>')
          return
        }
        const ext = path.extname(filePath).toLowerCase()
        const types: Record<string, string> = {
          '.html': 'text/html; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.js': 'text/javascript; charset=utf-8',
          '.mjs': 'text/javascript; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.webp': 'image/webp',
          '.gif': 'image/gif',
          '.ico': 'image/x-icon',
          '.woff': 'font/woff',
          '.woff2': 'font/woff2',
          '.ttf': 'font/ttf',
          '.txt': 'text/plain; charset=utf-8',
          '.map': 'application/json',
        }
        res.writeHead(200, {
          'content-type': types[ext] ?? 'application/octet-stream',
          'cache-control': 'no-store',
        })
        fs.createReadStream(filePath).pipe(res)
      })
      server.listen(port, '127.0.0.1', async () => {
        rt.staticServer = server
        rt.target = `http://127.0.0.1:${port}`
        rt.chosenPort = port
        updateRun(project, {
          status: 'running',
          mode: 'static',
          port,
          url: rt.target,
          startedAt: new Date().toISOString(),
        })
        pushLog(project.id, `✓ Static site live at ${rt.target}`)
        resolve()
      })
      server.on('error', (error) => {
        updateRun(project, { status: 'error', error: error.message })
        pushLog(project.id, `✕ Static server error: ${error.message}`)
        resolve()
      })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      updateRun(project, { status: 'error', error: detail })
      resolve()
    }
  })
}

async function startCommand(
  project: Project,
  rt: Runtime,
  command: string,
  cwd: string,
  preferredPort: number | undefined,
  label: string,
  venvPython: string | null = null,
): Promise<void> {
  const tokens = pythonAwareTokens(command, venvPython)
  if (!tokens) {
    updateRun(project, { status: 'error', mode: null, error: 'The saved run command is not allowed.' })
    return
  }
  try {
    if (!fs.existsSync(cwd)) {
      updateRun(project, { status: 'error', error: `The configured project folder "${cwd}" does not exist.` })
      return
    }
    const port = preferredPort ?? (await getFreePort())
    rt.chosenPort = port
    updateRun(project, { status: 'starting', port, url: `http://127.0.0.1:${port}` })

    const bin = runBinary(tokens[0])
    const args = tokens.slice(1).map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '')}"` : arg))
    pushLog(project.id, `$ ${bin} ${args.join(' ')}`)
    const child = spawn(bin, args, {
      cwd,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: '127.0.0.1',
        BROWSER: 'none',
        PYTHONUNBUFFERED: '1',
        FORCE_COLOR: '0',
      },
      windowsHide: true,
      detached: process.platform !== 'win32',
      shell: process.platform === 'win32',
    })
    rt.child = child

    let lastErrorLine = ''
    const bufferLines = (data: Buffer) => {
      for (const line of stripAnsi(data.toString()).split('\n')) {
        if (!line.trim()) continue
        pushLog(project.id, line)
        if (/EINVAL|readlink|⨯|\berror:/i.test(line)) lastErrorLine = line.trim()
      }
    }
    child.stdout?.on('data', bufferLines)
    child.stderr?.on('data', bufferLines)
    child.on('error', (error) => {
      pushLog(project.id, `✕ ${label} failed: ${error.message}`)
      updateRun(project, { status: 'error', error: error.message })
    })
    child.on('close', (code) => {
      if (rt.child === child) rt.child = null
      if (rt.stopping) return
      const detail = lastErrorLine ? `: ${lastErrorLine.slice(0, 240)}` : '. Check the console.'
      pushLog(project.id, `▸ ${label} exited with code ${code ?? 'unknown'}`)
      updateRun(project, {
        status: 'error',
        error: `${label} stopped unexpectedly (exit code ${code ?? 'unknown'})${detail}`,
      })
      rt.target = null
    })

    void waitForReady(project, rt)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    pushLog(project.id, `✕ ${label} failed: ${detail}`)
    updateRun(project, { status: 'error', mode: null, error: `${label} could not start. ${detail}` })
  }
}

function startJava(
  project: Project,
  rt: Runtime,
  preferredPort?: number,
  config?: RunConfig | null,
): Promise<void> {
  const appDir = path.join(project.dir, config?.root ?? project.stack.root ?? '')
  if (config?.command) {
    return startCommand(project, rt, config.command, appDir, preferredPort, 'Java app')
  }
  const tool =
    config?.javaTool ??
    (fs.existsSync(path.join(appDir, 'build.gradle')) || fs.existsSync(path.join(appDir, 'build.gradle.kts'))
      ? 'gradle'
      : 'maven')
  return (async () => {
    try {
      const port = preferredPort ?? (await getFreePort())
      rt.chosenPort = port
      const candidates =
        tool === 'maven'
          ? ['mvnw.cmd', 'mvnw']
          : ['gradlew.bat', 'gradlew']
      const wrapper = candidates.find((name) => fs.existsSync(path.join(appDir, name)))
      const bin =
        wrapper ??
        (tool === 'maven' ? 'mvn' : 'gradle')
      const args =
        tool === 'maven'
          ? ['spring-boot:run', `-Dspring-boot.run.arguments=--server.port=${port}`]
          : ['bootRun', `--args=--server.port=${port}`]
      updateRun(project, { status: 'starting', port, url: `http://127.0.0.1:${port}` })
      pushLog(project.id, `▸ Starting Spring Boot with ${tool} on port ${port}…`)
      pushLog(project.id, `$ ${bin} ${args.join(' ')}`)
      const child = spawn(bin, args, {
        cwd: appDir,
        env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '0' },
        windowsHide: true,
        detached: process.platform !== 'win32',
        shell: process.platform === 'win32',
      })
      rt.child = child
      let lastErrorLine = ''
      const bufferLines = (data: Buffer) => {
        for (const line of stripAnsi(data.toString()).split('\n')) {
          if (!line.trim()) continue
          pushLog(project.id, line)
          if (/\berror\b|BUILD FAILED|Exception/i.test(line)) lastErrorLine = line.trim()
        }
      }
      child.stdout?.on('data', bufferLines)
      child.stderr?.on('data', bufferLines)
      child.on('error', (error) => {
        pushLog(project.id, `✕ Java process error: ${error.message}`)
        updateRun(project, { status: 'error', error: error.message })
      })
      child.on('close', (code) => {
        if (rt.child === child) rt.child = null
        if (rt.stopping) return
        const detail = lastErrorLine ? `: ${lastErrorLine.slice(0, 240)}` : '. Check the console.'
        pushLog(project.id, `▸ Java process exited with code ${code ?? 'unknown'}`)
        updateRun(project, {
          status: 'error',
          error: `The Spring Boot app stopped unexpectedly (exit code ${code ?? 'unknown'})${detail}`,
        })
        rt.target = null
      })
      void waitForReady(project, rt)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      pushLog(project.id, `✕ Java start failed: ${detail}`)
      updateRun(project, {
        status: 'error',
        mode: null,
        error: `Java could not start this project. ${detail}. Make sure Java and ${
          tool === 'maven' ? 'Maven' : 'Gradle'
        } are installed, or run it with Docker.`,
      })
    }
  })()
}

function readPackageScripts(projectDir: string): Record<string, string> {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8')) as {
      scripts?: Record<string, unknown>
    }
    const scripts: Record<string, string> = {}
    for (const [name, value] of Object.entries(pkg.scripts ?? {})) {
      if (typeof value === 'string' && value.trim()) scripts[name] = value
    }
    return scripts
  } catch {
    return {}
  }
}

/** Resolve the npm script name to run. Handles older imports that stored a command like "next dev". */
function resolveRunScript(projectDir: string, candidate: string | null | undefined): string | null {
  const scripts = readPackageScripts(projectDir)
  const names = Object.keys(scripts)
  const value = candidate?.trim()
  if (value) {
    if (scripts[value]) return value
    const byCommand = names.find((name) => scripts[name].trim() === value)
    if (byCommand) return byCommand
  }
  for (const name of ['dev', 'start', 'serve']) {
    if (scripts[name]) return name
  }
  return names.find((name) => /^(dev|start|serve)([:.-]|$)/i.test(name)) ?? null
}

function packageManagerCommand(manager: Project['stack']['packageManager']): string {
  if (manager === 'pnpm') return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  if (manager === 'yarn') return process.platform === 'win32' ? 'yarn.cmd' : 'yarn'
  if (manager === 'bun') return process.platform === 'win32' ? 'bun.exe' : 'bun'
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

/** Run a framework's CLI directly when package.json has no dev script. */
function packageExec(manager: Project['stack']['packageManager']): { bin: string; prefix: string[] } {
  if (manager === 'pnpm') return { bin: packageManagerCommand('pnpm'), prefix: ['exec'] }
  if (manager === 'yarn') return { bin: packageManagerCommand('yarn'), prefix: ['exec'] }
  if (manager === 'bun') return { bin: packageManagerCommand('bun'), prefix: ['x'] }
  return { bin: process.platform === 'win32' ? 'npx.cmd' : 'npx', prefix: [] }
}

function runStreaming(
  project: Project,
  command: string,
  args: string[],
  cwd: string,
  label: string,
): Promise<number> {
  return new Promise((resolve) => {
    pushLog(project.id, `$ ${command} ${args.join(' ')}`)
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, BROWSER: 'none', CI: '', FORCE_COLOR: '0' },
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    child.stdout?.on('data', (data: Buffer) => {
      for (const line of stripAnsi(data.toString()).split('\n')) if (line.trim()) pushLog(project.id, line)
    })
    child.stderr?.on('data', (data: Buffer) => {
      for (const line of stripAnsi(data.toString()).split('\n')) if (line.trim()) pushLog(project.id, line)
    })
    child.on('error', (error) => {
      pushLog(project.id, `✕ ${label} failed: ${error.message}`)
      resolve(1)
    })
    child.on('close', (code) => resolve(code ?? 0))
  })
}

function pythonCommand(): string {
  return process.platform === 'win32' ? 'python' : 'python3'
}

/** Virtual environments live outside the project folder so they never end up in git. */
function venvDirFor(project: Project): string {
  return path.join(WORKSPACES_DIR, '.venvs', path.basename(project.dir))
}

function pythonModuleTarget(appRoot: string, entryAbs: string): string {
  const rel = path.relative(appRoot, entryAbs).replace(/\\/g, '/')
  const dotted = rel
    .replace(/\.py$/i, '')
    .split('/')
    .filter(Boolean)
    .join('.')
  return dotted.endsWith('.__init__') ? dotted.slice(0, -'.__init__'.length) : dotted
}

/** Create the project virtualenv and install its Python dependencies when they changed. */
async function ensurePythonEnv(
  project: Project,
  appDir: string,
): Promise<string | null> {
  const venvDir = venvDirFor(project)
  const venvPython = path.join(
    venvDir,
    process.platform === 'win32' ? 'Scripts' : 'bin',
    process.platform === 'win32' ? 'python.exe' : 'python3',
  )
  const requirementsPath = path.join(appDir, 'requirements.txt')
  const pyprojectPath = path.join(appDir, 'pyproject.toml')
  const pipfilePath = path.join(appDir, 'Pipfile')
  const marker = path.join(venvDir, '.lg-deps-ok')
  let markerRoot = ''
  try {
    markerRoot = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').split('|')[0] : ''
  } catch {
    markerRoot = ''
  }

  try {
    if (!fs.existsSync(venvPython)) {
      updateRun(project, { status: 'installing', mode: 'python' })
      pushLog(project.id, '▸ Creating a Python virtual environment…')
      const { stdout, stderr } = await execFileSafe(pythonCommand(), ['-m', 'venv', venvDir], {
        cwd: appDir,
        timeout: 300_000,
      })
      for (const line of (stdout + stderr).split('\n')) if (line.trim()) pushLog(project.id, line)
      if (!fs.existsSync(venvPython)) {
        throw new Error('Could not create a Python virtual environment. Is Python installed and on PATH?')
      }
    }

    const depFiles = [requirementsPath, pyprojectPath].filter((file) => fs.existsSync(file))
    const newestDep = depFiles.reduce((newest, file) => Math.max(newest, fs.statSync(file).mtimeMs), 0)
    const markerTime = fs.existsSync(marker) ? fs.statSync(marker).mtimeMs : 0
    const needsInstall = depFiles.length > 0 && (markerRoot !== appDir || newestDep > markerTime)
    if (!needsInstall && fs.existsSync(pipfilePath)) {
      pushLog(
        project.id,
        '▸ Pipfile found. LiveGrid does not install Pipenv dependencies automatically — use Docker or install them into the workspace venv if the app fails to import.',
      )
    }

    if (needsInstall) {
      updateRun(project, { status: 'installing', mode: 'python' })
      if (fs.existsSync(requirementsPath)) {
        pushLog(project.id, '▸ Installing Python dependencies from requirements.txt…')
        const { stdout, stderr } = await execFileSafe(
          venvPython,
          ['-m', 'pip', 'install', '-r', requirementsPath, '--disable-pip-version-check', '--quiet'],
          { cwd: appDir, timeout: 900_000, maxBuffer: 32 * 1024 * 1024 },
        )
        for (const line of (stdout + stderr).split('\n')) if (line.trim()) pushLog(project.id, line)
      } else if (fs.existsSync(pyprojectPath)) {
        pushLog(project.id, '▸ Installing Python dependencies from pyproject.toml…')
        const { stdout, stderr } = await execFileSafe(
          venvPython,
          ['-m', 'pip', 'install', '-e', '.', '--disable-pip-version-check', '--quiet'],
          { cwd: appDir, timeout: 900_000, maxBuffer: 32 * 1024 * 1024 },
        )
        for (const line of (stdout + stderr).split('\n')) if (line.trim()) pushLog(project.id, line)
      }
      fs.writeFileSync(marker, `${appDir}|${Date.now()}`)
      pushLog(project.id, '✓ Python dependencies installed')
    }
    return venvPython
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    pushLog(project.id, `✕ Python dependencies failed: ${detail}`)
    updateRun(project, {
      status: 'error',
      mode: null,
      error: `Python dependencies could not be installed. ${detail}`,
    })
    return null
  }
}

async function startPython(
  project: Project,
  rt: Runtime,
  preferredPort?: number,
  config?: RunConfig | null,
): Promise<void> {
  const appDir = path.join(project.dir, config?.root ?? project.stack.root ?? '')
  const entry = config?.entryFile ?? project.stack.pythonEntry
  if (!entry) {
    updateRun(project, { status: 'error', mode: null, error: 'No Python entry file was found in this project.' })
    return
  }
  const entryAbs = path.join(project.dir, entry)
  if (!fs.existsSync(entryAbs)) {
    updateRun(project, {
      status: 'error',
      mode: null,
      error: `The Python entry file "${entry}" was not found. Choose it again in Setup.`,
    })
    return
  }

  const venvPython = await ensurePythonEnv(project, appDir)
  if (!venvPython || rt.stopping) return

  if (config?.command) {
    await startCommand(project, rt, config.command, appDir, preferredPort, 'Python app', venvPython)
    return
  }

  try {
    const port = preferredPort ?? (await getFreePort())
    rt.chosenPort = port
    updateRun(project, { status: 'starting', mode: 'python', port, url: `http://127.0.0.1:${port}` })

    const module = config?.pythonModule ?? project.stack.pythonModule ?? 'plain'
    const appVar = config?.pythonApp ?? project.stack.pythonApp ?? 'app'
    const entryRel = path.relative(appDir, entryAbs).replace(/\\/g, '/')
    const target = pythonModuleTarget(appDir, entryAbs)

    let args: string[]
    if (module === 'django') {
      args = [entryRel, 'runserver', `127.0.0.1:${port}`]
    } else if (module === 'flask') {
      args = [
        '-m',
        'flask',
        '--app',
        `${target}:${appVar}`,
        'run',
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
      ]
    } else if (module === 'fastapi') {
      args = ['-m', 'uvicorn', `${target}:${appVar}`, '--host', '127.0.0.1', '--port', String(port)]
    } else if (module === 'streamlit') {
      args = [
        '-m',
        'streamlit',
        'run',
        entryRel,
        '--server.port',
        String(port),
        '--server.address',
        '127.0.0.1',
        '--server.headless',
        'true',
        '--server.enableCORS',
        'false',
        '--server.enableXsrfProtection',
        'false',
        '--browser.gatherUsageStats',
        'false',
      ]
    } else {
      args = [entryRel]
    }

    pushLog(project.id, `$ ${venvPython} ${args.join(' ')}`)
    const child = spawn(venvPython, args, {
      cwd: appDir,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', PYTHONUNBUFFERED: '1', FORCE_COLOR: '0' },
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    rt.child = child

    const bufferLines = (data: Buffer) => {
      for (const line of stripAnsi(data.toString()).split('\n')) {
        if (!line.trim()) continue
        pushLog(project.id, line)
      }
    }
    child.stdout?.on('data', bufferLines)
    child.stderr?.on('data', bufferLines)
    child.on('error', (error) => {
      pushLog(project.id, `✕ Python process error: ${error.message}`)
      updateRun(project, { status: 'error', error: error.message })
    })
    child.on('close', (code) => {
      if (rt.child === child) rt.child = null
      if (rt.stopping) return
      pushLog(project.id, `▸ Python process exited with code ${code ?? 'unknown'}`)
      updateRun(project, {
        status: 'error',
        error: `The Python app stopped unexpectedly (exit code ${code ?? 'unknown'}). Check the console.`,
      })
      rt.target = null
    })

    void waitForReady(project, rt)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    pushLog(project.id, `✕ Python start failed: ${detail}`)
    updateRun(project, {
      status: 'error',
      mode: null,
      error: `Python could not start this project. ${detail}`,
    })
  }
}

async function startHost(
  project: Project,
  rt: Runtime,
  preferredPort?: number,
  scriptName?: string,
  attempt = 0,
  config: RunConfig | null = null,
): Promise<void> {
  const appDir = path.join(project.dir, config?.root ?? project.stack.root ?? '')
  const manager = config?.packageManager ?? project.stack.packageManager ?? 'npm'
  const framework = config?.framework ?? project.stack.framework
  const script = scriptName ?? resolveRunScript(appDir, config?.runScript ?? project.stack.devScript)
  const cli = script ? null : nodeCli(framework)
  if (!script && !cli && !config?.command) {
    updateRun(project, {
      status: 'error',
      error: 'No dev/start/serve script was found in package.json.',
    })
    return
  }
  const pm = packageManagerCommand(manager)

  const nodeModules = path.join(appDir, 'node_modules')
  const needsInstall = !fs.existsSync(nodeModules)

  if (needsInstall) {
    updateRun(project, { status: 'installing', mode: 'host' })
    pushLog(project.id, `▸ Installing dependencies${config?.root ? ` in ${config.root}` : ''}…`)
    const installArgs = manager === 'npm' ? ['install', '--no-audit', '--no-fund'] : ['install']
    const code = await runStreaming(project, pm, installArgs, appDir, 'Dependency install')
    if (code !== 0) {
      updateRun(project, {
        status: 'error',
        error: 'Dependency installation failed. Check the console for details.',
      })
      return
    }
    pushLog(project.id, '✓ Dependencies installed')
  }

  if (rt.stopping) return
  if (config?.command) {
    await startCommand(project, rt, config.command, appDir, preferredPort, 'Dev server')
    return
  }

  const port = preferredPort ?? (await getFreePort())
  rt.chosenPort = port
  updateRun(project, { status: 'starting', port, url: `http://127.0.0.1:${port}` })

  const extra: string[] = []
  if (framework === 'Next.js') extra.push('-p', String(port), '-H', '127.0.0.1')
  else if (framework === 'Astro') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (framework === 'Nuxt') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (framework === 'Angular') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (framework === 'Vue') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (['React + Vite', 'Vue + Vite', 'Svelte', 'SvelteKit', 'Vite'].includes(framework)) {
    extra.push('--host', '127.0.0.1', '--port', String(port), '--strictPort')
  }

  let bin = pm
  let args: string[]
  if (script) {
    args = manager === 'yarn' || manager === 'bun'
      ? ['run', script, ...extra]
      : ['run', script, '--', ...extra]
  } else if (cli) {
    const runner = packageExec(manager)
    bin = runner.bin
    args = [...runner.prefix, cli.bin, ...cli.args, ...extra]
  } else {
    return
  }

  pushLog(project.id, `$ ${bin} ${args.join(' ')}`)
  const child = spawn(bin, args, {
    cwd: appDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      BROWSER: 'none',
      FORCE_COLOR: '0',
    },
    windowsHide: true,
    detached: process.platform !== 'win32',
    shell: process.platform === 'win32',
  })
  rt.child = child

  let lastErrorLine = ''
  const bufferLines = (data: Buffer) => {
    for (const line of stripAnsi(data.toString()).split('\n')) {
      if (!line.trim()) continue
      pushLog(project.id, line)
      const trimmed = line.trim()
      if (/EINVAL|readlink|⨯|\berror:/i.test(trimmed)) lastErrorLine = trimmed
      // The chosen port is authoritative. Dev output often contains other URLs
      // (for example Next's "existing server at :3000" message), and those must
      // never overwrite the port the user asked for.
    }
  }
  child.stdout?.on('data', bufferLines)
  child.stderr?.on('data', bufferLines)
  child.on('error', (error) => {
    pushLog(project.id, `✕ Dev server error: ${error.message}`)
    updateRun(project, { status: 'error', error: error.message })
  })
  child.on('close', (code) => {
    if (rt.child === child) rt.child = null
    if (rt.stopping) return
    pushLog(project.id, `▸ Dev server exited with code ${code ?? 'unknown'}`)
    // OneDrive can turn files inside .next into cloud placeholders; Next's
    // readlink() then fails with EINVAL. Clear the cache and retry once.
    if (
      attempt === 0 &&
      framework === 'Next.js' &&
      /readlink|EINVAL/i.test(lastErrorLine)
    ) {
      pushLog(project.id, '▸ Clearing the .next build cache and restarting…')
      try {
        fs.rmSync(path.join(appDir, '.next'), {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 250,
        })
        rt.target = null
        void startHost(project, rt, preferredPort, script ?? undefined, attempt + 1, config)
        return
      } catch (error) {
        pushLog(
          project.id,
          `✕ Could not clear .next: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
    const detail = lastErrorLine
      ? `: ${lastErrorLine.length > 240 ? `${lastErrorLine.slice(0, 237)}…` : lastErrorLine}`
      : '. Check the console.'
    updateRun(project, {
      status: 'error',
      error: `The dev server stopped unexpectedly (exit code ${code ?? 'unknown'})${detail}`,
    })
    rt.target = null
  })

  void waitForReady(project, rt)
}

async function waitForReady(project: Project, rt: Runtime) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    if (rt.stopping || project.run.status === 'error' || project.run.status === 'stopped') return
    const port = rt.chosenPort ?? project.run.port
    if (port) {
      const url = `http://127.0.0.1:${port}`
      if (await urlResponds(url)) {
        rt.target = url
        updateRun(project, {
          status: 'running',
          mode: project.run.mode ?? 'host',
          port,
          url,
          error: null,
          startedAt: new Date().toISOString(),
        })
        pushLog(project.id, `✓ Dev server live at ${url}`)
        broadcast({ type: 'preview-ready', projectId: project.id })
        return
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  if (!rt.stopping && project.run.status !== 'error' && project.run.status !== 'stopped') {
    updateRun(project, {
      status: 'error',
      error: 'The server did not respond in time. It may still be compiling — check the console and try Run again.',
    })
    pushLog(project.id, '✕ Timed out waiting for the dev server to respond.')
  }
}

/**
 * Build the Compose images right after a project is imported, so the first Run starts quickly.
 * Docker's layer cache is reused when compose up runs later.
 */
export function prebuildDocker(project: Project): Promise<void> {
  if (!project.stack.hasCompose || !isDockerAvailable()) return Promise.resolve()
  const existing = prebuilds.get(project.id)
  if (existing) return existing

  const task = (async () => {
    pushLog(project.id, '▸ Pre-building Docker images so the first run starts faster…')
    const started = Date.now()
    try {
      const { stdout, stderr } = await execFileSafe('docker', ['compose', 'build'], {
        cwd: project.dir,
        timeout: 1_800_000,
        maxBuffer: 32 * 1024 * 1024,
      })
      for (const line of (stdout + stderr).split('\n')) if (line.trim()) pushLog(project.id, line)
      const seconds = Math.max(1, Math.round((Date.now() - started) / 1000))
      pushLog(project.id, `✓ Docker image ready in ${seconds}s — Run will start quickly`)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      pushLog(project.id, `Docker prebuild warning: ${detail}`)
    } finally {
      prebuilds.delete(project.id)
    }
  })()
  prebuilds.set(project.id, task)
  return task
}

/** Wait for an in-flight prebuild so we never run two Docker builds at once. */
export function awaitPrebuild(projectId: string): Promise<void> {
  return prebuilds.get(projectId) ?? Promise.resolve()
}

async function resolveComposePort(projectDir: string): Promise<number | null> {
  const candidates = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']
  for (const name of candidates) {
    const file = path.join(projectDir, name)
    if (!fs.existsSync(file)) continue
    const text = fs.readFileSync(file, 'utf8')
    const matches = [...text.matchAll(/^\s*-\s*["']?(?:[0-9.]+:)?(\d{2,5}):(\d{2,5})["']?\s*$/gm)]
    for (const match of matches) {
      const published = Number(match[1])
      if (published >= 1024) return published
    }
  }
  return null
}

async function startDocker(project: Project, rt: Runtime, preferredPort?: number): Promise<void> {
  try {
    await awaitPrebuild(project.id)
    updateRun(project, { status: 'installing', mode: 'docker' })
    pushLog(project.id, '▸ Running docker compose up -d --build …')
    const { stdout, stderr } = await execFileSafe(
      'docker',
      ['compose', 'up', '-d', '--build'],
      { cwd: project.dir, timeout: 600_000, maxBuffer: 32 * 1024 * 1024 },
    )
    for (const line of (stdout + stderr).split('\n')) if (line.trim()) pushLog(project.id, line)

    let port = preferredPort && preferredPort > 0 ? preferredPort : await resolveComposePort(project.dir)
    if (!port) {
      try {
        const ps = await execFileSafe('docker', ['compose', 'ps', '--format', 'json'], {
          cwd: project.dir,
          timeout: 20_000,
        })
        const first = ps.stdout.trim().split('\n').filter(Boolean)[0]
        if (first) {
          const parsed = JSON.parse(first)
          const publishers = parsed.Publishers ?? []
          const published = publishers.find((p: { PublishedPort?: number }) => p.PublishedPort)
          if (published) port = Number(published.PublishedPort)
        }
      } catch {
        // ignore
      }
    }
    if (!port) port = 3000
    rt.chosenPort = port
    rt.docker = true
    const url = `http://127.0.0.1:${port}`
    updateRun(project, { status: 'starting', port, url })
    void (async () => {
      const deadline = Date.now() + 120_000
      while (Date.now() < deadline) {
        if (rt.stopping) return
        if (await urlResponds(url)) {
          rt.target = url
          updateRun(project, {
            status: 'running',
            mode: 'docker',
            port,
            url,
            startedAt: new Date().toISOString(),
          })
          pushLog(project.id, `✓ Container live at ${url}`)
          broadcast({ type: 'preview-ready', projectId: project.id })
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
      if (!rt.stopping) {
        updateRun(project, {
          status: 'error',
          error: `The container is running but nothing responded at ${url}. Check the compose port mapping.`,
        })
      }
    })()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    pushLog(project.id, `✕ Docker start failed: ${detail}`)
    updateRun(project, {
      status: 'error',
      error: `Docker could not start this project. ${detail}`,
    })
  }
}

export async function stopProject(project: Project): Promise<void> {
  const rt = runtimes.get(project.id)
  if (!rt) {
    updateRun(project, { status: 'stopped', mode: null, port: null, url: null, error: null, startedAt: null })
    return
  }
  rt.stopping = true
  // Drop the preview target and run status first: the editor unmounts the
  // iframe immediately, and any request still in flight gets the friendly
  // "not running" page instead of ECONNREFUSED from a closed port.
  rt.target = null
  rt.chosenPort = null
  updateRun(project, {
    status: 'stopped',
    mode: null,
    port: null,
    url: null,
    error: null,
    startedAt: null,
  })
  pushLog(project.id, '▸ Stopping project…')
  if (rt.child) {
    const child = rt.child
    rt.child = null
    killTree(child)
    // Escalate if the dev server ignores SIGTERM, so the port is really freed.
    const escalate = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) killTree(child, 'SIGKILL')
    }, 2000)
    escalate.unref?.()
    child.once('close', () => clearTimeout(escalate))
  }
  if (rt.staticServer) {
    const staticServer = rt.staticServer
    rt.staticServer = null
    // close() waits for every open connection. Preview keep-alive or aborted
    // in-flight requests can keep it waiting forever (the old Stop hang), so
    // destroy them and never block the Stop request for more than a moment.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      timer.unref?.()
      staticServer.close(() => {
        clearTimeout(timer)
        resolve()
      })
      staticServer.closeAllConnections?.()
    })
  }
  if (rt.docker) {
    rt.docker = false
    try {
      await execFileSafe('docker', ['compose', 'down'], { cwd: project.dir, timeout: 120_000 })
      pushLog(project.id, '✓ Docker compose stopped')
    } catch (error) {
      pushLog(project.id, `Docker stop warning: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  pushLog(project.id, '■ Stopped')
}

export function disposeRuntime(projectId: string) {
  runtimes.delete(projectId)
}

export async function cleanupAll() {
  for (const projectId of runtimes.keys()) {
    const rt = runtimes.get(projectId)
    if (!rt) continue
    rt.stopping = true
    if (rt.child) killTree(rt.child)
    if (rt.staticServer) rt.staticServer.close()
  }
}

export { PREVIEW_PORT }

