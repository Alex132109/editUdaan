import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as cheerio from 'cheerio'
import type {
  AppMode,
  PackageManager,
  Project,
  PythonModule,
  RunConfig,
  RunConfigInput,
  SetupOptions,
  SetupState,
  StackInfo,
} from '../shared/types.js'
import {
  applyRunConfig,
  configFromApp,
  detectProject,
  hasComposeFile,
  isAllowedCommand,
  languageForConfig,
  stackFromDetection,
} from './detect.js'
import { addProject, getProject, listProjects, saveProjects } from './store.js'
import { broadcast, pushLog } from './bus.js'
import {
  SAMPLE_APP_DIR,
  WORKSPACES_DIR,
  execFileSafe,
  normalizeRepoSource,
  safeJoin,
  slugify,
  stripAnsi,
  todayIso,
  uniqueDir,
  ensureDir,
} from './util.js'
import { currentBranch, ensureGitRepo, ensureInitialCommit } from './gitops.js'

let dockerAvailable = false

export async function detectDocker(): Promise<boolean> {
  try {
    await execFileSafe('docker', ['--version'], { timeout: 5000 })
    dockerAvailable = true
  } catch {
    dockerAvailable = false
  }
  return dockerAvailable
}

export function isDockerAvailable(): boolean {
  return dockerAvailable
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

export function detectStack(dir: string): StackInfo {
  return stackFromDetection(detectProject(dir), dir, dockerAvailable)
}

interface SetupRun {
  cancelled: boolean
  child: ChildProcess | null
}

const setupRuns = new Map<string, SetupRun>()
const setupSaveTimers = new Map<string, ReturnType<typeof setTimeout>>()

function emptySetup(): SetupState {
  return {
    phase: 'cloning',
    percent: 0,
    repoPercent: 0,
    depsPercent: 0,
    message: 'Preparing workspace…',
    detail: null,
    startedAt: todayIso(),
    finishedAt: null,
    error: null,
  }
}

function updateSetup(project: Project, patch: Partial<SetupState>, persist = false) {
  project.setup = { ...(project.setup ?? emptySetup()), ...patch }
  if (persist) saveProjects()
  broadcast({ type: 'project', project })
}

/** Progress arrives several times per second; write state.json at most once a second. */
function scheduleSetupSave(project: Project) {
  if (setupSaveTimers.has(project.id)) return
  const timer = setTimeout(() => {
    setupSaveTimers.delete(project.id)
    saveProjects()
  }, 1000)
  timer.unref?.()
  setupSaveTimers.set(project.id, timer)
}

function clearSetupSave(projectId: string) {
  const timer = setupSaveTimers.get(projectId)
  if (timer) clearTimeout(timer)
  setupSaveTimers.delete(projectId)
}

function killProcessTree(child: ChildProcess) {
  if (!child.pid) {
    child.kill()
    return
  }
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
    } catch {
      child.kill()
    }
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

/**
 * Stop an in-flight clone or dependency install. Used when the user deletes a
 * card while it is still setting up, so Windows releases the folder.
 */
export async function cancelSetup(projectId: string): Promise<void> {
  const run = setupRuns.get(projectId)
  clearSetupSave(projectId)
  if (!run) return
  run.cancelled = true
  const child = run.child
  if (!child) return
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2500)
    timer.unref?.()
    child.once('close', () => {
      clearTimeout(timer)
      resolve()
    })
    killProcessTree(child)
  })
}

function shortLine(value: string, max = 110): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function repoPercentFor(stage: string, percent: number): number {
  if (stage === 'counting objects' || stage === 'compressing objects') return 2 + percent * 0.08
  if (stage === 'receiving objects') return 10 + percent * 0.7
  return 80 + percent * 0.2
}

function cloneFailure(stderr: string): string {
  const lines = stderr
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
  const fatal = [...lines].reverse().find((line) => /^(fatal|error):/i.test(line))
  return shortLine(fatal ?? lines[lines.length - 1] ?? 'git clone failed', 240)
}

function runGitClone(
  project: Project,
  run: SetupRun,
  source: string,
  destination: string,
  branch?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = ['clone', '--progress', '--depth', '1']
    if (branch) args.push('--branch', branch)
    args.push(source, destination)
    updateSetup(
      project,
      {
        phase: 'cloning',
        message: 'Downloading repository…',
        detail: `git clone ${shortLine(source, 80)}`,
      },
      true,
    )
    const child = spawn('git', args, {
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
    run.child = child
    let stderr = ''
    const handle = (data: Buffer) => {
      // Keep \r so git's progress updates stay separate lines.
      const text = data.toString().replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      stderr = (stderr + text).slice(-8000)
      for (const raw of text.split(/[\r\n]+/)) {
        const line = raw.trim()
        if (!line) continue
        const match = line.match(
          /^(Counting objects|Compressing objects|Receiving objects|Resolving deltas):\s+(\d+)%/i,
        )
        if (match) {
          const repoPercent = Math.min(99, Math.round(repoPercentFor(match[1].toLowerCase(), Number(match[2]))))
          updateSetup(project, {
            phase: 'cloning',
            repoPercent,
            percent: Math.round(repoPercent * 0.45),
            message: 'Downloading repository…',
            detail: shortLine(line),
          })
          scheduleSetupSave(project)
        } else if (/^(Cloning into|remote:)/i.test(line)) {
          updateSetup(project, { detail: shortLine(line) })
          scheduleSetupSave(project)
        }
      }
    }
    child.stdout?.on('data', handle)
    child.stderr?.on('data', handle)
    child.on('error', (error) => {
      run.child = null
      reject(error)
    })
    child.on('close', (code) => {
      run.child = null
      if (run.cancelled) {
        reject(new Error('Import cancelled.'))
        return
      }
      if (code === 0) resolve()
      else reject(new Error(cloneFailure(stderr)))
    })
  })
}

function packageManagerCommand(manager: Project['stack']['packageManager']): string {
  if (manager === 'pnpm') return process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  if (manager === 'yarn') return process.platform === 'win32' ? 'yarn.cmd' : 'yarn'
  if (manager === 'bun') return process.platform === 'win32' ? 'bun.exe' : 'bun'
  return process.platform === 'win32' ? 'npm.cmd' : 'npm'
}

function runSetupCommand(
  project: Project,
  run: SetupRun,
  command: string,
  args: string[],
  cwd: string,
  label: string,
  onLine?: (line: string) => void,
): Promise<number> {
  return new Promise((resolve) => {
    pushLog(project.id, `$ ${command} ${args.join(' ')}`)
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, BROWSER: 'none', CI: '', FORCE_COLOR: '0' },
      windowsHide: true,
      shell: process.platform === 'win32',
    })
    run.child = child
    const handle = (data: Buffer) => {
      for (const raw of stripAnsi(data.toString()).split(/[\r\n]+/)) {
        const line = raw.trim()
        if (!line) continue
        pushLog(project.id, line)
        onLine?.(line)
      }
    }
    child.stdout?.on('data', handle)
    child.stderr?.on('data', handle)
    child.on('error', (error) => {
      run.child = null
      pushLog(project.id, `✕ ${label} failed: ${error.message}`)
      resolve(1)
    })
    child.on('close', (code) => {
      run.child = null
      resolve(code ?? 0)
    })
  })
}

function installEstimate(elapsedMs: number): number {
  // npm does not report a percentage. Ease toward 95% so the bar keeps moving
  // without claiming the install is done before the process exits.
  return Math.min(95, Math.round(95 * (1 - Math.exp(-elapsedMs / 75_000))))
}

async function installNodeDependencies(
  project: Project,
  run: SetupRun,
  root: string,
  manager: PackageManager,
): Promise<void> {
  const packageManager = manager ?? 'npm'
  const command = packageManagerCommand(packageManager)
  const args = packageManager === 'npm' ? ['install', '--no-audit', '--no-fund'] : ['install']
  const cwd = path.join(project.dir, root)
  const where = root ? ` in ${root}` : ''
  updateSetup(
    project,
    {
      phase: 'installing',
      percent: 45,
      depsPercent: 0,
      message: 'Installing dependencies…',
      detail: `$ ${command} ${args.join(' ')}`,
      error: null,
    },
    true,
  )
  pushLog(project.id, `▸ Installing ${packageManager} dependencies${where}…`)
  const started = Date.now()
  const timer = setInterval(() => {
    if (run.cancelled) return
    const depsPercent = installEstimate(Date.now() - started)
    updateSetup(project, {
      depsPercent,
      percent: Math.round(45 + depsPercent * 0.55),
    })
    scheduleSetupSave(project)
  }, 1000)
  timer.unref?.()
  try {
    const code = await runSetupCommand(
      project,
      run,
      command,
      args,
      cwd,
      'Dependency install',
      (line) => {
        if (/(added|removed|changed|packages|resolved|progress|downloaded|reused|ideal tree|reify|audited)/i.test(line)) {
          updateSetup(project, { detail: shortLine(line) })
          scheduleSetupSave(project)
        }
      },
    )
    if (run.cancelled) throw new Error('Import cancelled.')
    if (code !== 0) throw new Error('Dependency installation failed. Open the workspace console for details.')
    updateSetup(project, { depsPercent: 100, percent: 100 })
    pushLog(project.id, '✓ Dependencies installed')
  } finally {
    clearInterval(timer)
  }
}

interface ImportRunOptions {
  rawSource: string
  isRemote: boolean
  destination: string
  branch?: string
  onReady?: (project: Project) => void
}

async function runImport(project: Project, options: ImportRunOptions): Promise<void> {
  const run = setupRuns.get(project.id)
  if (!run) return
  let cloned = false
  try {
    if (options.isRemote) {
      await runGitClone(project, run, options.rawSource, options.destination, options.branch)
      cloned = true
    } else if (fs.existsSync(options.rawSource) && fs.statSync(options.rawSource).isDirectory()) {
      if (fs.existsSync(path.join(options.rawSource, '.git'))) {
        await runGitClone(project, run, options.rawSource, options.destination, options.branch)
        cloned = true
      } else {
        updateSetup(
          project,
          {
            phase: 'cloning',
            message: 'Copying local folder…',
            detail: shortLine(options.rawSource),
          },
          true,
        )
        pushLog(project.id, `▸ Copying ${options.rawSource}`)
        await fs.promises.cp(options.rawSource, options.destination, {
          recursive: true,
          filter: (src) => {
            const name = path.basename(src)
            return !['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.output'].includes(name)
          },
        })
        cloned = true
        updateSetup(project, { repoPercent: 100, percent: 45 })
        await ensureGitRepo(options.destination)
        await ensureInitialCommit(options.destination)
      }
    } else {
      throw new Error('That folder path does not exist on this machine.')
    }

    if (run.cancelled) return
    if (!fs.existsSync(options.destination)) throw new Error('The repository could not be created.')

    await ensureGitRepo(options.destination)
    if (!options.isRemote && !fs.existsSync(path.join(options.destination, '.git', 'HEAD'))) {
      await ensureInitialCommit(options.destination)
    }

    const detection = detectProject(options.destination)
    const stack = stackFromDetection(detection, options.destination, dockerAvailable)
    project.stack = stack
    project.branch = options.branch ?? (await currentBranch(options.destination))
    updateSetup(
      project,
      {
        phase: 'cloning',
        repoPercent: 100,
        percent: 45,
        message: 'Repository downloaded',
        detail: null,
      },
      true,
    )
    pushLog(project.id, `✓ Repository ready (${stack.framework})`)

    if (detection.needsSetup || !detection.recommended) {
      project.runConfig = null
      updateSetup(
        project,
        {
          phase: 'needs-config',
          percent: 100,
          repoPercent: 100,
          depsPercent: 0,
          message: 'Choose how this project should run',
          detail: detection.reason,
          error: null,
        },
        true,
      )
      pushLog(project.id, `▸ ${detection.reason ?? 'Choose how this project should run.'}`)
      return
    }

    const app = detection.recommended
    const config = configFromApp(app)
    project.runConfig = config
    applyRunConfig(project.stack, config, options.destination)
    pushLog(
      project.id,
      `✓ Detected ${app.framework}${app.root ? ` in ${app.root}` : ''}${
        app.command ? ` · ${app.command}` : ''
      }`,
    )

    if (app.mode === 'node') {
      const appDir = path.join(options.destination, app.root)
      const needsNodeInstall = !fs.existsSync(path.join(appDir, 'node_modules'))
      if (needsNodeInstall) {
        await installNodeDependencies(project, run, app.root, app.packageManager)
      }
    }
    if (run.cancelled) return

    updateSetup(
      project,
      {
        phase: 'ready',
        percent: 100,
        repoPercent: 100,
        depsPercent: 100,
        message: 'Ready',
        detail: null,
        finishedAt: todayIso(),
        error: null,
      },
      true,
    )
    pushLog(project.id, '✓ Workspace ready')
    options.onReady?.(project)
  } catch (error) {
    if (run.cancelled) return
    const detail = error instanceof Error ? error.message : String(error)
    updateSetup(
      project,
      {
        phase: 'error',
        message: 'Setup failed',
        error: detail,
        finishedAt: todayIso(),
      },
      true,
    )
    pushLog(project.id, `✕ Setup failed: ${detail}`)
    if (!cloned) {
      try {
        fs.rmSync(options.destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch {
        // Best effort; the card can still be deleted by hand.
      }
    }
  } finally {
    clearSetupSave(project.id)
    setupRuns.delete(project.id)
  }
}

export async function importProject(options: {
  source: string
  branch?: string
  name?: string
  onReady?: (project: Project) => void
}): Promise<Project> {
  const rawSource = normalizeRepoSource(options.source)
  const isRemote = /^(https?:\/\/|git@|ssh:\/\/)/.test(rawSource)
  const baseName = slugify(options.name || path.basename(rawSource.replace(/\.git$/, '')) || 'project')
  const destination = uniqueDir(baseName)

  const project: Project = {
    id: randomUUID(),
    name: options.name || path.basename(destination),
    dir: destination,
    source: rawSource,
    branch: options.branch ?? null,
    createdAt: todayIso(),
    stack: detectStack(destination),
    run: { status: 'idle', mode: null, port: null, url: null, error: null, startedAt: null },
    setup: emptySetup(),
  }
  addProject(project)
  setupRuns.set(project.id, { cancelled: false, child: null })
  void runImport(project, {
    rawSource,
    isRemote,
    destination,
    branch: options.branch,
    onReady: options.onReady,
  })
  return project
}

export async function importDemo(): Promise<Project> {
  if (!fs.existsSync(path.join(SAMPLE_APP_DIR, 'index.html'))) {
    throw new Error('The built-in demo app is missing from this installation.')
  }
  const destination = uniqueDir('demo-landing-page')
  fs.cpSync(SAMPLE_APP_DIR, destination, { recursive: true })
  await ensureGitRepo(destination)
  await ensureInitialCommit(destination, 'import: demo landing page')

  const project: Project = {
    id: randomUUID(),
    name: 'Demo · Launchpad',
    dir: destination,
    source: 'built-in demo',
    branch: 'main',
    createdAt: todayIso(),
    stack: detectStack(destination),
    run: { status: 'idle', mode: null, port: null, url: null, error: null, startedAt: null },
  }
  addProject(project)
  return project
}

const SNAPSHOT_MAX_BYTES = 6 * 1024 * 1024
const SNAPSHOT_TIMEOUT_MS = 25_000

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function snapshotProjectName(page: URL): string {
  const host = page.hostname.replace(/^www\./i, '') || 'website'
  const leaf = page.pathname.split('/').filter(Boolean).pop()
  if (!leaf || /^index\.html?$/i.test(leaf)) return host
  let label = leaf
  try {
    label = decodeURIComponent(leaf)
  } catch {
    // keep the encoded form
  }
  return `${host} · ${label.replace(/[-_]+/g, ' ').slice(0, 40)}`
}

/**
 * Turn a live page into a single local HTML file. Scripts and inline handlers
 * are removed, and a <base> tag keeps the original stylesheet/image URLs
 * working, so the snapshot can be edited without installing or running code.
 */
function sanitizeSnapshot(rawHtml: string, pageUrl: string): { html: string; scriptsRemoved: number } {
  const $ = cheerio.load(rawHtml)
  const scriptsRemoved = $('script').length

  $('script').remove()
  $('base').remove()
  $('meta[http-equiv]').each((_, element) => {
    const value = String($(element).attr('http-equiv') ?? '').toLowerCase()
    if (value === 'refresh' || value.startsWith('content-security-policy')) {
      $(element).remove()
    }
  })

  $('*').each((_, element) => {
    const attribs = (element as { attribs?: Record<string, string> }).attribs
    if (!attribs) return
    for (const [name, value] of Object.entries(attribs)) {
      const lower = name.toLowerCase()
      if (lower.startsWith('on') || lower === 'srcdoc') {
        $(element).removeAttr(name)
      } else if (
        (lower === 'href' || lower === 'src' || lower === 'action') &&
        /^\s*javascript:/i.test(value)
      ) {
        $(element).removeAttr(name)
      }
    }
  })

  if ($('head').length === 0) {
    $('html').prepend('<head></head>')
  }
  $('head').prepend(`<base href="${escapeHtmlAttribute(pageUrl)}">`)

  return {
    html: `<!-- LiveGrid snapshot of ${pageUrl.replace(/--/g, '- -')} · scripts removed -->\n${$.html()}`,
    scriptsRemoved,
  }
}

async function fetchSnapshotHtml(rawUrl: string): Promise<{ html: string; finalUrl: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SNAPSHOT_TIMEOUT_MS)
  try {
    const response = await fetch(rawUrl, {
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
      },
    })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `The site refused the snapshot request (HTTP ${response.status}). It may be blocking automated visits or need a login.`,
        )
      }
      throw new Error(`The page returned HTTP ${response.status}.`)
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!/html/i.test(contentType)) {
      throw new Error('That URL did not return an HTML page. Use the direct address of the page you want to edit.')
    }
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length > SNAPSHOT_MAX_BYTES) {
      throw new Error('That page is larger than 6 MB. Try a simpler page.')
    }
    return { html: buffer.toString('utf8'), finalUrl: response.url || rawUrl }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error('The site took too long to respond. Try again, or use a different page.')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function importSnapshot(options: { url: string; name?: string }): Promise<Project> {
  const input = options.url.trim()
  if (!input) throw new Error('Page URL is required.')
  let page: URL
  try {
    page = new URL(input)
  } catch {
    throw new Error('Enter a full URL starting with http:// or https://.')
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') {
    throw new Error('The page URL must start with http:// or https://.')
  }

  const name = options.name?.trim() || snapshotProjectName(page)
  const destination = uniqueDir(slugify(name))
  const { html, finalUrl } = await fetchSnapshotHtml(page.href)
  const snapshot = sanitizeSnapshot(html, finalUrl)

  fs.mkdirSync(destination, { recursive: true })
  fs.writeFileSync(path.join(destination, 'index.html'), snapshot.html, 'utf8')
  await ensureGitRepo(destination)
  await ensureInitialCommit(destination, `snapshot: ${page.hostname}`)

  const project: Project = {
    id: randomUUID(),
    name,
    dir: destination,
    source: page.href,
    branch: 'main',
    createdAt: todayIso(),
    stack: detectStack(destination),
    run: { status: 'idle', mode: null, port: null, url: null, error: null, startedAt: null },
    snapshot: true,
  }
  addProject(project)
  return project
}

function normalizeRelativePath(value: unknown, label: string): string {
  const input = String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (!input) return ''
  if (
    input.startsWith('/') ||
    /^[a-zA-Z]:/.test(input) ||
    input.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`${label} must be a folder or file inside this workspace.`)
  }
  return input
}

function normalizeConfiguredRoot(projectDir: string, value: unknown): string {
  const root = normalizeRelativePath(value, 'The project folder')
  const abs = safeJoin(projectDir, root)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error(
      root
        ? `The project folder "${root}" was not found in this workspace.`
        : 'The project folder is missing from this workspace.',
    )
  }
  return root
}

function normalizeEntryFile(projectDir: string, value: unknown): string | null {
  const entry = normalizeRelativePath(value, 'The entry file')
  if (!entry) return null
  const abs = safeJoin(projectDir, entry)
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    throw new Error(`The entry file "${entry}" was not found in this workspace.`)
  }
  return entry
}

function readPackageScripts(dir: string): Record<string, string> {
  const pkg = readJsonFile<{ scripts?: Record<string, unknown> }>(path.join(dir, 'package.json'))
  const scripts: Record<string, string> = {}
  for (const [name, value] of Object.entries(pkg?.scripts ?? {})) {
    if (typeof value === 'string' && value.trim()) scripts[name] = value
  }
  return scripts
}

function inferPythonModule(framework: string): PythonModule {
  const value = framework.toLowerCase()
  if (value.includes('django')) return 'django'
  if (value.includes('flask')) return 'flask'
  if (value.includes('fastapi')) return 'fastapi'
  if (value.includes('streamlit')) return 'streamlit'
  return 'plain'
}

function buildRunConfig(project: Project, input: RunConfigInput): RunConfig {
  const modes: AppMode[] = ['node', 'static', 'python', 'java', 'docker']
  if (!modes.includes(input.mode)) throw new Error('Choose how this project should run.')
  const mode = input.mode
  const framework = String(input.framework ?? '').trim()
  if (!framework) throw new Error('Choose a framework or application type.')
  if (framework.length > 80 || /[\r\n]/.test(framework)) throw new Error('That framework name is not valid.')

  const root = normalizeConfiguredRoot(project.dir, input.root)
  const appDir = path.join(project.dir, root)
  const entryFile = normalizeEntryFile(project.dir, input.entryFile ?? null)

  if (mode === 'python') {
    if (!entryFile) throw new Error('Choose the Python entry file (for example app.py or manage.py).')
  }
  if (mode === 'docker' && !hasComposeFile(project.dir)) {
    throw new Error('No docker-compose.yml or compose.yml was found at the repository root.')
  }
  if (mode === 'java') {
    const hasBuild = ['pom.xml', 'build.gradle', 'build.gradle.kts'].some((name) =>
      fs.existsSync(path.join(appDir, name)),
    )
    if (!hasBuild) throw new Error('No pom.xml or build.gradle was found in the selected project folder.')
  }

  const command = typeof input.command === 'string' && input.command.trim() ? input.command.trim() : null
  if (command && !isAllowedCommand(command)) {
    throw new Error(
      'That run command is not allowed. Use a normal dev command such as "npm run dev", "python app.py", or "mvn spring-boot:run".',
    )
  }

  let runScript: string | null = null
  if (mode === 'node') {
    if (!fs.existsSync(path.join(appDir, 'package.json'))) {
      throw new Error(
        root
          ? `No package.json was found in "${root}". Choose the folder that contains the app.`
          : 'No package.json was found at the repository root.',
      )
    }
    const scripts = readPackageScripts(appDir)
    const requested = typeof input.runScript === 'string' && input.runScript.trim() ? input.runScript.trim() : null
    if (requested && !scripts[requested]) {
      throw new Error(`"${requested}" is not a script in this package.json.`)
    }
    runScript = requested
    if (!runScript && !command) {
      runScript =
        ['dev', 'start', 'serve'].find((name) => scripts[name]) ??
        Object.keys(scripts).find((name) => /^(dev|start|serve)([:.-]|$)/i.test(name)) ??
        null
      if (!runScript) {
        throw new Error('This package.json has no dev/start/serve script. Add one or enter a custom command.')
      }
    }
  }

  if (entryFile) {
    const entryAbs = path.resolve(project.dir, entryFile)
    const appAbs = path.resolve(appDir)
    if (!entryAbs.startsWith(appAbs + path.sep)) {
      throw new Error('The entry file must be inside the selected project folder.')
    }
  }

  const nodeManagers = ['npm', 'pnpm', 'yarn', 'bun']
  const pythonManagers = ['pip', 'poetry', 'pipenv']
  let packageManager: PackageManager = null
  if (mode === 'node') {
    const value = String(input.packageManager ?? '')
    packageManager = nodeManagers.includes(value) ? (value as PackageManager) : 'npm'
  } else if (mode === 'python') {
    const value = String(input.packageManager ?? '')
    packageManager = pythonManagers.includes(value) ? (value as PackageManager) : 'pip'
  }

  const pythonModule: PythonModule =
    mode === 'python'
      ? input.pythonModule === 'django' ||
        input.pythonModule === 'flask' ||
        input.pythonModule === 'fastapi' ||
        input.pythonModule === 'streamlit' ||
        input.pythonModule === 'plain'
        ? input.pythonModule
        : inferPythonModule(framework)
      : null
  const pythonApp =
    mode === 'python' && typeof input.pythonApp === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(input.pythonApp.trim())
      ? input.pythonApp.trim()
      : mode === 'python' && (pythonModule === 'flask' || pythonModule === 'fastapi')
        ? 'app'
        : null

  let javaTool: RunConfig['javaTool'] = null
  if (mode === 'java') {
    javaTool =
      input.javaTool === 'gradle' || input.javaTool === 'maven'
        ? input.javaTool
        : fs.existsSync(path.join(appDir, 'build.gradle')) || fs.existsSync(path.join(appDir, 'build.gradle.kts'))
          ? 'gradle'
          : 'maven'
  }

  let preferredPort: number | null = null
  if (input.preferredPort !== null && input.preferredPort !== undefined && String(input.preferredPort).trim() !== '') {
    const port = Number(input.preferredPort)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new Error('Choose a port between 1024 and 65535, or leave it empty.')
    }
    preferredPort = port
  }

  return {
    root,
    framework,
    language: languageForConfig(mode, framework),
    mode,
    packageManager,
    entryFile,
    runScript,
    command,
    pythonModule,
    pythonApp,
    javaTool,
    preferredPort,
    confirmed: true,
  }
}

/** Everything the setup screen needs to show suggestions and the saved config. */
export function getSetupOptions(id: string): SetupOptions {
  const project = findProject(id)
  return {
    project,
    detection: detectProject(project.dir),
    config: project.runConfig ?? null,
  }
}

/**
 * Save a user-confirmed run configuration and install dependencies when the
 * chosen app is a Node project. Python virtualenv setup happens on first run so
 * the confirm button does not block on a long pip install.
 */
export async function configureProject(id: string, input: RunConfigInput): Promise<Project> {
  const project = findProject(id)
  if (setupRuns.has(project.id)) {
    throw new Error('This workspace is still setting up. Wait for it to finish, then try again.')
  }
  const config = buildRunConfig(project, input)
  const run: SetupRun = { cancelled: false, child: null }
  setupRuns.set(project.id, run)
  try {
    updateSetup(
      project,
      {
        phase: 'installing',
        percent: 45,
        depsPercent: 0,
        message: 'Applying your run setup…',
        detail: config.command ?? null,
        error: null,
      },
      true,
    )
    if (config.mode === 'node' && !fs.existsSync(path.join(project.dir, config.root, 'node_modules'))) {
      await installNodeDependencies(project, run, config.root, config.packageManager)
    }
    if (run.cancelled) throw new Error('Setup cancelled.')

    project.runConfig = config
    applyRunConfig(project.stack, config, project.dir)
    updateSetup(
      project,
      {
        phase: 'ready',
        percent: 100,
        repoPercent: 100,
        depsPercent: 100,
        message: 'Ready',
        detail: null,
        finishedAt: todayIso(),
        error: null,
      },
      true,
    )
    pushLog(
      project.id,
      `✓ Run setup saved: ${config.framework} in ${config.root || 'repository root'}${
        config.command ? ` · ${config.command}` : ''
      }`,
    )
    saveProjects()
    return project
  } catch (error) {
    if (!run.cancelled) {
      const detail = error instanceof Error ? error.message : String(error)
      updateSetup(
        project,
        {
          phase: 'error',
          message: 'Setup failed',
          error: detail,
          detail,
          finishedAt: todayIso(),
        },
        true,
      )
      pushLog(project.id, `✕ Setup failed: ${detail}`)
    }
    throw error
  } finally {
    clearSetupSave(project.id)
    setupRuns.delete(project.id)
  }
}

/**
 * A saved configuration went stale (folder or entry file removed). Clear it and
 * send the project back to the confirmation screen instead of guessing.
 */
export function markNeedsConfig(project: Project, reason: string): void {
  project.runConfig = null
  project.stack.needsSetup = true
  project.setup = {
    ...emptySetup(),
    phase: 'needs-config',
    percent: 100,
    repoPercent: 100,
    message: 'Choose how this project should run',
    detail: reason,
    finishedAt: todayIso(),
    error: null,
  }
  pushLog(project.id, `▸ ${reason}`)
  saveProjects()
  broadcast({ type: 'project', project })
}

export function refreshProjectStack(id: string): Project | undefined {
  const project = getProject(id)
  if (!project) return undefined
  const stack = detectStack(project.dir)
  // A user-confirmed configuration wins over fresh detection.
  if (project.runConfig?.confirmed) applyRunConfig(stack, project.runConfig, project.dir)
  project.stack = stack
  saveProjects()
  return project
}

export function findProject(id: string): Project {
  const project = getProject(id)
  if (!project) throw new Error('Project not found.')
  return project
}

export function ensureWorkspaceRoot() {
  ensureDir(WORKSPACES_DIR)
}

export function allProjects(): Project[] {
  return listProjects()
}

