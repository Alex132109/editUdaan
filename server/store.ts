import path from 'node:path'
import type { Project } from '../shared/types.js'
import { DATA_DIR, readJson, writeJson } from './util.js'

interface PersistedState {
  projects: Project[]
}

interface StoredSettings {
  baseUrl: string
  model: string
  apiKey: string
}

const STATE_FILE = path.join(DATA_DIR, 'state.json')
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json')

const emptyRun = {
  status: 'idle' as const,
  mode: null,
  port: null,
  url: null,
  error: null,
  startedAt: null,
}

export const settings: StoredSettings = Object.assign(
  {
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    apiKey: '',
  },
  readJson<Partial<StoredSettings>>(SETTINGS_FILE, {}),
)

let projects: Project[] = readJson<PersistedState>(STATE_FILE, { projects: [] }).projects.map((project) => {
  const interrupted =
    project.setup && (project.setup.phase === 'cloning' || project.setup.phase === 'installing')
  return {
    ...project,
    run: { ...emptyRun },
    setup: interrupted
      ? {
          ...project.setup!,
          phase: 'error' as const,
          message: 'Setup was interrupted',
          error:
            'LiveGrid restarted before this workspace finished setting up. Delete it and import again.',
          finishedAt: new Date().toISOString(),
        }
      : project.setup ?? null,
  }
})

export function listProjects(): Project[] {
  return projects
}

export function getProject(id: string): Project | undefined {
  return projects.find((project) => project.id === id)
}

export function saveProjects() {
  writeJson(STATE_FILE, { projects })
}

export function addProject(project: Project) {
  projects.unshift(project)
  saveProjects()
}

export function removeProject(id: string): boolean {
  const index = projects.findIndex((project) => project.id === id)
  if (index === -1) return false
  projects.splice(index, 1)
  saveProjects()
  return true
}

export function saveSettings(partial: Partial<StoredSettings>) {
  Object.assign(settings, partial)
  writeJson(SETTINGS_FILE, settings)
}

