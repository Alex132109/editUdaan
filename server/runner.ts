import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, type ChildProcess } from 'node:child_process'
import type { Project, RunMode, RunState } from '../shared/types.js'
import { broadcast, clearLogs, pushLog } from './bus.js'
import { saveProjects } from './store.js'
import {
  PREVIEW_PORT,
  ensureDir,
  execFileSafe,
  getFreePort,
  stripAnsi,
  urlResponds,
} from './util.js'
import { isDockerAvailable } from './projects.js'

interface Runtime {
  child: ChildProcess | null
  staticServer: http.Server | null
  docker: boolean
  target: string | null
  stopping: boolean
  chosenPort: number | null
}

const runtimes = new Map<string, Runtime>()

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

function killTree(child: ChildProcess) {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      child.kill()
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill('SIGTERM')
    }
  }
}

export function isProjectRunning(project: Project): boolean {
  return project.run.status === 'running' || project.run.status === 'starting' || project.run.status === 'installing'
}

export async function startProject(
  project: Project,
  options: { docker?: boolean; port?: number } = {},
): Promise<void> {
  if (isProjectRunning(project)) {
    throw new Error('This project is already running or starting.')
  }
  const rt = runtime(project)
  rt.stopping = false
  clearLogs(project.id)

  const wantDocker = Boolean(options.docker && project.stack.hasCompose && isDockerAvailable())
  const mode: RunMode = wantDocker
    ? 'docker'
    : project.stack.isStatic
      ? 'static'
      : 'host'

  if (mode === 'host' && !project.stack.devScript) {
    updateRun(project, {
      status: 'error',
      mode: null,
      error: 'No dev/start script found in package.json. This project cannot be launched on the host.',
    })
    return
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
  pushLog(project.id, `▸ Starting ${project.name} in ${mode} mode`)

  if (mode === 'static') {
    await startStatic(project, rt, options.port)
    return
  }
  if (mode === 'docker') {
    await startDocker(project, rt, options.port)
    return
  }
  await startHost(project, rt, options.port)
}

function startStatic(project: Project, rt: Runtime, preferredPort?: number): Promise<void> {
  return new Promise(async (resolve) => {
    try {
      const port = await getFreePort(preferredPort)
      const server = http.createServer((req, res) => {
        const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
        let filePath = path.join(project.dir, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ''))
        if (urlPath === '/' || urlPath === '') filePath = path.join(project.dir, 'index.html')
        if (!filePath.startsWith(project.dir)) {
          res.writeHead(403).end('Forbidden')
          return
        }
        if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
          filePath = path.join(filePath, 'index.html')
        }
        if (!fs.existsSync(filePath) && !path.extname(urlPath)) {
          filePath = path.join(project.dir, 'index.html')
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

function packageManagerCommand(manager: Project['stack']['packageManager']): string {
  if (manager === 'pnpm') return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  if (manager === 'yarn') return process.platform === 'win32' ? 'yarn.cmd' : 'yarn'
  if (manager === 'bun') return process.platform === 'win32' ? 'bun.exe' : 'bun'
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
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

async function startHost(project: Project, rt: Runtime, preferredPort?: number): Promise<void> {
  const manager = project.stack.packageManager ?? 'npm'
  const script = project.stack.devScript!
  const pm = packageManagerCommand(manager)

  const nodeModules = path.join(project.dir, 'node_modules')
  const needsInstall = !fs.existsSync(nodeModules)

  if (needsInstall) {
    updateRun(project, { status: 'installing', mode: 'host' })
    pushLog(project.id, '▸ Installing dependencies…')
    const installArgs = manager === 'npm' ? ['install', '--no-audit', '--no-fund'] : ['install']
    const code = await runStreaming(project, pm, installArgs, project.dir, 'Dependency install')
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
  const port = await getFreePort(preferredPort && preferredPort > 1024 ? preferredPort : undefined)
  rt.chosenPort = port
  updateRun(project, { status: 'starting', port, url: `http://127.0.0.1:${port}` })

  const framework = project.stack.framework
  const extra: string[] = []
  if (framework === 'Next.js') extra.push('-p', String(port), '-H', '127.0.0.1')
  else if (framework === 'Astro') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (framework === 'Nuxt') extra.push('--port', String(port), '--host', '127.0.0.1')
  else if (['React + Vite', 'Vue + Vite', 'Svelte', 'SvelteKit', 'Vite'].includes(framework)) {
    extra.push('--host', '127.0.0.1', '--port', String(port), '--strictPort')
  }

  const args = manager === 'yarn' || manager === 'bun'
    ? ['run', script, ...extra]
    : ['run', script, '--', ...extra]

  pushLog(project.id, `$ ${pm} ${args.join(' ')}`)
  const child = spawn(pm, args, {
    cwd: project.dir,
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

  const bufferLines = (data: Buffer) => {
    for (const line of stripAnsi(data.toString()).split('\n')) {
      if (!line.trim()) continue
      pushLog(project.id, line)
      const match = line.match(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)/i)
      if (match) {
        const detected = Number(match[1])
        if (detected && project.run.port !== detected) {
          rt.chosenPort = detected
          updateRun(project, { port: detected, url: `http://127.0.0.1:${detected}` })
        }
      }
    }
  }
  child.stdout?.on('data', bufferLines)
  child.stderr?.on('data', bufferLines)
  child.on('error', (error) => {
    pushLog(project.id, `✕ Dev server error: ${error.message}`)
    updateRun(project, { status: 'error', error: error.message })
  })
  child.on('close', (code) => {
    if (rt.stopping) return
    pushLog(project.id, `▸ Dev server exited with code ${code ?? 'unknown'}`)
    updateRun(project, {
      status: 'error',
      error: `The dev server stopped unexpectedly (exit code ${code ?? 'unknown'}). Check the console.`,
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
          mode: 'host',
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
    updateRun(project, { status: 'stopped', mode: null, port: null, url: null, error: null })
    return
  }
  rt.stopping = true
  pushLog(project.id, '▸ Stopping project…')
  if (rt.child) {
    killTree(rt.child)
    rt.child = null
  }
  if (rt.staticServer) {
    await new Promise<void>((resolve) => rt.staticServer?.close(() => resolve()))
    rt.staticServer = null
  }
  if (rt.docker) {
    try {
      await execFileSafe('docker', ['compose', 'down'], { cwd: project.dir, timeout: 120_000 })
      pushLog(project.id, '✓ Docker compose stopped')
    } catch (error) {
      pushLog(project.id, `Docker stop warning: ${error instanceof Error ? error.message : String(error)}`)
    }
    rt.docker = false
  }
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
  pushLog(project.id, '■ Stopped')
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
