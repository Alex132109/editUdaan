export type RunMode = 'host' | 'static' | 'docker' | 'python'
export type RunStatus = 'idle' | 'installing' | 'starting' | 'running' | 'stopped' | 'error'

export interface RunState {
  status: RunStatus
  mode: RunMode | null
  port: number | null
  url: string | null
  error: string | null
  startedAt: string | null
}

export interface StackInfo {
  framework: string
  language: 'ts' | 'js' | 'html' | 'python' | 'unknown'
  packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun' | null
  hasPackageJson: boolean
  devScript: string | null
  isStatic: boolean
  entryFile: string | null
  python: boolean
  pythonEntry: string | null
  hasDockerfile: boolean
  hasCompose: boolean
  dockerAvailable: boolean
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
}

export interface PrInfo {
  url: string
  branch: string
  base: string
  title: string
  commits: string[]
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
