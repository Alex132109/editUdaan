import fs from 'node:fs'
import path from 'node:path'
import type {
  AppMode,
  DetectedApp,
  DetectionResult,
  JavaTool,
  PackageManager,
  ProjectLanguage,
  PythonModule,
  RunConfig,
  StackInfo,
} from '../shared/types.js'

const MAX_SCAN_DEPTH = 3
const MAX_PY_SCAN_DEPTH = 2
const MAX_TEXT_BYTES = 256 * 1024

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.astro',
  'coverage',
  'venv',
  '.venv',
  'env',
  '__pycache__',
  'target',
  '.idea',
  '.vscode',
  'vendor',
  'examples',
  'example',
  'docs',
  'doc',
  'samples',
  'sample',
  'fixtures',
  'test',
  'tests',
  'e2e',
  '__tests__',
])

const PACKAGE_MANAGER_FILES: Array<{ file: string; manager: Exclude<PackageManager, 'pip' | 'poetry' | 'pipenv' | null> }> = [
  { file: 'pnpm-lock.yaml', manager: 'pnpm' },
  { file: 'yarn.lock', manager: 'yarn' },
  { file: 'bun.lock', manager: 'bun' },
  { file: 'bun.lockb', manager: 'bun' },
  { file: 'package-lock.json', manager: 'npm' },
]

const CONFIG_MARKERS: Array<{ pattern: RegExp; framework: string }> = [
  { pattern: /^next\.config\.(js|ts|mjs|cjs)$/i, framework: 'Next.js' },
  { pattern: /^nuxt\.config\.(js|ts|mjs|cjs)$/i, framework: 'Nuxt' },
  { pattern: /^astro\.config\.(js|ts|mjs|cjs)$/i, framework: 'Astro' },
  { pattern: /^svelte\.config\.(js|ts|mjs|cjs)$/i, framework: 'Svelte' },
  { pattern: /^vite\.config\.(js|ts|mjs|cjs)$/i, framework: 'Vite' },
  { pattern: /^vue\.config\.(js|ts|mjs|cjs)$/i, framework: 'Vue' },
  { pattern: /^angular\.json$/i, framework: 'Angular' },
]

const PYTHON_REQUIREMENT_FILES = [
  'requirements.txt',
  'requirements-dev.txt',
  'pyproject.toml',
  'Pipfile',
  'environment.yml',
]

const PYTHON_ENTRY_NAMES = ['manage.py', 'app.py', 'main.py', 'wsgi.py', 'asgi.py']

function isFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function isDir(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function readText(file: string, max = MAX_TEXT_BYTES): string {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > max) return ''
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function listNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name)
  } catch {
    return []
  }
}

function toPosix(value: string): string {
  return value.split(path.sep).join('/')
}

function relativeTo(root: string, target: string): string {
  return toPosix(path.relative(root, target))
}

function unique<T>(values: T[]): T[] {
  return Array.from(new Set(values))
}

export function hasComposeFile(dir: string): boolean {
  return ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].some((name) =>
    isFile(path.join(dir, name)),
  )
}

function findPackageManager(dir: string, projectRoot: string): PackageManager {
  let current = dir
  while (true) {
    for (const entry of PACKAGE_MANAGER_FILES) {
      if (isFile(path.join(current, entry.file))) return entry.manager
    }
    if (current === projectRoot) break
    const parent = path.dirname(current)
    if (parent === current || !parent.startsWith(projectRoot)) break
    current = parent
  }
  return isFile(path.join(dir, 'package.json')) ? 'npm' : null
}

function pickScript(scripts: Record<string, string>): string | null {
  for (const name of ['dev', 'start', 'serve']) {
    if (scripts[name]) return name
  }
  return Object.keys(scripts).find((name) => /^(dev|start|serve)([:.-]|$)/i.test(name)) ?? null
}

function detectConfigFramework(dir: string, names: string[]): string | null {
  for (const marker of CONFIG_MARKERS) {
    if (names.some((name) => marker.pattern.test(name))) return marker.framework
  }
  return null
}

interface PackageJson {
  scripts?: Record<string, unknown>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  workspaces?: unknown
}

function isWorkspaceRoot(dir: string, names: string[]): boolean {
  if (
    ['pnpm-workspace.yaml', 'lerna.json', 'nx.json', 'turbo.json', 'settings.gradle', 'settings.gradle.kts'].some(
      (name) => names.includes(name),
    )
  ) {
    return true
  }
  if (names.includes('package.json')) {
    const pkg = readJson<PackageJson>(path.join(dir, 'package.json'))
    if (pkg?.workspaces) return true
  }
  return false
}

function packageJsonAt(dir: string): PackageJson | null {
  return readJson<PackageJson>(path.join(dir, 'package.json'))
}

function nodeFramework(dir: string, names: string[], pkg: PackageJson | null): string | null {
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) }
  if (deps.next) return 'Next.js'
  if (deps.nuxt) return 'Nuxt'
  if (deps['@angular/core']) return 'Angular'
  if (deps['@sveltejs/kit']) return 'SvelteKit'
  if (deps.svelte) return 'Svelte'
  if (deps.astro) return 'Astro'
  if (deps.vue) return deps.vite ? 'Vue + Vite' : 'Vue'
  if (deps.react) return deps.vite ? 'React + Vite' : 'React'
  if (deps.vite) return 'Vite'

  const configFramework = detectConfigFramework(dir, names)
  if (configFramework === 'Vite' && deps.vue) return 'Vue + Vite'
  if (configFramework === 'Vite' && deps.react) return 'React + Vite'
  if (configFramework === 'Svelte' && deps['@sveltejs/kit']) return 'SvelteKit'
  return configFramework
}

export function nodeCli(framework: string): { bin: string; args: string[] } | null {
  switch (framework) {
    case 'Next.js':
      return { bin: 'next', args: ['dev'] }
    case 'Nuxt':
      return { bin: 'nuxt', args: ['dev'] }
    case 'Angular':
      return { bin: 'ng', args: ['serve'] }
    case 'Astro':
      return { bin: 'astro', args: ['dev'] }
    case 'SvelteKit':
    case 'Svelte':
    case 'Vite':
    case 'React + Vite':
    case 'Vue + Vite':
      return { bin: 'vite', args: [] }
    case 'React':
      return { bin: 'react-scripts', args: ['start'] }
    case 'Vue':
      return { bin: 'vue-cli-service', args: ['serve'] }
    default:
      return null
  }
}

function packageManagerExec(manager: PackageManager): string {
  if (manager === 'pnpm') return 'pnpm exec'
  if (manager === 'yarn') return 'yarn'
  if (manager === 'bun') return 'bunx'
  return 'npx'
}

function detectNodeApp(projectRoot: string, dir: string): DetectedApp | null {
  const pkgPath = path.join(dir, 'package.json')
  if (!isFile(pkgPath)) return null
  const names = listNames(dir)
  const pkg = packageJsonAt(dir)
  const scripts: Record<string, string> = {}
  for (const [name, value] of Object.entries(pkg?.scripts ?? {})) {
    if (typeof value === 'string' && value.trim()) scripts[name] = value.trim()
  }
  const script = pickScript(scripts)
  let framework = nodeFramework(dir, names, pkg)
  const root = relativeTo(projectRoot, dir)
  const packageManager = findPackageManager(dir, projectRoot)
  const cli = framework ? nodeCli(framework) : null

  // A package.json is only treated as an app when it has a framework or a
  // conventional dev/start/serve script. Tooling-only manifests are ignored.
  if (!framework && !script) return null
  const customNode = !framework
  if (!framework) framework = 'Node / custom'

  const runnable = Boolean(script || cli)
  const command = script
    ? `${packageManager ?? 'npm'} run ${script}`
    : cli
      ? `${packageManagerExec(packageManager)} ${cli.bin} ${cli.args.join(' ')}`.trim()
      : null
  const notes: string[] = []
  if (customNode) {
    notes.push(
      'No known framework was found, but package.json has a dev/start/serve script. Confirm the command before running.',
    )
  }
  if (!script) {
    notes.push(
      cli
        ? `No dev/start/serve script was found. LiveGrid can run "${cli.bin} ${cli.args.join(' ')}" directly.`
        : 'No dev/start/serve script was found in package.json.',
    )
  }
  const tsconfig = ['tsconfig.json', 'tsconfig.app.json'].some((name) => isFile(path.join(dir, name)))
  return {
    id: `${root || '.'}:node:${framework}`,
    root,
    framework,
    language: tsconfig ? 'ts' : 'js',
    mode: 'node',
    packageManager,
    entryFile: null,
    runScript: script,
    scripts: Object.keys(scripts),
    entryCandidates: [],
    pythonModule: null,
    pythonApp: null,
    javaTool: null,
    command,
    confidence: customNode ? 'low' : runnable ? 'high' : 'low',
    notes,
  }
}

interface PythonScanFile {
  abs: string
  rel: string
  content: string
}

function scanPythonFiles(projectRoot: string, dir: string): PythonScanFile[] {
  const files: PythonScanFile[] = []
  const walk = (current: string, depth: number) => {
    if (depth > MAX_PY_SCAN_DEPTH || files.length >= 80) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue
      const abs = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(abs, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('.py')) {
        const content = readText(abs, 96 * 1024)
        if (!content) continue
        files.push({ abs, rel: relativeTo(projectRoot, abs), content })
      }
    }
  }
  walk(dir, 0)
  return files
}

function pythonModuleTarget(appRootAbs: string, entryAbs: string): string {
  const rel = path.relative(appRootAbs, entryAbs).replace(/\\/g, '/')
  const withoutExt = rel.replace(/\.py$/i, '')
  const dotted = withoutExt.split('/').filter(Boolean).join('.')
  return dotted.endsWith('.__init__') ? dotted.slice(0, -'.__init__'.length) : dotted
}

function detectPythonApp(projectRoot: string, dir: string): DetectedApp | null {
  const names = listNames(dir)
  const requirementText = PYTHON_REQUIREMENT_FILES.map((name) => readText(path.join(dir, name))).join('\n').toLowerCase()
  const hasRequirements = PYTHON_REQUIREMENT_FILES.some((name) => isFile(path.join(dir, name)))
  const hasEntryName = PYTHON_ENTRY_NAMES.some((name) => isFile(path.join(dir, name)))
  if (!hasRequirements && !hasEntryName) return null

  const pyFiles = scanPythonFiles(projectRoot, dir)
  const frameworkText = `${requirementText}\n${pyFiles.map((file) => file.content).join('\n')}`.toLowerCase()
  const hasDjango = isFile(path.join(dir, 'manage.py')) || /\bdjango\b/.test(frameworkText)
  const hasStreamlit = /\bstreamlit\b/.test(frameworkText)
  const hasFastApi = /\bfastapi\b/.test(frameworkText)
  const hasFlask = /\bflask\b/.test(frameworkText)

  // A plain main.py tucked inside a scripts/ or tools/ folder is not an app.
  // Nested folders must have a dependency file, manage.py, or framework code.
  if (
    dir !== projectRoot &&
    !hasRequirements &&
    !hasDjango &&
    !hasFastApi &&
    !hasFlask &&
    !hasStreamlit
  ) {
    return null
  }

  const fastApiEntries = pyFiles
    .map((file) => ({ file, match: file.content.match(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*FastAPI\s*\(/) }))
    .filter((item): item is { file: PythonScanFile; match: RegExpMatchArray } => Boolean(item.match))
  const flaskEntries = pyFiles
    .map((file) => ({ file, match: file.content.match(/([A-Za-z_][A-Za-z0-9_]*)\s*=\s*Flask\s*\(/) }))
    .filter((item): item is { file: PythonScanFile; match: RegExpMatchArray } => Boolean(item.match))
  const streamlitEntries = pyFiles.filter((file) => /^\s*(import streamlit|from streamlit)\b/m.test(file.content))

  const root = relativeTo(projectRoot, dir)
  const packageManager: PackageManager = isFile(path.join(dir, 'Pipfile'))
    ? 'pipenv'
    : isFile(path.join(dir, 'poetry.lock'))
      ? 'poetry'
      : hasRequirements
        ? 'pip'
        : null

  const entryCandidates = unique(
    [
      ...PYTHON_ENTRY_NAMES.filter((name) => isFile(path.join(dir, name))).map((name) =>
        relativeTo(projectRoot, path.join(dir, name)),
      ),
      ...fastApiEntries.map((item) => item.file.rel),
      ...flaskEntries.map((item) => item.file.rel),
      ...streamlitEntries.map((file) => file.rel),
    ],
  )

  const notes: string[] = []
  let framework = 'Python'
  let pythonModule: PythonModule = 'plain'
  let entryFile: string | null = null
  let pythonApp: string | null = null
  let confidence: 'high' | 'low' = 'low'
  let command: string | null = null

  if (hasDjango && isFile(path.join(dir, 'manage.py'))) {
    framework = 'Django'
    pythonModule = 'django'
    entryFile = relativeTo(projectRoot, path.join(dir, 'manage.py'))
    confidence = 'high'
    command = 'python manage.py runserver'
  } else if (hasStreamlit && streamlitEntries.length) {
    framework = 'Streamlit (Python)'
    pythonModule = 'streamlit'
    const preferred =
      streamlitEntries.find((file) => /\/(app|main)\.py$/i.test(file.rel) || /^(app|main)\.py$/i.test(file.rel)) ??
      streamlitEntries[0]
    entryFile = preferred.rel
    confidence = /\bstreamlit\b/.test(requirementText) ? 'high' : 'low'
    command = `python -m streamlit run ${preferred.rel}`
    if (streamlitEntries.length > 1) {
      notes.push('Multiple files import Streamlit; confirm the entry file.')
      confidence = 'low'
    }
  } else if (hasFastApi && fastApiEntries.length) {
    framework = 'FastAPI'
    pythonModule = 'fastapi'
    const preferred =
      fastApiEntries.find((item) => /^(app|main)\.py$|^\/(app|main)\.py$/i.test(item.file.rel)) ?? fastApiEntries[0]
    entryFile = preferred.file.rel
    pythonApp = preferred.match[1]
    const module = pythonModuleTarget(dir, preferred.file.abs)
    const hasFastApiDep = /\bfastapi\b/.test(requirementText)
    const hasUvicornDep = /\buvicorn\b/.test(requirementText)
    confidence = hasFastApiDep && hasUvicornDep ? 'high' : 'low'
    command = `python -m uvicorn ${module}:${pythonApp}`
    if (!hasUvicornDep) notes.push('uvicorn is not declared in the Python dependencies; add it or use a custom command.')
    if (fastApiEntries.length > 1) {
      notes.push('Multiple FastAPI applications were found; confirm the entry file.')
      confidence = 'low'
    }
  } else if (hasFlask && flaskEntries.length) {
    framework = 'Flask'
    pythonModule = 'flask'
    const preferred =
      flaskEntries.find((item) => /^(app|main)\.py$|^\/(app|main)\.py$/i.test(item.file.rel)) ?? flaskEntries[0]
    entryFile = preferred.file.rel
    pythonApp = preferred.match[1]
    const module = pythonModuleTarget(dir, preferred.file.abs)
    confidence = /\bflask\b/.test(requirementText) ? 'high' : 'low'
    command = `python -m flask --app ${module}:${pythonApp} run`
    if (flaskEntries.length > 1) {
      notes.push('Multiple Flask applications were found; confirm the entry file.')
      confidence = 'low'
    }
  } else {
    const preferredName = ['app.py', 'main.py'].find((name) => isFile(path.join(dir, name)))
    if (preferredName) {
      entryFile = relativeTo(projectRoot, path.join(dir, preferredName))
      command = `python ${preferredName}`
    } else if (entryCandidates.length) {
      entryFile = entryCandidates[0]
      command = `python ${path.basename(entryFile)}`
    }
    if (hasDjango && !entryFile) {
      notes.push('Django was detected but manage.py was not found in this folder.')
    }
    if (!entryFile) notes.push('No Python entry file was found.')
    notes.push('Plain Python apps need a confirmed entry file and command.')
    confidence = 'low'
  }

  if (!entryFile && !hasRequirements) return null

  return {
    id: `${root || '.'}:python:${framework}`,
    root,
    framework,
    language: 'python',
    mode: 'python',
    packageManager,
    entryFile,
    runScript: null,
    scripts: [],
    entryCandidates,
    pythonModule,
    pythonApp,
    javaTool: null,
    command,
    confidence,
    notes,
  }
}

function detectJavaApp(projectRoot: string, dir: string): DetectedApp | null {
  const names = listNames(dir)
  const pom = isFile(path.join(dir, 'pom.xml'))
  const gradle =
    isFile(path.join(dir, 'build.gradle')) ||
    isFile(path.join(dir, 'build.gradle.kts')) ||
    isFile(path.join(dir, 'settings.gradle')) ||
    isFile(path.join(dir, 'settings.gradle.kts'))
  if (!pom && !gradle) return null
  const buildText = [
    readText(path.join(dir, 'pom.xml')),
    readText(path.join(dir, 'build.gradle')),
    readText(path.join(dir, 'build.gradle.kts')),
  ]
    .join('\n')
    .toLowerCase()
  const spring = /spring-boot|springframework\.boot/.test(buildText)
  const javaTool: JavaTool = pom ? 'maven' : 'gradle'
  const root = relativeTo(projectRoot, dir)
  const notes: string[] = []
  if (!spring) {
    notes.push('Only Spring Boot Java projects can be started automatically. Choose a custom command or Docker.')
  }
  const wrapper = javaTool === 'maven'
    ? ['mvnw', 'mvnw.cmd'].some((name) => isFile(path.join(dir, name)))
    : ['gradlew', 'gradlew.bat'].some((name) => isFile(path.join(dir, name)))
  const command = javaTool === 'maven'
    ? `${wrapper ? 'mvnw' : 'mvn'} spring-boot:run`
    : `${wrapper ? 'gradlew' : 'gradle'} bootRun`
  return {
    id: `${root || '.'}:java:${spring ? 'Spring Boot' : 'Java'}`,
    root,
    framework: spring ? 'Spring Boot' : 'Java',
    language: 'java',
    mode: 'java',
    packageManager: null,
    entryFile: null,
    runScript: null,
    scripts: [],
    entryCandidates: [],
    pythonModule: null,
    pythonApp: null,
    javaTool,
    command,
    confidence: spring ? 'high' : 'low',
    notes,
  }
}

function detectStaticApp(projectRoot: string, dir: string): DetectedApp | null {
  if (!isFile(path.join(dir, 'index.html'))) return null
  const root = relativeTo(projectRoot, dir)
  return {
    id: `${root || '.'}:static:Static HTML`,
    root,
    framework: 'Static HTML',
    language: 'html',
    mode: 'static',
    packageManager: null,
    entryFile: relativeTo(projectRoot, path.join(dir, 'index.html')),
    runScript: null,
    scripts: [],
    entryCandidates: [relativeTo(projectRoot, path.join(dir, 'index.html'))],
    pythonModule: null,
    pythonApp: null,
    javaTool: null,
    command: null,
    confidence: 'high',
    notes: [],
  }
}

function dockerApp(): DetectedApp {
  return {
    id: 'docker:compose',
    root: '',
    framework: 'Docker Compose',
    language: 'unknown',
    mode: 'docker',
    packageManager: null,
    entryFile: null,
    runScript: null,
    scripts: [],
    entryCandidates: [],
    pythonModule: null,
    pythonApp: null,
    javaTool: null,
    command: 'docker compose up --build',
    confidence: 'high',
    notes: ['Starts every service defined in the compose file. Docker must be installed.'],
  }
}

function collectCandidateDirs(projectRoot: string): string[] {
  const found: string[] = []
  const walk = (dir: string, depth: number) => {
    const names = listNames(dir)
    const hasMarker =
      names.some((name) =>
        [
          'package.json',
          'index.html',
          'requirements.txt',
          'requirements-dev.txt',
          'pyproject.toml',
          'Pipfile',
          'manage.py',
          'app.py',
          'main.py',
          'wsgi.py',
          'asgi.py',
          'pom.xml',
          'build.gradle',
          'build.gradle.kts',
          'settings.gradle',
          'settings.gradle.kts',
        ].includes(name),
      ) || names.some((name) => CONFIG_MARKERS.some((marker) => marker.pattern.test(name)))
    if (hasMarker) found.push(dir)
    if (depth >= MAX_SCAN_DEPTH) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !IGNORED_DIRS.has(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((entry) => walk(path.join(dir, entry.name), depth + 1))
  }
  walk(projectRoot, 0)
  return found
}

function pythonDependencyFile(dir: string): boolean {
  return PYTHON_REQUIREMENT_FILES.some((name) => isFile(path.join(dir, name))) || isFile(path.join(dir, 'poetry.lock'))
}

/**
 * Python scanning is recursive, so a requirements.txt at the repo root and a
 * nested app.py can produce the same app twice (root app and nested app).
 * Keep one entry per Python entry file: prefer the folder that owns the
 * dependency file, otherwise the outer folder whose requirements cover it.
 */
function dedupePythonApps(root: string, apps: DetectedApp[]): DetectedApp[] {
  const byEntry = new Map<string, DetectedApp>()
  const others: DetectedApp[] = []
  for (const app of apps) {
    if (app.mode !== 'python' || !app.entryFile) {
      others.push(app)
      continue
    }
    const existing = byEntry.get(app.entryFile)
    if (!existing) {
      byEntry.set(app.entryFile, app)
      continue
    }
    const existingDeps = pythonDependencyFile(path.join(root, existing.root))
    const candidateDeps = pythonDependencyFile(path.join(root, app.root))
    if (candidateDeps && !existingDeps) {
      byEntry.set(app.entryFile, app)
    } else if (candidateDeps === existingDeps && app.root.length < existing.root.length) {
      byEntry.set(app.entryFile, app)
    }
  }
  return [...others, ...byEntry.values()]
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent}${path.sep}`)
}

export function detectProject(projectRoot: string): DetectionResult {
  const root = path.resolve(projectRoot)
  const compose = hasComposeFile(root)
  const hasDockerfile = isFile(path.join(root, 'Dockerfile'))
  const dirs = collectCandidateDirs(root)
  const apps: DetectedApp[] = []

  for (const dir of dirs) {
    const node = detectNodeApp(root, dir)
    const python = detectPythonApp(root, dir)
    const java = detectJavaApp(root, dir)
    if (node) apps.push(node)
    if (python) apps.push(python)
    if (java) apps.push(java)
    if (!node && !python && !java) {
      const staticApp = detectStaticApp(root, dir)
      if (staticApp) apps.push(staticApp)
    }
  }

  // A nested index.html (for example Next's public/ folder) is not its own app.
  // Likewise, a folder of HTML pages inside an existing static site (for
  // example /about-us/index.html) is a route served by the outer site, not a
  // separate application. Sibling static folders in a monorepo still count.
  const uniqueApps = dedupePythonApps(root, apps)
  const appDirs = uniqueApps
    .filter((app) => app.mode !== 'static')
    .map((app) => path.resolve(root, app.root))
  const staticDirs = uniqueApps
    .filter((app) => app.mode === 'static')
    .map((app) => path.resolve(root, app.root))
  const filtered = uniqueApps.filter((app) => {
    if (app.mode !== 'static') return true
    const appDir = path.resolve(root, app.root)
    if (appDirs.some((dir) => dir !== appDir && isInside(dir, appDir))) return false
    return !staticDirs.some((dir) => dir !== appDir && isInside(dir, appDir))
  })

  if (compose) filtered.push(dockerApp())

  const deduped: DetectedApp[] = []
  const seen = new Set<string>()
  for (const app of filtered) {
    if (seen.has(app.id)) continue
    seen.add(app.id)
    deduped.push(app)
  }

  let recommended: DetectedApp | null = null
  let needsSetup = false
  let reason: string | null = null

  if (deduped.length === 0) {
    needsSetup = true
    reason = 'No supported application was detected. Choose the project folder and how it should start.'
  } else if (deduped.length === 1) {
    recommended = deduped[0]
    if (recommended.confidence !== 'high') {
      needsSetup = true
      reason =
        recommended.notes[0] ??
        'LiveGrid found this application but could not confirm how it should run. Please check the configuration.'
    }
  } else {
    recommended =
      deduped.find((app) => app.confidence === 'high' && app.mode !== 'docker') ??
      deduped.find((app) => app.confidence === 'high') ??
      deduped[0]
    needsSetup = true
    const names = deduped.map((app) => `${app.framework} (${app.root || 'repository root'})`).join(', ')
    reason = `Multiple applications were found: ${names}. Choose which one should run.`
  }

  return {
    apps: deduped,
    recommended,
    needsSetup,
    reason,
    compose,
    hasDockerfile,
  }
}

export function languageForConfig(mode: AppMode, framework: string, detected?: DetectedApp | null): ProjectLanguage {
  if (mode === 'python') return 'python'
  if (mode === 'java') return 'java'
  if (mode === 'static') return 'html'
  if (mode === 'docker' || mode === 'unknown') return 'unknown'
  if (detected && detected.mode === 'node' && (detected.language === 'ts' || detected.language === 'js')) {
    return detected.language
  }
  if (/angular|next|nuxt|svelte|astro|vite/i.test(framework)) return 'ts'
  return 'js'
}

export function stackFromDetection(detection: DetectionResult, projectDir: string, dockerAvailable: boolean): StackInfo {
  const app = detection.recommended
  const root = app?.root ?? ''
  const appDir = path.join(projectDir, root)
  return {
    framework: app?.framework ?? 'Unknown',
    language: app?.language ?? 'unknown',
    packageManager: app?.packageManager ?? null,
    hasPackageJson: isFile(path.join(appDir, 'package.json')),
    devScript: app?.runScript ?? null,
    isStatic: app?.mode === 'static',
    entryFile: app?.entryFile ?? null,
    python: app?.mode === 'python',
    pythonEntry: app?.mode === 'python' ? app.entryFile : null,
    hasDockerfile: detection.hasDockerfile,
    hasCompose: detection.compose,
    dockerAvailable,
    root,
    mode: app?.mode ?? 'unknown',
    confidence: app?.confidence ?? 'low',
    needsSetup: detection.needsSetup,
    apps: detection.apps,
    pythonFramework: app?.mode === 'python' ? app.framework : null,
    pythonModule: app?.pythonModule ?? null,
    pythonApp: app?.pythonApp ?? null,
    javaTool: app?.javaTool ?? null,
  }
}

export function applyRunConfig(stack: StackInfo, config: RunConfig, projectDir?: string): void {
  stack.framework = config.framework
  stack.language = config.language
  stack.packageManager = config.packageManager
  stack.root = config.root
  stack.mode = config.mode
  stack.isStatic = config.mode === 'static'
  stack.devScript = config.runScript
  stack.entryFile = config.entryFile
  stack.python = config.mode === 'python'
  stack.pythonEntry = config.mode === 'python' ? config.entryFile : null
  stack.pythonFramework = config.mode === 'python' ? config.framework : null
  stack.pythonModule = config.pythonModule
  stack.pythonApp = config.pythonApp
  stack.javaTool = config.javaTool
  stack.confidence = 'high'
  stack.needsSetup = false
  if (projectDir) {
    const appDir = path.join(projectDir, config.root)
    stack.hasPackageJson = isFile(path.join(appDir, 'package.json'))
    stack.hasDockerfile = isFile(path.join(projectDir, 'Dockerfile'))
    stack.hasCompose = hasComposeFile(projectDir)
  }
}

/** Turn a detected application into the configuration LiveGrid reuses on every run. */
export function configFromApp(app: DetectedApp, preferredPort: number | null = null): RunConfig {
  return {
    root: app.root,
    framework: app.framework,
    language: app.language,
    mode: app.mode,
    packageManager: app.packageManager,
    entryFile: app.entryFile,
    runScript: app.runScript,
    // The detected command is a suggestion. LiveGrid builds the real command
    // from the mode, entry file, and module so port flags are always correct.
    command: null,
    pythonModule: app.pythonModule,
    pythonApp: app.pythonApp,
    javaTool: app.javaTool,
    preferredPort,
    confirmed: true,
  }
}

/**
 * Split a command line into arguments without ever passing it through a shell
 * unchecked. Shell metacharacters are rejected so a saved custom command cannot
 * chain extra commands.
 */
export function parseCommandLine(input: string): string[] | null {
  const value = input.trim()
  if (!value || value.length > 500) return null
  if (/[;&|<>`$%\r\n^()*?]/.test(value)) return null
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (const char of value) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
    } else if (/\s/.test(char)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
    } else {
      current += char
    }
  }
  if (quote) return null
  if (current) tokens.push(current)
  return tokens.length ? tokens : null
}

/**
 * Binaries a saved custom command may start. Anything else is rejected so a
 * configuration cannot become an arbitrary shell escape.
 */
const ALLOWED_BINARIES = new Set([
  'node',
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'bun',
  'bunx',
  'python',
  'python3',
  'py',
  'uvicorn',
  'flask',
  'streamlit',
  'django-admin',
  'java',
  'mvn',
  'mvnw',
  'gradle',
  'gradlew',
  'docker',
])

/** Strip folders and Windows extensions so "./mvnw.cmd" becomes "mvnw". */
export function commandBinary(command: string): string {
  return command
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .toLowerCase()
    .replace(/\.(exe|cmd|bat)$/i, '')
}

export function isAllowedCommand(command: string): boolean {
  const tokens = parseCommandLine(command)
  return Boolean(tokens && ALLOWED_BINARIES.has(commandBinary(tokens[0])))
}

export function tokenizeRunCommand(command: string): string[] | null {
  const tokens = parseCommandLine(command)
  if (!tokens || !ALLOWED_BINARIES.has(commandBinary(tokens[0]))) return null
  return tokens
}

export function commandForApp(app: DetectedApp): string | null {
  if (app.command) return app.command
  if (app.runScript) return `${app.packageManager ?? 'npm'} run ${app.runScript}`
  return null
}

export function summarizeApp(app: DetectedApp): string {
  const where = app.root ? app.root : 'repository root'
  const command = commandForApp(app)
  return `${app.framework} in ${where}${command ? ` · ${command}` : ''}`
}

