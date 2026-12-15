export type RunMode = 'host' | 'static' | 'docker' | 'python' | 'java'
export type RunStatus = 'idle' | 'installing' | 'starting' | 'running' | 'stopped' | 'error'

export interface RunState {
  status: RunStatus
  mode: RunMode | null
  port: number | null
  url: string | null
  error: string | null
  startedAt: string | null
}

export type ProjectLanguage = 'ts' | 'js' | 'html' | 'python' | 'java' | 'unknown'
export type AppMode = 'node' | 'static' | 'python' | 'java' | 'docker' | 'unknown'
export type DetectionConfidence = 'high' | 'low'
export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'pip' | 'poetry' | 'pipenv' | null
export type PythonModule = 'django' | 'flask' | 'fastapi' | 'streamlit' | 'plain' | null
export type JavaTool = 'maven' | 'gradle' | null

/** One application found inside an imported repository. */
export interface DetectedApp {
  /** Stable key used by the setup UI. */
  id: string
  /** App folder relative to the project root ('' means the repository root). */
  root: string
  framework: string
  language: ProjectLanguage
  mode: AppMode
  packageManager: PackageManager
  /** Entry file relative to the project root (e.g. "backend/manage.py"). */
  entryFile: string | null
  /** npm/pnpm/yarn/bun script name. */
  runScript: string | null
  /** Every runnable script found in the app's package.json. */
  scripts: string[]
  /** Likely entry files, relative to the project root. */
  entryCandidates: string[]
  pythonModule: PythonModule
  /** Flask/FastAPI application variable, usually "app". */
  pythonApp: string | null
  javaTool: JavaTool
  /** Suggested command (without the port flags LiveGrid adds at run time). */
  command: string | null
  confidence: DetectionConfidence
  notes: string[]
}

export interface DetectionResult {
  apps: DetectedApp[]
  recommended: DetectedApp | null
  needsSetup: boolean
  reason: string | null
  compose: boolean
  hasDockerfile: boolean
}

/** A run configuration confirmed by the user (or detected with high confidence). */
export interface RunConfig {
  root: string
  framework: string
  language: ProjectLanguage
  mode: AppMode
  packageManager: PackageManager
  entryFile: string | null
  runScript: string | null
  command: string | null
  pythonModule: PythonModule
  pythonApp: string | null
  javaTool: JavaTool
  preferredPort: number | null
  confirmed: boolean
}

export interface RunConfigInput {
  root: string
  framework: string
  mode: AppMode
  packageManager?: PackageManager
  entryFile?: string | null
  runScript?: string | null
  command?: string | null
  pythonModule?: PythonModule
  pythonApp?: string | null
  javaTool?: JavaTool
  preferredPort?: number | null
}

export interface SetupOptions {
  project: Project
  detection: DetectionResult
  config: RunConfig | null
}

export interface StackInfo {
  framework: string
  language: ProjectLanguage
  packageManager: PackageManager
  hasPackageJson: boolean
  devScript: string | null
  isStatic: boolean
  entryFile: string | null
  python: boolean
  pythonEntry: string | null
  hasDockerfile: boolean
  hasCompose: boolean
  dockerAvailable: boolean
  /** App folder relative to the project root ('' means the repository root). */
  root?: string
  mode?: AppMode
  confidence?: DetectionConfidence
  /** True when the user still has to confirm how the project should run. */
  needsSetup?: boolean
  apps?: DetectedApp[]
  pythonFramework?: string | null
  pythonModule?: PythonModule
  pythonApp?: string | null
  javaTool?: JavaTool
}

export type SetupPhase = 'cloning' | 'installing' | 'needs-config' | 'ready' | 'error'

/**
 * Progress for the one-time import pipeline (download the repository, then
 * install its dependencies). Persisted so a reopened app can show how a
 * workspace was set up.
 */
export interface SetupState {
  phase: SetupPhase
  /** Overall setup progress, 0-100. */
  percent: number
  /** Repository download progress, 0-100. */
  repoPercent: number
  /** Dependency install progress, 0-100 (estimated for npm). */
  depsPercent: number
  message: string
  /** Latest line from git or the package manager, shown on the card. */
  detail: string | null
  startedAt: string
  finishedAt: string | null
  error: string | null
}

export interface Project {
  id: string
  name: string
  dir: string
  source: string
  branch: string | null
  createdAt: string
  stack: StackInfo
  run: RunState
  setup?: SetupState | null
  /** User-confirmed execution configuration. Reused on every run. */
  runConfig?: RunConfig | null
  /** True when this workspace is a one-page HTML snapshot of a live URL, not a cloned repo. */
  snapshot?: boolean
}

export interface PrInfo {
  url: string
  branch: string
  base: string
  title: string
  commits: string[]
  /** Set when the branch was pushed to a fork because the user lacks write access upstream. */
  fork?: string
  number?: number
  /** True when an existing open LiveGrid PR was updated instead of creating another one. */
  reused?: boolean
}

export interface SettingsPublic {
  baseUrl: string
  model: string
  hasKey: boolean
}

export interface ElementInfo {
  selector: string
  tag: string
  id: string
  classes: string[]
  text: string
  html: string
  rect: { x: number; y: number; width: number; height: number }
  viewport: { width: number; height: number }
  parentSelector: string
  parentDisplay: string
  parentTag: string
  path: string[]
  position: string
  display: string
}

export type PlacePosition = 'before' | 'after' | 'inside'

export interface PlacePayload {
  target: ElementInfo
  position: PlacePosition
  point: { x: number; y: number }
}

export interface MovePayload {
  element: ElementInfo
  delta: { x: number; y: number }
  offset?: { x: number; y: number }
  dropParent: ElementInfo | null
  gridSize: number
}

export interface ResizePayload {
  element: ElementInfo
  width: number
  height: number
}

export interface TextPayload {
  element: ElementInfo
  oldText: string
  newText: string
  /** Page the element lives on, relative to the site root (e.g. "/about-us/"). */
  pagePath?: string
}

export interface QuickResult {
  ok: boolean
  message: string
  files: string[]
  diff: string
  commit: string | null
}

export interface CommitInfo {
  hash: string
  subject: string
  date: string
  isLivedit: boolean
}

export interface LocateCandidate {
  path: string
  line: number
  preview: string
  score: number
}

export interface CodeMatch {
  path: string
  line: number
  preview: string
}

export interface CodeSearchResult {
  matches: CodeMatch[]
  truncated: boolean
}

export interface AiStep {
  tool: string
  detail: string
  result: string
}

export interface AiResult {
  ok: boolean
  summary: string
  steps: AiStep[]
  diff: string
  commit: string | null
  files?: string[]
}

export interface PreviewSettings {
  mode: 'interact' | 'edit'
  grid: { on: boolean; size: number; snap: boolean }
  placement: { kind: string } | null
}

