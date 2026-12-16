import type {
  AiResult,
  CodeSearchResult,
  CommitInfo,
  ElementInfo,
  LocateCandidate,
  MovePayload,
  PlacePayload,
  PrInfo,
  Project,
  QuickResult,
  ResizePayload,
  RunConfigInput,
  SettingsPublic,
  SetupOptions,
  TextPayload,
} from '../shared/types'

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase()
  const needsJsonBody = (method === 'POST' || method === 'PUT' || method === 'PATCH') && options.body == null
  const body = needsJsonBody ? '{}' : options.body
  const response = await fetch(url, {
    ...options,
    body,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers ?? {}),
    },
  })
  const text = await response.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { error: text }
  }
  if (!response.ok) {
    throw new Error(data.error || data.message || `Request failed (${response.status})`)
  }
  return data as T
}

export const api = {
  projects: () => request<{ projects: Project[] }>('/api/projects'),

  project: (id: string) => request<{ project: Project }>(`/api/projects/${id}`),

  setupOptions: (id: string) => request<SetupOptions>(`/api/projects/${id}/setup`),

  configure: (id: string, payload: RunConfigInput) =>
    request<{ project: Project }>(`/api/projects/${id}/configure`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importProject: (payload: { source: string; branch?: string; name?: string }) =>
    request<{ project: Project }>('/api/projects/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  demo: () => request<{ project: Project }>('/api/projects/demo', { method: 'POST' }),

  snapshot: (payload: { url: string; name?: string }) =>
    request<{ project: Project }>('/api/projects/snapshot', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteProject: (id: string) =>
    request<{ ok: boolean }>(`/api/projects/${id}`, { method: 'DELETE' }),

  run: (id: string, payload: { docker?: boolean; port?: number } = {}) =>
    request<{ project: Project }>(`/api/projects/${id}/run`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  stop: (id: string) =>
    request<{ project: Project }>(`/api/projects/${id}/stop`, { method: 'POST' }),

  ping: (id: string) =>
    request<{ reachable: boolean; target: string | null; status: string }>(
      `/api/projects/${id}/ping`,
    ),

  stopAll: () =>
    request<{ stopped: number; projects: Project[] }>('/api/projects/stop-all', {
      method: 'POST',
    }),

  freePort: (preferred?: number) =>
    request<{ port: number }>(
      `/api/ports/free${preferred ? `?preferred=${preferred}` : ''}`,
    ),

  logs: (id: string) =>
    request<{ logs: string[] }>(`/api/projects/${id}/logs`),

  files: (id: string) =>
    request<{ files: string[] }>(`/api/projects/${id}/files`),

  search: (id: string, query: string) =>
    request<CodeSearchResult>(`/api/projects/${id}/search?q=${encodeURIComponent(query)}`),

  file: (id: string, filePath: string) =>
    request<{ path: string; language: string; content: string }>(
      `/api/projects/${id}/file?path=${encodeURIComponent(filePath)}`,
    ),

  saveFile: (id: string, filePath: string, content: string) =>
    request<{ path: string; commit: string | null }>(`/api/projects/${id}/file/save`, {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content }),
    }),

  locate: (id: string, payload: { text?: string; classes?: string[]; tag?: string; selector?: string }) =>
    request<{ candidates: LocateCandidate[] }>(`/api/projects/${id}/locate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickMove: (id: string, payload: MovePayload) =>
    request<QuickResult>(`/api/projects/${id}/quick/move`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickResize: (id: string, payload: ResizePayload) =>
    request<QuickResult>(`/api/projects/${id}/quick/resize`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickText: (id: string, payload: TextPayload) =>
    request<QuickResult>(`/api/projects/${id}/quick/text`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  quickAdd: (
    id: string,
    payload: PlacePayload & { kind: string; label: string; href?: string },
  ) =>
    request<QuickResult>(`/api/projects/${id}/quick/add`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  ai: (id: string, instruction: string, selection?: ElementInfo | null) =>
    request<AiResult>(`/api/projects/${id}/ai`, {
      method: 'POST',
      body: JSON.stringify({ instruction, selection }),
    }),

  changes: (id: string) =>
    request<{ commits: CommitInfo[]; dirty: boolean }>(`/api/projects/${id}/changes`),

  diff: (id: string, hash: string) =>
    request<{ diff: string }>(`/api/projects/${id}/diff?hash=${encodeURIComponent(hash)}`),

  undo: (id: string) =>
    request<{ message: string; diff: string }>(`/api/projects/${id}/undo`, { method: 'POST' }),

  requestPr: (id: string) =>
    request<{ pr: PrInfo }>(`/api/projects/${id}/pr`, { method: 'POST' }),

  settings: () => request<SettingsPublic>('/api/settings'),

  saveSettings: (payload: { baseUrl: string; model: string; apiKey?: string; clearKey?: boolean }) =>
    request<SettingsPublic>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  system: () => request<{ dockerAvailable: boolean }>('/api/system'),
}

