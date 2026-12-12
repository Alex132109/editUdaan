import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Project, StackInfo } from '../shared/types.js'
import { addProject, getProject, listProjects, saveProjects } from './store.js'
import {
  SAMPLE_APP_DIR,
  WORKSPACES_DIR,
  execFileSafe,
  normalizeRepoSource,
  slugify,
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
  const packageJsonPath = path.join(dir, 'package.json')
  const hasPackageJson = fs.existsSync(packageJsonPath)
  const hasIndexHtml = fs.existsSync(path.join(dir, 'index.html'))
  const hasDockerfile = fs.existsSync(path.join(dir, 'Dockerfile'))
  const hasCompose =
    fs.existsSync(path.join(dir, 'docker-compose.yml')) ||
    fs.existsSync(path.join(dir, 'docker-compose.yaml')) ||
    fs.existsSync(path.join(dir, 'compose.yml')) ||
    fs.existsSync(path.join(dir, 'compose.yaml'))

  let packageManager: StackInfo['packageManager'] = null
  if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml'))) packageManager = 'pnpm'
  else if (fs.existsSync(path.join(dir, 'yarn.lock'))) packageManager = 'yarn'
  else if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) packageManager = 'bun'
  else if (fs.existsSync(path.join(dir, 'package-lock.json'))) packageManager = 'npm'

  let framework = 'Unknown'
  let devScript: string | null = null
  let language: StackInfo['language'] = 'unknown'

  // Python projects (Streamlit etc.)
  const requirementsPath = path.join(dir, 'requirements.txt')
  const hasRequirements = fs.existsSync(requirementsPath)
  let pythonEntry: string | null = null
  if (hasRequirements || fs.existsSync(path.join(dir, 'pyproject.toml'))) {
    let requirements = ''
    try {
      requirements = fs.readFileSync(requirementsPath, 'utf8').toLowerCase()
    } catch {
      requirements = ''
    }
    const isStreamlit = /streamlit/.test(requirements)
    const candidates = [
      'app.py',
      path.join('app', 'app.py'),
      'main.py',
      path.join('src', 'main.py'),
      path.join('app', 'main.py'),
    ]
    const found = candidates.find((rel) => fs.existsSync(path.join(dir, rel)))
    if (found) pythonEntry = found
    if (!pythonEntry && isStreamlit) {
      // Fall back to the first .py that imports streamlit (top 2 levels).
      const scan = (relDir: string, depth: number): string | null => {
        if (depth > 2) return null
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(path.join(dir, relDir), { withFileTypes: true })
        } catch {
          return null
        }
        for (const entry of entries) {
          if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === '__pycache__') continue
          const rel = relDir ? path.join(relDir, entry.name) : entry.name
          if (entry.isDirectory()) {
            const nested = scan(rel, depth + 1)
            if (nested) return nested
          } else if (entry.name.endsWith('.py')) {
            try {
              const text = fs.readFileSync(path.join(dir, rel), 'utf8').slice(0, 4000)
              if (/\b(import streamlit|from streamlit)\b/.test(text)) return rel
            } catch {
              // ignore
            }
          }
        }
        return null
      }
      pythonEntry = scan('', 0)
    }
    if (!pythonEntry && fs.existsSync(path.join(dir, 'pyproject.toml'))) pythonEntry = null
    if (hasRequirements || pythonEntry) {
      framework = isStreamlit ? 'Streamlit (Python)' : 'Python'
      language = 'python'
      if (isStreamlit) devScript = 'streamlit'
    }
  }

  if (hasPackageJson && !pythonEntry) {
    const pkg = readJsonFile<{
      scripts?: Record<string, string>
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }>(packageJsonPath)
    const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }
    const scripts = pkg?.scripts ?? {}
    const scriptNames = Object.keys(scripts).filter((name) => typeof scripts[name] === 'string' && scripts[name].trim())
    // Store the npm script NAME (dev/start/serve), not the command it runs.
    devScript =
      ['dev', 'start', 'serve'].find((name) => scriptNames.includes(name)) ??
      scriptNames.find((name) => /^(dev|start|serve)([:.-]|$)/i.test(name)) ??
      null

    if (deps.next) framework = 'Next.js'
    else if (deps.nuxt) framework = 'Nuxt'
    else if (deps.astro) framework = 'Astro'
    else if (deps['@sveltejs/kit']) framework = 'SvelteKit'
    else if (deps.svelte) framework = 'Svelte'
    else if (deps.vue) framework = deps.vite ? 'Vue + Vite' : 'Vue'
    else if (deps.react) framework = deps.vite ? 'React + Vite' : 'React'
    else if (deps.vite) framework = 'Vite'
    else if (devScript) framework = 'Node / custom'

    if (packageManager === null) packageManager = 'npm'
    const tsconfig = ['tsconfig.json', 'tsconfig.app.json'].some((f) => fs.existsSync(path.join(dir, f)))
    language = tsconfig ? 'ts' : 'js'
  } else if (hasIndexHtml) {
    framework = 'Static HTML'
    language = 'html'
  }

  const isStatic = !hasPackageJson && hasIndexHtml && !pythonEntry

  return {
    framework,
    language,
    packageManager,
    hasPackageJson,
    devScript,
    isStatic,
    entryFile: hasIndexHtml ? 'index.html' : pythonEntry,
    python: Boolean(pythonEntry) || (language === 'python' && !hasPackageJson),
    pythonEntry,
    hasDockerfile,
    hasCompose,
    dockerAvailable,
  }
}

export async function importProject(options: {
  source: string
  branch?: string
  name?: string
}): Promise<Project> {
  const rawSource = normalizeRepoSource(options.source)
  const isRemote = /^(https?:\/\/|git@|ssh:\/\/)/.test(rawSource)
  const baseName = slugify(options.name || path.basename(rawSource.replace(/\.git$/, '')) || 'project')
  const destination = uniqueDir(baseName)

  try {
    if (isRemote) {
      const args = ['clone', '--depth', '1']
      if (options.branch) args.push('--branch', options.branch)
      args.push(rawSource, destination)
      await execFileSafe('git', args, { timeout: 300_000 })
    } else if (fs.existsSync(rawSource) && fs.statSync(rawSource).isDirectory()) {
      const isGitRepo = fs.existsSync(path.join(rawSource, '.git'))
      if (isGitRepo) {
        const args = ['clone', '--depth', '1']
        if (options.branch) args.push('--branch', options.branch)
        args.push(rawSource, destination)
        await execFileSafe('git', args, { timeout: 300_000 })
      } else {
        fs.cpSync(rawSource, destination, {
          recursive: true,
          filter: (src) => {
            const name = path.basename(src)
            return !['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.output'].includes(name)
          },
        })
        await ensureGitRepo(destination)
        await ensureInitialCommit(destination)
      }
    } else {
      throw new Error('That folder path does not exist on this machine.')
    }
  } catch (error) {
    fs.rmSync(destination, { recursive: true, force: true })
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not clone the project. ${detail}`)
  }

  await ensureGitRepo(destination)
  if (!isRemote && !fs.existsSync(path.join(destination, '.git', 'HEAD'))) {
    await ensureInitialCommit(destination)
  }

  const stack = detectStack(destination)
  const project: Project = {
    id: randomUUID(),
    name: options.name || path.basename(destination),
    dir: destination,
    source: isRemote ? rawSource : rawSource,
    branch: options.branch ?? (await currentBranch(destination)),
    createdAt: todayIso(),
    stack,
    run: { status: 'idle', mode: null, port: null, url: null, error: null, startedAt: null },
  }
  addProject(project)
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

export function refreshProjectStack(id: string): Project | undefined {
  const project = getProject(id)
  if (!project) return undefined
  project.stack = detectStack(project.dir)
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
