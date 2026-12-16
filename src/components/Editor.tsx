import { useEffect, useRef, useState } from 'react'
import {
  AlignLeft,
  ArrowRight,
  Braces,
  Check,
  ChevronDown,
  Container,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Grid3X3,
  History,
  Image as ImageIcon,
  Link2,
  Magnet,
  MessageSquare,
  Minus,
  MousePointer2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  Sparkles,
  Square,
  Terminal,
  TriangleAlert,
  Type,
  Wand2,
  X,
} from 'lucide-react'
import type {
  AiStep,
  ElementInfo,
  PlacePayload,
  Project,
  SettingsPublic,
} from '../../shared/types'
import { api } from '../api'
import { cn, copyText, relativeTime, shortSource, statusLabel } from '../lib/utils'
import FileTree from './FileTree'
import FileViewer from './FileViewer'
import type { FileTarget } from './FileTree'
import DiffView from './DiffView'
import AddElementModal, { type ElementKind } from './AddElementModal'
import ConfirmDialog from './ConfirmDialog'
import { Spinner, type ToastKind, type ToastOptions } from './Toasts'

const PREVIEW_ORIGIN = 'http://127.0.0.1:4848'

interface EditorProps {
  project: Project
  settings: SettingsPublic | null
  dockerAvailable: boolean
  onProjectUpdate: (project: Project) => void
  onNewProject: () => void
  onOpenSettings: () => void
  onSetupProject: (project: Project) => void
  notify: (text: string, kind?: ToastKind, options?: ToastOptions) => void
}

interface ChatEntry {
  id: string
  role: 'user' | 'assistant' | 'error'
  text: string
  steps?: AiStep[]
  files?: string[]
  commit?: string | null
}

interface CommitRow {
  hash: string
  subject: string
  date: string
  isLivedit: boolean
}

const PALETTE: Array<{ kind: ElementKind; label: string; icon: React.ReactNode }> = [
  { kind: 'button', label: 'Button', icon: <Square size={14} /> },
  { kind: 'heading', label: 'Heading', icon: <Type size={14} /> },
  { kind: 'paragraph', label: 'Text', icon: <AlignLeft size={14} /> },
  { kind: 'link', label: 'Link', icon: <Link2 size={14} /> },
  { kind: 'image', label: 'Image', icon: <ImageIcon size={14} /> },
  { kind: 'divider', label: 'Divider', icon: <Minus size={14} /> },
]

type PanelSide = 'sidebar' | 'inspector'

const PANEL_DEFAULTS: Record<PanelSide, number> = { sidebar: 252, inspector: 380 }
const PANEL_MIN: Record<PanelSide, number> = { sidebar: 190, inspector: 300 }
const PANEL_MAX: Record<PanelSide, number> = { sidebar: 480, inspector: 640 }
const PANEL_STAGE_MIN = 420

function clampPanelWidth(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function storedPanelWidth(side: PanelSide) {
  const stored = Number(window.localStorage.getItem(`livegrid.panel.${side}`))
  return Number.isFinite(stored) && stored >= PANEL_MIN[side] && stored <= PANEL_MAX[side]
    ? stored
    : PANEL_DEFAULTS[side]
}

export default function Editor({
  project,
  settings,
  dockerAvailable,
  onProjectUpdate,
  onNewProject,
  onOpenSettings,
  onSetupProject,
  notify,
}: EditorProps) {
  const [tab, setTab] = useState<'ai' | 'inspect' | 'changes'>('ai')
  const [mode, setMode] = useState<'interact' | 'edit'>('interact')
  const [gridOn, setGridOn] = useState(false)
  const [gridSize, setGridSize] = useState(16)
  const [snap, setSnap] = useState(true)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [placementKind, setPlacementKind] = useState<ElementKind | null>(null)
  const [addTarget, setAddTarget] = useState<PlacePayload | null>(null)
  const [addKind, setAddKind] = useState<ElementKind>('button')
  const [addBusy, setAddBusy] = useState(false)
  const [addError, setAddError] = useState('')
  const [selection, setSelection] = useState<ElementInfo | null>(null)
  const [candidates, setCandidates] = useState<Array<{ path: string; line: number; preview: string; score: number }>>([])
  const [locating, setLocating] = useState(false)
  const [logs, setLogs] = useState<string[]>([])
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [previewNonce, setPreviewNonce] = useState(0)
  const [filePath, setFilePath] = useState<string | null>(null)
  const [fileTarget, setFileTarget] = useState<FileTarget | null>(null)
  const [editPath, setEditPath] = useState<string | null>(null)
  const [editTarget, setEditTarget] = useState<FileTarget | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [prLink, setPrLink] = useState<{ url: string; number?: number } | null>(null)
  const [undoPrompt, setUndoPrompt] = useState(false)
  const [undoBusy, setUndoBusy] = useState(false)
  const [undoError, setUndoError] = useState('')
  const [commits, setCommits] = useState<CommitRow[]>([])
  const [dirty, setDirty] = useState(false)
  const [selectedHash, setSelectedHash] = useState<string | null>(null)
  const [diff, setDiff] = useState('')
  const [diffLoading, setDiffLoading] = useState(false)
  const [messages, setMessages] = useState<ChatEntry[]>([])
  const [aiInput, setAiInput] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [copiedSelector, setCopiedSelector] = useState(false)
  const [portPrompt, setPortPrompt] = useState<{ docker: boolean } | null>(null)
  const [portValue, setPortValue] = useState('3000')
  const [portError, setPortError] = useState('')
  const [portFinding, setPortFinding] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [sidebarWidth, setSidebarWidth] = useState(() => storedPanelWidth('sidebar'))
  const [inspectorWidth, setInspectorWidth] = useState(() => storedPanelWidth('inspector'))
  const [resizingPanel, setResizingPanel] = useState<PanelSide | null>(null)

  const iframeRef = useRef<HTMLIFrameElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const consoleRef = useRef<HTMLDivElement>(null)
  const portTouchedRef = useRef(false)
  const portSuggestId = useRef(0)
  const prevStatusRef = useRef<string>(project.run.status)
  const reloadTimer = useRef<number | null>(null)

  const hasAi = Boolean(
    settings &&
      (settings.hasKey || /(^|\/\/)(localhost|127\.0\.0\.1)(:|\/)/.test(settings.baseUrl)),
  )
  const isBusyStatus = project.run.status === 'installing' || project.run.status === 'starting'
  const isRunning = project.run.status === 'running'
  const canUndo = commits[0]?.isLivedit === true

  function reloadPreview(clearSelection = true) {
    if (reloadTimer.current) window.clearTimeout(reloadTimer.current)
    reloadTimer.current = window.setTimeout(() => {
      const frame = iframeRef.current?.contentWindow
      if (frame) {
        frame.postMessage({ source: 'livegrid-editor', type: 'lg:reload' }, '*')
      } else {
        setPreviewNonce((value) => value + 1)
      }
      if (clearSelection) setSelection(null)
    }, 500)
  }

  function panelBounds(side: PanelSide) {
    const other = side === 'sidebar' ? inspectorWidth : sidebarWidth
    const max = Math.min(
      PANEL_MAX[side],
      Math.max(PANEL_MIN[side], window.innerWidth - other - PANEL_STAGE_MIN),
    )
    return { min: PANEL_MIN[side], max }
  }

  function applyPanelWidth(side: PanelSide, width: number) {
    if (side === 'sidebar') setSidebarWidth(width)
    else setInspectorWidth(width)
  }

  function beginPanelResize(side: PanelSide, event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    const startX = event.clientX
    const startWidth = side === 'sidebar' ? sidebarWidth : inspectorWidth
    const bounds = panelBounds(side)
    let latest = startWidth
    setResizingPanel(side)
    document.body.classList.add('panel-resizing')
    const onMove = (moveEvent: PointerEvent) => {
      const delta = side === 'sidebar' ? moveEvent.clientX - startX : startX - moveEvent.clientX
      latest = clampPanelWidth(startWidth + delta, bounds.min, bounds.max)
      applyPanelWidth(side, latest)
    }
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      document.body.classList.remove('panel-resizing')
      setResizingPanel(null)
      window.localStorage.setItem(`livegrid.panel.${side}`, String(Math.round(latest)))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  function resetPanelWidth(side: PanelSide) {
    applyPanelWidth(side, PANEL_DEFAULTS[side])
    window.localStorage.removeItem(`livegrid.panel.${side}`)
  }

  function nudgePanelWidth(side: PanelSide, delta: number) {
    const current = side === 'sidebar' ? sidebarWidth : inspectorWidth
    const bounds = panelBounds(side)
    const next = clampPanelWidth(current + delta, bounds.min, bounds.max)
    applyPanelWidth(side, next)
    window.localStorage.setItem(`livegrid.panel.${side}`, String(Math.round(next)))
  }

  function panelKeyDown(side: PanelSide, event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      nudgePanelWidth(side, -16)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      nudgePanelWidth(side, 16)
    } else if (event.key === 'Home') {
      event.preventDefault()
      resetPanelWidth(side)
    }
  }

  function sendConfig() {
    const frame = iframeRef.current?.contentWindow
    if (!frame) return
    frame.postMessage(
      {
        source: 'livegrid-editor',
        type: 'lg:config',
        payload: {
          mode: mode === 'edit' ? 'edit' : 'interact',
          grid: { on: gridOn, size: gridSize, snap },
          placement: placementKind ? { kind: placementKind } : null,
        },
      },
      '*',
    )
  }

  async function checkPreviewConnection() {
    if (!isRunning) return
    try {
      const { reachable, status } = await api.ping(project.id)
      if (!reachable && status === 'running') {
        setPreviewError(
          'The preview server is not responding. The dev process may have stopped. Click Run to restart.',
        )
      } else if (reachable) {
        setPreviewError(null)
      }
    } catch {
      // Ping failing is not fatal — the iframe onError will handle the UI.
    }
  }

  function changeMode(next: 'interact' | 'edit') {
    setMode(next)
    if (next === 'interact') {
      setSelection(null)
      setPlacementKind(null)
    }
  }

  async function refreshChanges(preferNewest = false) {
    try {
      const data = await api.changes(project.id)
      setCommits(data.commits)
      setDirty(data.dirty)
      if (data.commits.length === 0) {
        setSelectedHash(null)
        setDiff('')
        return
      }
      setSelectedHash((previous) => {
        if (preferNewest || !previous || !data.commits.some((commit) => commit.hash === previous)) {
          return data.commits[0].hash
        }
        return previous
      })
    } catch {
      // history is non-critical
    }
  }

  async function runQuick(label: string, action: () => Promise<{ message: string; commit: string | null }>) {
    setBusyAction(label)
    try {
      const result = await action()
      notify(result.message, result.commit ? 'success' : 'info')
      await refreshChanges(true)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Visual edit failed.', 'error')
      reloadPreview()
    } finally {
      setBusyAction(null)
    }
  }

  function startPlacement(kind: ElementKind) {
    setPaletteOpen(false)
    setAddKind(kind)
    setMode('edit')
    setPlacementKind(kind)
    notify(`Click in the preview to place the ${kind}.`, 'info')
  }

  function cancelPlacement() {
    setPlacementKind(null)
  }

  async function submitAdd(payload: { kind: ElementKind; label: string; href?: string }) {
    if (!addTarget) return
    setAddBusy(true)
    setAddError('')
    try {
      if (project.stack.isStatic) {
        const result = await api.quickAdd(project.id, {
          ...addTarget,
          kind: payload.kind,
          label: payload.label,
          href: payload.href,
        })
        notify(result.message)
        setAddTarget(null)
        await refreshChanges(true)
        reloadPreview()
      } else {
        if (!hasAi) {
          setAddError('Connect an AI provider to insert elements into framework projects.')
          return
        }
        const instruction = `Add a ${payload.kind} labeled "${payload.label}"${
          payload.href ? ` with URL "${payload.href}"` : ''
        } ${addTarget.position} the element matching the CSS selector "${addTarget.target.selector}" (<${
          addTarget.target.tag
        }>). It should look native to the existing design. Do not change anything else.`
        const userEntry: ChatEntry = {
          id: crypto.randomUUID(),
          role: 'user',
          text: instruction,
        }
        setMessages((current) => [...current, userEntry])
        const result = await api.ai(project.id, instruction, addTarget.target)
        setMessages((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            text: result.summary,
            steps: result.steps,
            files: result.files,
            commit: result.commit,
          },
        ])
        notify(result.summary)
        setAddTarget(null)
        await refreshChanges(true)
        reloadPreview()
      }
    } catch (error) {
      setAddError(error instanceof Error ? error.message : 'Could not add the element.')
    } finally {
      setAddBusy(false)
    }
  }

  async function sendAi(override?: string) {
    const instruction = (override ?? aiInput).trim()
    if (!instruction || aiLoading) return
    if (!hasAi) {
      notify('Configure an AI provider first.', 'error')
      onOpenSettings()
      return
    }
    setAiInput('')
    setTab('ai')
    setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'user', text: instruction }])
    setAiLoading(true)
    try {
      const result = await api.ai(project.id, instruction, selection)
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: 'assistant',
          text: result.summary,
          steps: result.steps,
          files: result.files,
          commit: result.commit,
        },
      ])
      if (result.commit) {
        notify('AI edit applied — review it in Changes', 'success')
        await refreshChanges(true)
        reloadPreview()
      } else {
        notify(result.summary, 'info')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The AI edit failed.'
      setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'error', text: message }])
      notify(message, 'error')
    } finally {
      setAiLoading(false)
    }
  }

  function requestUndo() {
    if (!canUndo || busyAction) return
    setUndoError('')
    setUndoPrompt(true)
  }

  async function performUndo() {
    if (!canUndo || undoBusy) return
    setUndoBusy(true)
    setUndoError('')
    setBusyAction('Undoing…')
    try {
      const result = await api.undo(project.id)
      notify(result.message)
      await refreshChanges(true)
      reloadPreview()
      setTab('changes')
      setUndoPrompt(false)
    } catch (error) {
      setUndoError(error instanceof Error ? error.message : 'Undo failed.')
    } finally {
      setUndoBusy(false)
      setBusyAction(null)
    }
  }

  async function requestPr() {
    if (!canUndo) return
    setBusyAction('Opening pull request…')
    try {
      const { pr } = await api.requestPr(project.id)
      setPrLink({ url: pr.url, number: pr.number })
      const action = pr.reused ? 'Pull request updated' : 'Pull request opened'
      const number = pr.number ? ` #${pr.number}` : ''
      const forkNote = pr.fork && !pr.reused ? ` from your fork ${pr.fork}` : ''
      notify(`${action}${number}${forkNote}: ${pr.branch} → ${pr.base}`, 'success', {
        href: pr.url,
        linkText: pr.number ? `Open PR #${pr.number}` : 'Open PR',
      })
      window.open(pr.url, '_blank', 'noopener,noreferrer')
      await refreshChanges(true)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not open the pull request.', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  function launch(docker = false) {
    if (!docker && !project.runConfig && project.stack.needsSetup) {
      onSetupProject(project)
      return
    }
    const remembered = Number(window.localStorage.getItem(`livegrid.port.${project.id}`))
    const fallback =
      project.run.port ??
      project.runConfig?.preferredPort ??
      (Number.isInteger(remembered) && remembered >= 1024 && remembered <= 65535 ? remembered : 3000)
    setPortValue(String(fallback))
    setPortError('')
    portTouchedRef.current = false
    setPortPrompt({ docker })
    const requestId = ++portSuggestId.current
    void api
      .freePort(fallback)
      .then(({ port }) => {
        if (requestId === portSuggestId.current && !portTouchedRef.current) {
          setPortValue(String(port))
        }
      })
      .catch(() => {
        // Keep the fallback — the server re-checks the port when the project starts.
      })
  }

  async function suggestFreePort() {
    const current = Number(portValue.trim())
    const preferred = Number.isInteger(current) && current >= 1024 && current <= 65535 ? current : 3000
    setPortFinding(true)
    setPortError('')
    const requestId = ++portSuggestId.current
    try {
      const { port } = await api.freePort(preferred)
      if (requestId === portSuggestId.current) {
        setPortValue(String(port))
        portTouchedRef.current = true
      }
    } catch {
      setPortError('Could not find a free port. Try again.')
    } finally {
      setPortFinding(false)
    }
  }

  async function launchOnPort(event: React.FormEvent) {
    event.preventDefault()
    if (!portPrompt) return
    const port = Number(portValue.trim())
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      setPortError('Enter a port between 1024 and 65535.')
      return
    }
    const docker = portPrompt.docker
    setPortError('')
    setBusyAction('Starting…')
    try {
      const { project: updated } = await api.run(project.id, { docker, port })
      window.localStorage.setItem(`livegrid.port.${project.id}`, String(port))
      setPortPrompt(null)
      onProjectUpdate(updated)
      notify(
        docker ? `Starting Docker on port ${port}…` : `Starting on http://127.0.0.1:${port}…`,
        'info',
      )
      setConsoleOpen(true)
    } catch (error) {
      setPortError(error instanceof Error ? error.message : 'Could not start the project.')
    } finally {
      setBusyAction(null)
    }
  }

  async function stop() {
    setBusyAction('Stopping…')
    try {
      const { project: updated } = await api.stop(project.id)
      onProjectUpdate(updated)
      notify('Project stopped', 'info')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not stop the project.', 'error')
    } finally {
      setBusyAction(null)
    }
  }

  async function copySelector() {
    if (!selection) return
    if (await copyText(selection.selector)) {
      setCopiedSelector(true)
      window.setTimeout(() => setCopiedSelector(false), 1500)
    }
  }

  // Reset all local state when switching projects.
  useEffect(() => {
    setTab('ai')
    setSelection(null)
    setMode('interact')
    setPlacementKind(null)
    setAddTarget(null)
    setPreviewNonce(0)
    setMessages([])
    setAiInput('')
    setLogs([])
    setConsoleOpen(false)
    setSelectedHash(null)
    setDiff('')
    setPrLink(null)
    void refreshChanges(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  // WebSocket for logs and server events.
  useEffect(() => {
    let alive = true
    void api
      .logs(project.id)
      .then((data) => {
        if (alive) setLogs(data.logs.slice(-600))
      })
      .catch(() => {})

    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
    let socket: WebSocket | null = null
    let retry: number | null = null
    const connect = () => {
      if (!alive) return
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws`)
      socket = ws
      ws.onmessage = (event) => {
        if (!alive) return
        try {
          const data = JSON.parse(event.data)
          if (data.type === 'log' && data.projectId === project.id) {
            setLogs((current) => [...current.slice(-599), data.line])
          }
          if (data.type === 'preview-ready' && data.projectId === project.id) {
            setPreviewNonce((value) => value + 1)
            void api.project(project.id).then(({ project: updated }) => onProjectUpdate(updated)).catch(() => {})
          }
          if (data.type === 'project' && data.project?.id === project.id) {
            onProjectUpdate(data.project)
          }
        } catch {
          // ignore malformed events
        }
      }
      ws.onclose = () => {
        // The bridge restarts on every server edit (tsx watch); reconnect so the
        // editor keeps receiving logs and project updates without a page reload.
        if (!alive) return
        retry = window.setTimeout(connect, 1500)
      }
    }
    connect()
    return () => {
      alive = false
      if (retry) window.clearTimeout(retry)
      const ws = socket
      if (!ws) return
      ws.onmessage = null
      ws.onclose = null
      if (ws.readyState === WebSocket.CONNECTING) {
        // Closing a CONNECTING socket logs a console warning (React StrictMode
        // mounts effects twice in dev). Close as soon as the handshake finishes.
        ws.onopen = () => ws.close()
      } else {
        ws.close()
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  // Track running transition.
  useEffect(() => {
    if (project.run.status === 'running' && prevStatusRef.current !== 'running') {
      setPreviewNonce((value) => value + 1)
    }
    prevStatusRef.current = project.run.status
  }, [project.run.status])

  // Push overlay configuration into the iframe.
  useEffect(() => {
    if (!isRunning) return
    sendConfig()
    const timeout = window.setTimeout(sendConfig, 400)
    return () => window.clearTimeout(timeout)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, gridOn, gridSize, snap, placementKind, previewNonce, isRunning])

  // Periodically check that the dev server is still reachable while running.
  useEffect(() => {
    if (!isRunning) {
      setPreviewError(null)
      return
    }
    let timer: number | null = null
    checkPreviewConnection()
    timer = window.setInterval(checkPreviewConnection, 10_000)
    return () => {
      if (timer) window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning, project.id])

  // Listen to overlay messages.
  const messageHandler = useRef<(data: any) => void>(() => {})
  messageHandler.current = (data: any) => {
    if (!data || data.source !== 'livegrid') return
    if (data.type === 'lg:ready') {
      sendConfig()
      return
    }
    if (data.type === 'lg:selected') {
      setSelection(data.payload.element as ElementInfo)
      setTab('inspect')
      return
    }
    if (data.type === 'lg:selection-cleared') {
      setSelection(null)
      return
    }
    if (data.type === 'lg:move') {
      setSelection(data.payload.element as ElementInfo)
      void runQuick('Applying move…', () => api.quickMove(project.id, data.payload))
      return
    }
    if (data.type === 'lg:resize') {
      void runQuick('Applying size…', () => api.quickResize(project.id, data.payload))
      return
    }
    if (data.type === 'lg:text') {
      void runQuick('Updating text…', () => api.quickText(project.id, data.payload))
      return
    }
    if (data.type === 'lg:place') {
      setAddTarget(data.payload as PlacePayload)
      setAddKind(placementKind ?? 'button')
      setPlacementKind(null)
      setAddError('')
      return
    }
  }

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== iframeRef.current?.contentWindow) return
      messageHandler.current(event.data)
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  // Locate likely source files for the selected element.
  useEffect(() => {
    if (!selection) {
      setCandidates([])
      return
    }
    let alive = true
    setLocating(true)
    const timeout = window.setTimeout(() => {
      api
        .locate(project.id, {
          text: selection.text.slice(0, 100),
          classes: selection.classes,
          tag: selection.tag,
          selector: selection.selector,
        })
        .then((data) => {
          if (alive) setCandidates(data.candidates)
        })
        .catch(() => {
          if (alive) setCandidates([])
        })
        .finally(() => {
          if (alive) setLocating(false)
        })
    }, 280)
    return () => {
      alive = false
      window.clearTimeout(timeout)
    }
  }, [selection, project.id])

  // Diff for the selected commit.
  useEffect(() => {
    if (!selectedHash) {
      setDiff('')
      return
    }
    let alive = true
    setDiffLoading(true)
    api
      .diff(project.id, selectedHash)
      .then((data) => {
        if (alive) setDiff(data.diff)
      })
      .catch(() => {
        if (alive) setDiff('')
      })
      .finally(() => {
        if (alive) setDiffLoading(false)
      })
    return () => {
      alive = false
    }
  }, [project.id, selectedHash])

  // Close the palette when clicking elsewhere.
  useEffect(() => {
    if (!paletteOpen) return
    function onDown(event: MouseEvent) {
      if (!(event.target as Element).closest('.palette-wrap')) setPaletteOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [paletteOpen])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, aiLoading])

  useEffect(() => {
    if (consoleOpen) consoleRef.current?.scrollTo({ top: consoleRef.current.scrollHeight })
  }, [logs, consoleOpen])

  useEffect(() => {
    return () => {
      if (reloadTimer.current) window.clearTimeout(reloadTimer.current)
      document.body.classList.remove('panel-resizing')
    }
  }, [])

  useEffect(() => {
    function onWindowResize() {
      // The sidebar and inspector are hidden by the responsive layout below 1060px/820px.
      if (window.innerWidth > 1060) {
        setSidebarWidth((width) => {
          const max = Math.min(
            PANEL_MAX.sidebar,
            Math.max(PANEL_MIN.sidebar, window.innerWidth - inspectorWidth - PANEL_STAGE_MIN),
          )
          return clampPanelWidth(width, PANEL_MIN.sidebar, max)
        })
      }
      if (window.innerWidth > 820) {
        setInspectorWidth((width) => {
          const max = Math.min(
            PANEL_MAX.inspector,
            Math.max(PANEL_MIN.inspector, window.innerWidth - sidebarWidth - PANEL_STAGE_MIN),
          )
          return clampPanelWidth(width, PANEL_MIN.inspector, max)
        })
      }
    }
    window.addEventListener('resize', onWindowResize)
    return () => window.removeEventListener('resize', onWindowResize)
  }, [sidebarWidth, inspectorWidth])

  const previewSrc = `${PREVIEW_ORIGIN}/p/${project.id}/?lg=${previewNonce}`
  const previewHref = project.run.url ?? `${PREVIEW_ORIGIN}/p/${project.id}/`
  const previewDisplay = previewHref.replace(/^https?:\/\//, '')
  const initials = project.name.slice(0, 2).toUpperCase()

  return (
    <div
      className="editor"
      style={
        {
          '--sidebar-w': `${sidebarWidth}px`,
          '--inspector-w': `${inspectorWidth}px`,
        } as React.CSSProperties
      }
    >
      <aside className="sidebar">
        <div className="side-head">
          <span className="proj-mark">{initials}</span>
          <div className="side-project">
            <strong>{project.name}</strong>
            <span>{shortSource(project.source)}</span>
          </div>
          <button className="icon-btn subtle" onClick={onNewProject} title="New workspace">
            <Plus size={15} />
          </button>
        </div>
        <div className="side-stack">
          <span className="badge">{project.stack.framework}</span>
          {project.stack.packageManager && <span className="badge">{project.stack.packageManager}</span>}
          {project.branch && (
            <span className="badge badge-branch">
              <GitBranch size={10} />
              {project.branch}
            </span>
          )}
        </div>

        <FileTree
          projectId={project.id}
          onOpenFile={(path, target) => {
            setFileTarget(target ?? null)
            setFilePath(path)
          }}
          onEditFile={(path, target) => {
            setEditTarget(target ?? null)
            setEditPath(path)
          }}
        />

        <div className="side-foot">
          <div className="meta-row">
            <span>Source</span>
            <strong>{project.stack.isStatic ? 'static files' : project.stack.hasCompose ? 'compose' : 'dev server'}</strong>
          </div>
          <button className="side-ai" onClick={onOpenSettings}>
            <span className={cn('sys-dot', hasAi ? 'ok' : 'off')} />
            <span>{hasAi ? 'AI provider connected' : 'AI provider not configured'}</span>
            <Settings size={13} />
          </button>
        </div>

        <div
          className={cn('panel-resize', resizingPanel === 'sidebar' && 'dragging')}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the file panel"
          aria-valuenow={sidebarWidth}
          aria-valuemin={PANEL_MIN.sidebar}
          aria-valuemax={PANEL_MAX.sidebar}
          title="Drag to resize · double-click to reset"
          tabIndex={0}
          onPointerDown={(event) => beginPanelResize('sidebar', event)}
          onDoubleClick={() => resetPanelWidth('sidebar')}
          onKeyDown={(event) => panelKeyDown('sidebar', event)}
        />
      </aside>

      <section className="stage">
        <div className="stage-toolbar">
          <div className="tool-group">
            <div className="seg">
              <button className={cn('seg-btn', mode === 'interact' && 'active')} onClick={() => changeMode('interact')}>
                Interact
              </button>
              <button className={cn('seg-btn', mode === 'edit' && 'active')} onClick={() => changeMode('edit')}>
                Edit
              </button>
            </div>
            <span className="tool-divider" />
            <button
              className={cn('tool-btn', gridOn && 'on')}
              onClick={() => setGridOn((value) => !value)}
              title="Toggle layout grid"
            >
              <Grid3X3 size={15} />
            </button>
            <select
              className="grid-select"
              value={gridSize}
              onChange={(event) => setGridSize(Number(event.target.value))}
              title="Grid size"
            >
              {[8, 16, 24, 32].map((size) => (
                <option key={size} value={size}>
                  {size}px
                </option>
              ))}
            </select>
            <button
              className={cn('tool-btn', snap && 'on')}
              onClick={() => setSnap((value) => !value)}
              title="Snap to grid"
            >
              <Magnet size={15} />
            </button>
            <span className="tool-divider" />
            <div className="palette-wrap">
              <button
                className={cn('tool-btn tool-label', (paletteOpen || placementKind) && 'on')}
                onClick={() => setPaletteOpen((value) => !value)}
              >
                <Plus size={15} /> Add
              </button>
              {paletteOpen && (
                <div className="palette">
                  <p className="palette-title">Insert element</p>
                  {PALETTE.map((item) => (
                    <button key={item.kind} className="palette-item" onClick={() => startPlacement(item.kind)}>
                      <span className="palette-icon">{item.icon}</span>
                      {item.label}
                    </button>
                  ))}
                  <p className="palette-foot">Then click a spot in the preview.</p>
                </div>
              )}
            </div>
            {placementKind && (
              <button className="placement-cancel" onClick={cancelPlacement} title="Cancel placement">
                Placing {placementKind} <X size={12} />
              </button>
            )}
          </div>

          <div className="tool-group right">
            {busyAction && (
              <span className="busy-label">
                <Spinner size={12} /> {busyAction}
              </span>
            )}
            <button
              className="tool-btn"
              onClick={requestUndo}
              disabled={!canUndo || Boolean(busyAction)}
              title="Undo last LiveGrid edit"
            >
              <RotateCcw size={15} />
            </button>
            <button className="tool-btn" onClick={() => reloadPreview(false)} title="Reload preview" disabled={!isRunning}>
              <RefreshCw size={15} />
            </button>
            <button
              className={cn('tool-btn', consoleOpen && 'on')}
              onClick={() => setConsoleOpen((value) => !value)}
              title="Toggle console"
            >
              <Terminal size={15} />
            </button>
            <span className="tool-divider" />
            {isRunning || isBusyStatus ? (
              <button className="btn btn-stop btn-sm" onClick={stop} disabled={isBusyStatus}>
                <Square size={11} /> {isBusyStatus ? statusLabel(project.run.status) : 'Stop'}
              </button>
            ) : (
              <button className="btn btn-lime btn-sm" onClick={() => launch(false)}>
                <Play size={12} /> Run
              </button>
            )}
          </div>
        </div>

        {mode === 'edit' && (
          <div className="edit-hint">
            <MousePointer2 size={12} /> Click to select · drag to move · double-click text to edit · Esc to deselect
            {selection && <span className="hint-sel">&lt;{selection.tag}&gt; selected</span>}
          </div>
        )}

        <div className="stage-body">
          <div className="preview-shell">
            {isRunning ? (
              <div className="frame">
                {previewError ? (
                  <div className="preview-error">
                    <div className="preview-error-card">
                      <TriangleAlert size={20} />
                      <h3>Preview connection lost</h3>
                      <p>{previewError}</p>
                      <button
                        className="btn btn-live"
                        onClick={() => {
                          setPreviewError(null)
                          void launch(false)
                        }}
                      >
                        <Play size={13} /> Restart dev server
                      </button>
                      <button
                        className="btn btn-ghost"
                        onClick={() => reloadPreview(false)}
                        title="Retry loading the preview"
                      >
                        <RefreshCw size={13} /> Retry
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="frame-bar">
                      <span className="frame-dots">
                        <i />
                        <i />
                        <i />
                      </span>
                      <a
                        className="frame-url"
                        href={previewHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open the live site in a new tab. The frame below uses LiveGrid's editing proxy."
                      >
                        {previewDisplay}
                      </a>
                      <span className="frame-live">
                        <span /> {project.snapshot ? 'local snapshot · editable' : 'in-app browser · editable'}
                      </span>
                      <button className="frame-reload" onClick={() => reloadPreview(false)} title="Reload">
                        <RefreshCw size={12} />
                      </button>
                    </div>
                    <iframe
                      key={previewNonce}
                      ref={iframeRef}
                      className="preview-frame"
                      src={previewSrc}
                      title={`${project.name} preview`}
                      onLoad={() => {
                        setPreviewError(null)
                        sendConfig()
                        window.setTimeout(sendConfig, 300)
                      }}
                      onError={() => {
                        setPreviewError(
                          'The preview iframe could not load. The dev server may not be responding.',
                        )
                      }}
                    />
                  </>
                )}
              </div>
            ) : (
              <RunPanel
                project={project}
                logs={logs}
                busyAction={busyAction}
                dockerAvailable={dockerAvailable}
                onRun={() => launch(false)}
                onRunDocker={() => launch(true)}
              />
            )}

            {consoleOpen && (
              <div className="console">
                <div className="console-head">
                  <span>
                    <Terminal size={12} /> Console
                  </span>
                  <div>
                    <button onClick={() => setLogs([])}>Clear</button>
                    <button onClick={() => setConsoleOpen(false)}>
                      <X size={13} />
                    </button>
                  </div>
                </div>
                <div className="console-body" ref={consoleRef}>
                  {logs.length === 0 && <div className="console-line dim">No output yet. Run the project to see logs.</div>}
                  {logs.map((line, index) => (
                    <div
                      key={index}
                      className={cn(
                        'console-line',
                        /\b(error|failed|✕)\b/i.test(line) && 'err',
                        (line.startsWith('✓') || line.startsWith('▸')) && 'ok',
                        line.startsWith('$') && 'cmd',
                      )}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      <aside className="inspector">
        <div
          className={cn('panel-resize left', resizingPanel === 'inspector' && 'dragging')}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize the inspector panel"
          aria-valuenow={inspectorWidth}
          aria-valuemin={PANEL_MIN.inspector}
          aria-valuemax={PANEL_MAX.inspector}
          title="Drag to resize · double-click to reset"
          tabIndex={0}
          onPointerDown={(event) => beginPanelResize('inspector', event)}
          onDoubleClick={() => resetPanelWidth('inspector')}
          onKeyDown={(event) => panelKeyDown('inspector', event)}
        />
        <div className="inspector-tabs">
          <button className={cn('inspector-tab', tab === 'ai' && 'active')} onClick={() => setTab('ai')}>
            <Sparkles size={14} /> AI
          </button>
          <button className={cn('inspector-tab', tab === 'inspect' && 'active')} onClick={() => setTab('inspect')}>
            <Braces size={14} /> Inspect
            {selection && <span className="tab-dot" />}
          </button>
          <button className={cn('inspector-tab', tab === 'changes' && 'active')} onClick={() => setTab('changes')}>
            <History size={14} /> Changes
            {commits.length > 0 && <span className="tab-count">{commits.length}</span>}
          </button>
        </div>

        {tab === 'ai' && (
          <div className="ai-panel">
            <div className="ai-scroll">
              {messages.length === 0 && (
                <div className="ai-empty">
                  <span className="ai-orb">
                    <Wand2 size={22} />
                  </span>
                  <h3>Edit with plain English</h3>
                  <p>
                    Describe the change and the agent reads your source, patches the right files, and
                    commits the result.
                  </p>
                  <div className="suggestions">
                    {[
                      'Make the header sticky with a subtle blur',
                      'Add a Sign up button next to the main call to action',
                      'Improve spacing in the hero section',
                      'Make this section use a two-column grid',
                    ].map((suggestion) => (
                      <button
                        key={suggestion}
                        className="suggestion"
                        onClick={() => (hasAi ? sendAi(suggestion) : onOpenSettings())}
                      >
                        <ArrowRight size={12} /> {suggestion}
                      </button>
                    ))}
                  </div>
                  {!hasAi && (
                    <button className="btn btn-outline btn-sm ai-connect" onClick={onOpenSettings}>
                      <Settings size={13} /> Connect an AI provider
                    </button>
                  )}
                </div>
              )}

              {messages.map((message) => (
                <div key={message.id} className={cn('msg', `msg-${message.role}`)}>
                  <div className="msg-head">
                    {message.role === 'user' ? (
                      <>You</>
                    ) : message.role === 'assistant' ? (
                      <>
                        <Sparkles size={12} /> LiveGrid agent
                      </>
                    ) : (
                      <>Error</>
                    )}
                  </div>
                  <div className="msg-body">{message.text}</div>
                  {message.steps && message.steps.length > 0 && (
                    <details className="msg-steps">
                      <summary>
                        {message.steps.length} agent step{message.steps.length === 1 ? '' : 's'}
                      </summary>
                      <div className="step-list">
                        {message.steps.map((step, index) => (
                          <div className="step" key={index}>
                            <span className="step-tool">{step.tool}</span>
                            <span className="step-detail">{step.detail || 'done'}</span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  {message.files && message.files.length > 0 && (
                    <div className="msg-files">
                      {message.files.slice(0, 6).map((file) => (
                        <button
                          key={file}
                          className="file-chip"
                          onClick={() => {
                            setFileTarget(null)
                            setFilePath(file)
                          }}
                        >
                          {file}
                        </button>
                      ))}
                    </div>
                  )}
                  {message.commit && <div className="msg-commit">committed {message.commit}</div>}
                </div>
              ))}

              {aiLoading && (
                <div className="ai-thinking">
                  <Spinner size={14} /> Reading the project and editing…
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            {selection && (
              <div className="selection-context">
                <span>
                  Using selected <code>&lt;{selection.tag}&gt;</code>
                  {selection.text ? ` · ${selection.text.slice(0, 26)}` : ''}
                </span>
                <button onClick={() => setSelection(null)} aria-label="Remove selection">
                  <X size={12} />
                </button>
              </div>
            )}

            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault()
                void sendAi()
              }}
            >
              <textarea
                value={aiInput}
                onChange={(event) => setAiInput(event.target.value)}
                placeholder={hasAi ? 'Describe a change to your site…' : 'Connect an AI provider to start…'}
                rows={3}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    void sendAi()
                  }
                }}
              />
              <div className="composer-bar">
                <span className="composer-hint">
                  <Sparkles size={11} /> edits real code
                </span>
                <button
                  type="submit"
                  className="btn btn-lime btn-sm"
                  disabled={aiLoading || !aiInput.trim() || !hasAi}
                >
                  {aiLoading ? <Spinner size={12} /> : <Send size={12} />}
                  {aiLoading ? 'Working' : 'Send'}
                </button>
              </div>
            </form>
          </div>
        )}

        {tab === 'inspect' && (
          <div className="inspect-panel">
            {!selection ? (
              <div className="inspect-empty">
                <span className="inspect-orb">
                  <MousePointer2 size={21} />
                </span>
                <h3>Nothing selected</h3>
                <p>Switch to Edit mode, then click any element in the preview to inspect it.</p>
                <ol className="inspect-steps">
                  <li>Select <strong>Edit</strong> in the toolbar</li>
                  <li>Click an element on the page</li>
                  <li>Drag it, resize it, or edit its text</li>
                  <li>Open the AI tab for structural changes</li>
                </ol>
                {mode !== 'edit' && (
                  <button className="btn btn-outline btn-sm" onClick={() => changeMode('edit')}>
                    <MousePointer2 size={13} /> Enter Edit mode
                  </button>
                )}
              </div>
            ) : (
              <div className="inspect-content">
                <div className="sel-card">
                  <div className="sel-head">
                    <span className="sel-tag">&lt;{selection.tag}&gt;</span>
                    <span className="sel-label">{selection.classes[0] ? `.${selection.classes[0]}` : 'element'}</span>
                  </div>
                  <p className="sel-text">{selection.text || 'No text content'}</p>
                </div>

                <div className="kv">
                  <span>Selector</span>
                  <div className="selector-value">
                    <code>{selection.selector}</code>
                    <button className="icon-btn tiny" onClick={copySelector} title="Copy selector">
                      {copiedSelector ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                </div>
                <div className="kv">
                  <span>Size</span>
                  <strong>
                    {Math.round(selection.rect.width)} × {Math.round(selection.rect.height)} px
                  </strong>
                </div>
                <div className="kv">
                  <span>Position</span>
                  <strong>{selection.position}</strong>
                </div>
                <div className="kv">
                  <span>Parent</span>
                  <strong>
                    &lt;{selection.parentTag}&gt; · {selection.parentDisplay}
                  </strong>
                </div>

                {selection.classes.length > 0 && (
                  <div className="class-row">
                    {selection.classes.slice(0, 8).map((name) => (
                      <span className="class-chip" key={name}>
                        .{name}
                      </span>
                    ))}
                  </div>
                )}

                <div className="path-line">{selection.path.join(' › ')}</div>

                <div className="candidates">
                  <div className="candidates-head">
                    <span>Likely source</span>
                    {locating && <Spinner size={11} />}
                  </div>
                  {!locating && candidates.length === 0 && (
                    <p className="candidates-empty">
                      No confident match. Ask the AI editor to make this change instead.
                    </p>
                  )}
                  {candidates.map((candidate) => (
                    <div className="candidate-row" key={`${candidate.path}:${candidate.line}`}>
                      <button
                        className="candidate"
                        onClick={() => {
                          setFileTarget(null)
                          setFilePath(candidate.path)
                        }}
                        title={candidate.preview}
                      >
                        <span className="candidate-path">{candidate.path}</span>
                        <span className="candidate-line">line {candidate.line}</span>
                        <span className="candidate-preview">{candidate.preview}</span>
                      </button>
                      <button
                        className="candidate-edit"
                        onClick={() => {
                          setEditTarget(null)
                          setEditPath(candidate.path)
                        }}
                        title={`Edit ${candidate.path}`}
                        aria-label={`Edit ${candidate.path}`}
                      >
                        <Pencil size={12} />
                      </button>
                    </div>
                  ))}
                </div>

                <div className="inspect-note">
                  <MessageSquare size={13} />
                  <span>
                    Drags are written as a reviewable CSS offset. For a layout-aware refactor, ask the AI
                    agent to clean it up.
                  </span>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'changes' && (
          <div className="changes-panel">
            <div className="changes-head">
              <div>
                <p className="kicker">Git history</p>
                <h3>Every edit, tracked</h3>
              </div>
              <button className="icon-btn" onClick={() => void refreshChanges(true)} title="Refresh history">
                <RefreshCw size={14} />
              </button>
            </div>

            {dirty && (
              <div className="dirty-banner">
                Uncommitted changes exist in the workspace. The next LiveGrid edit will checkpoint them first.
              </div>
            )}

            <div className="commit-list">
              {commits.length === 0 && <p className="changes-empty">No commits yet.</p>}
              {commits.map((commit) => (
                <button
                  key={commit.hash}
                  className={cn('commit', selectedHash === commit.hash && 'active')}
                  onClick={() => setSelectedHash(commit.hash)}
                >
                  <span className="commit-hash">{commit.hash}</span>
                  <span className="commit-subject">{commit.subject}</span>
                  <span className="commit-date">{relativeTime(commit.date)}</span>
                </button>
              ))}
            </div>

            <div className="diff-head">
              <span>Diff</span>
              {selectedHash && <code>{selectedHash}</code>}
              {diffLoading && <Spinner size={11} />}
            </div>
            <div className="diff-scroll">
              <DiffView diff={diff} empty="Select a commit to see its diff." />
            </div>

            <div className="changes-foot">
              {canUndo ? (
                <>
                  <button className="btn btn-undo btn-sm" onClick={requestUndo} disabled={Boolean(busyAction)}>
                    <RotateCcw size={13} /> Undo latest edit
                  </button>
                  {!project.snapshot && (
                    <button className="btn btn-pr btn-sm" onClick={requestPr} disabled={Boolean(busyAction)}>
                      <GitBranch size={13} /> {busyAction === 'Opening pull request…' ? 'Opening PR…' : 'Request PR'}
                    </button>
                  )}
                  {prLink && (
                    <a
                      className="pr-link"
                      href={prLink.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open pull request on GitHub"
                    >
                      <ExternalLink size={12} /> {prLink.number ? `PR #${prLink.number}` : 'Open PR'}
                    </a>
                  )}
                </>
              ) : (
                <span className="changes-hint">
                  <Sparkles size={12} /> Make a change to create the first LiveGrid commit.
                </span>
              )}
              {project.snapshot && (
                <a
                  className="btn btn-ghost btn-sm"
                  href={`/api/projects/${project.id}/snapshot`}
                  download
                  title="Download the edited page as a single HTML file"
                >
                  <Download size={13} /> Download HTML
                </a>
              )}
            </div>
          </div>
        )}
      </aside>

      {filePath && (
        <FileViewer
          projectId={project.id}
          filePath={filePath}
          initialQuery={fileTarget?.query}
          initialLine={fileTarget?.line}
          onClose={() => {
            setFilePath(null)
            setFileTarget(null)
          }}
          onEdit={() => {
            setEditTarget(fileTarget)
            setEditPath(filePath)
            setFilePath(null)
            setFileTarget(null)
          }}
        />
      )}

      {editPath && (
        <FileViewer
          projectId={project.id}
          filePath={editPath}
          editable
          initialQuery={editTarget?.query}
          initialLine={editTarget?.line}
          onClose={() => {
            setEditPath(null)
            setEditTarget(null)
          }}
          onSaved={(commit) => {
            notify(commit ? `Saved ${editPath} — commit ${commit}` : 'Saved. Nothing to commit.', 'success')
            void refreshChanges(true)
            reloadPreview()
          }}
        />
      )}

      {undoPrompt && (
        <ConfirmDialog
          title="Undo the latest edit?"
          description="This resets the workspace files to the previous commit. The undone LiveGrid commit stays in the project's git history, so nothing is lost."
          confirmLabel="Undo edit"
          busyLabel="Undoing…"
          busy={undoBusy}
          error={undoError}
          icon={<RotateCcw size={16} />}
          onConfirm={performUndo}
          onCancel={() => {
            if (undoBusy) return
            setUndoPrompt(false)
            setUndoError('')
          }}
        />
      )}

      {addTarget && (
        <AddElementModal
          target={addTarget}
          initialKind={addKind}
          projectStatic={project.stack.isStatic}
          hasAi={hasAi}
          busy={addBusy}
          error={addError}
          onClose={() => {
            if (!addBusy) setAddTarget(null)
          }}
          onSubmit={submitAdd}
        />
      )}

      {portPrompt && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busyAction) setPortPrompt(null)
          }}
        >
          <form
            className="modal port-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Choose a port"
            onSubmit={launchOnPort}
          >
            <div className="modal-head">
              <div>
                <p className="kicker">Local dev server</p>
                <h2>Choose a port</h2>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => !busyAction && setPortPrompt(null)}
                aria-label="Close"
              >
                <X size={17} />
              </button>
            </div>

            <div className="modal-body">
              <p className="port-note">
                {project.name} will run at this port. LiveGrid checked your machine and pre-filled one
                that is free right now — change it if you prefer, or grab the next free one.
              </p>
              <div className="field">
                <span className="field-label">
                  Port <em>1024–65535</em>
                </span>
                <div className="port-row">
                  <input
                    className="input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={portValue}
                    onChange={(event) => {
                      portTouchedRef.current = true
                      setPortValue(event.target.value.replace(/\D/g, '').slice(0, 5))
                      setPortError('')
                    }}
                    autoFocus
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={suggestFreePort}
                    disabled={portFinding || Boolean(busyAction)}
                    title="Find the next available port"
                  >
                    {portFinding ? <Spinner size={13} /> : <RefreshCw size={13} />}
                    {portFinding ? 'Checking…' : 'Free port'}
                  </button>
                </div>
              </div>
              <div className="port-preview">
                http://127.0.0.1:{portValue.trim() || '—'}
              </div>
              {portError && <div className="form-error">{portError}</div>}
            </div>

            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPortPrompt(null)}
                disabled={Boolean(busyAction)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-lime" disabled={Boolean(busyAction)}>
                {busyAction ? (
                  <>
                    <Spinner size={14} /> Starting…
                  </>
                ) : (
                  <>
                    <Play size={14} /> Run on port {portValue.trim() || '—'}
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}

function RunPanel({
  project,
  logs,
  busyAction,
  dockerAvailable,
  onRun,
  onRunDocker,
}: {
  project: Project
  logs: string[]
  busyAction: string | null
  dockerAvailable: boolean
  onRun: () => void
  onRunDocker: () => void
}) {
  const busy = project.run.status === 'installing' || project.run.status === 'starting'
  const error = project.run.status === 'error'
  const needsSetup = Boolean(project.stack.needsSetup && !project.runConfig)
  const tail = logs.slice(-6)

  return (
    <div className="run-panel">
      <div className="run-grid-bg" aria-hidden="true" />
      <div className="run-card">
        <span className={cn('run-orb', error && 'error', busy && 'busy')}>
          {busy ? <Spinner size={24} /> : error ? <X size={24} /> : <Play size={22} />}
        </span>
        {busy ? (
          <>
            <h2>
              {project.run.status === 'installing' ? 'Installing dependencies' : 'Starting the dev server'}
              <span className="dots-anim" />
            </h2>
            <p>
              {project.stack.framework} ·{' '}
              {project.stack.packageManager ?? (project.stack.python ? 'python' : 'static')} · this can take a
              moment on the first run.
            </p>
          </>
        ) : error ? (
          <>
            <h2>Could not launch</h2>
            <p className="run-error">{project.run.error ?? 'The project stopped unexpectedly.'}</p>
          </>
        ) : (
          <>
            <h2>{needsSetup ? 'One setup choice needed' : 'Ready to launch'}</h2>
            <p>
              {needsSetup
                ? 'LiveGrid could not confidently detect the folder or start command. Choose the setup once — it is saved for next time.'
                : `LiveGrid will ${
                    project.stack.isStatic ? 'serve the static files' : 'install and start the dev server'
                  }, then drop the live page into the editable canvas.`}
            </p>
          </>
        )}

        <div className="run-badges">
          <span className="badge">{project.stack.framework}</span>
          <span className="badge">{project.stack.language.toUpperCase()}</span>
          {project.stack.packageManager && <span className="badge">{project.stack.packageManager}</span>}
          {project.stack.hasCompose && <span className="badge">docker compose</span>}
        </div>

        {tail.length > 0 && (busy || error) && (
          <div className="run-log-mini">
            {tail.map((line, index) => (
              <div key={index} className={/\b(error|failed|✕)\b/i.test(line) ? 'err' : ''}>
                {line}
              </div>
            ))}
          </div>
        )}

        <div className="run-actions">
          <button className="btn btn-lime" onClick={onRun} disabled={busy || Boolean(busyAction)}>
            {busy ? (
              <>
                <Spinner size={14} /> Working…
              </>
            ) : (
              <>
                <Play size={14} /> {needsSetup ? 'Choose setup' : error ? 'Retry' : 'Run project'}
              </>
            )}
          </button>
          {project.stack.hasCompose && dockerAvailable && (
            <button className="btn btn-outline" onClick={onRunDocker} disabled={busy || Boolean(busyAction)}>
              <Container size={14} /> Run in Docker
            </button>
          )}
        </div>

        <div className="run-tips">
          <span><Grid3X3 size={12} /> Grid overlay</span>
          <span><MousePointer2 size={12} /> Drag to move</span>
          <span><Sparkles size={12} /> AI edits</span>
        </div>
      </div>
    </div>
  )
}

