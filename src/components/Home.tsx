import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  FolderOpen,
  Github,
  Globe,
  LayoutGrid,
  Play,
  Plus,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import type { Project } from '../../shared/types'
import { api } from '../api'
import { isRunLive, relativeTime, shortSource, statusLabel } from '../lib/utils'
import { Spinner, type ToastKind } from './Toasts'

interface HomeProps {
  projects: Project[]
  dockerAvailable: boolean
  onOpenProject: (project: Project) => void
  onProjectAdded: (project: Project) => void
  onDeleteProject: (project: Project) => Promise<void>
  onStopAll: () => Promise<void>
  onOpenSettings: () => void
  onSetupProject: (project: Project) => void
  notify: (text: string, kind?: ToastKind) => void
}

const HOLD_MS = 4000
const RING_CIRCUMFERENCE = 2 * Math.PI * 20

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(ms) ? ms / 1000 : 0))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, '0')}s` : `${seconds}s`
}

/** Re-render once a second so the elapsed clock on a setting-up card ticks. */
function useSetupElapsed(startedAt: string | null | undefined, running: boolean): string {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!running || !startedAt) return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000)
    return () => window.clearInterval(timer)
  }, [running, startedAt])
  if (!startedAt) return ''
  return formatElapsed(Date.now() - new Date(startedAt).getTime())
}

interface Spark {
  id: number
  dx: number
  dy: number
  delay: number
  size: number
  color: string
}

interface ProjectCardProps {
  project: Project
  deleting: boolean
  onOpen: () => void
  onDelete: () => Promise<void>
}

function ProjectCard({ project, deleting, onOpen, onDelete }: ProjectCardProps) {
  const [holding, setHolding] = useState(false)
  const [holdProgress, setHoldProgress] = useState(0)
  const [shattering, setShattering] = useState(false)
  const [sparks, setSparks] = useState<Spark[]>([])
  const rafRef = useRef<number | null>(null)
  const deleteTimerRef = useRef<number | null>(null)
  const startRef = useRef(0)
  const suppressClickRef = useRef(false)
  const completedRef = useRef(false)
  const attemptedDeleteRef = useRef(false)
  const sparkIdRef = useRef(0)
  const setup = project.setup ?? null
  const setupActive = setup?.phase === 'cloning' || setup?.phase === 'installing'
  const setupReady = setup?.phase === 'ready'
  const setupFailed = setup?.phase === 'error'
  const needsSetup = Boolean(project.stack.needsSetup && !project.runConfig)
  const elapsed = useSetupElapsed(setup?.startedAt, Boolean(setupActive))
  const setupDuration =
    setup?.finishedAt && setup.startedAt
      ? formatElapsed(new Date(setup.finishedAt).getTime() - new Date(setup.startedAt).getTime())
      : ''

  function stopAnimation() {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }

  useEffect(
    () => () => {
      stopAnimation()
      if (deleteTimerRef.current !== null) window.clearTimeout(deleteTimerRef.current)
    },
    [],
  )

  // A failed delete (e.g. folder locked) restores the card after the burst.
  useEffect(() => {
    if (!shattering || deleting || !attemptedDeleteRef.current) return
    const timer = window.setTimeout(() => {
      attemptedDeleteRef.current = false
      completedRef.current = false
      setShattering(false)
      setSparks([])
      setHoldProgress(0)
    }, 400)
    return () => window.clearTimeout(timer)
  }, [deleting, shattering])

  function completeHold() {
    if (completedRef.current) return
    completedRef.current = true
    stopAnimation()
    setHolding(false)
    setHoldProgress(1)
    const palette = ['#ff6b6b', '#ffa94d', '#ffe066', '#ff8787']
    setSparks(
      Array.from({ length: 28 }, () => ({
        id: ++sparkIdRef.current,
        dx: (Math.random() - 0.5) * 300,
        dy: (Math.random() - 0.5) * 220,
        delay: Math.random() * 150,
        size: 2 + Math.random() * 4,
        color: palette[Math.floor(Math.random() * palette.length)],
      })),
    )
    setShattering(true)
    deleteTimerRef.current = window.setTimeout(() => {
      attemptedDeleteRef.current = true
      void onDelete()
    }, 640)
  }

  function beginHold(event: React.PointerEvent<HTMLButtonElement>) {
    if (deleting || shattering) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    completedRef.current = false
    attemptedDeleteRef.current = false
    startRef.current = performance.now()
    setHolding(true)
    setHoldProgress(0)
    const tick = () => {
      const progress = Math.min(1, (performance.now() - startRef.current) / HOLD_MS)
      setHoldProgress(progress)
      if (progress >= 1) {
        completeHold()
        return
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }

  function endHold() {
    if (completedRef.current) return
    if (performance.now() - startRef.current > 300) suppressClickRef.current = true
    stopAnimation()
    setHolding(false)
    setHoldProgress(0)
  }

  function handleClick() {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    if (completedRef.current || shattering || setupActive) return
    onOpen()
  }

  const overlayActive = holding || shattering || deleting
  const glowIntensity = shattering || deleting ? 1 : holdProgress
  const label = deleting || shattering
    ? 'Deleting…'
    : holding
      ? `Keep holding… ${Math.round(holdProgress * 100)}%`
      : 'Hold to delete'

  return (
    <div
      className={`project-card-wrap${holding ? ' holding' : ''}${shattering ? ' shattering' : ''}${deleting ? ' deleting' : ''}`}
      data-project-id={project.id}
      style={{ '--hold': glowIntensity } as CSSProperties}
    >
      <button
        className={`project-card${setupActive ? ' setup-active' : ''}${setupFailed ? ' setup-failed' : ''}`}
        title={
          setupActive
            ? `${project.name} — setting up (${setup?.phase === 'cloning' ? 'downloading' : 'installing'})`
            : setupFailed
              ? `${project.name} — setup failed. Open to inspect, or hold for 4 seconds to delete`
              : `Open ${project.name} — hold for 4 seconds to delete`
        }
        onClick={handleClick}
        onPointerDown={beginHold}
        onPointerUp={endHold}
        onPointerLeave={endHold}
        onPointerCancel={endHold}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="project-card-top">
          <span className="project-avatar">{project.name.slice(0, 2).toUpperCase()}</span>
          <span
            className={`status-pill ${
              setupActive
                ? setup?.phase === 'cloning'
                  ? 'status-cloning'
                  : 'status-installing'
                : setupFailed
                  ? 'status-error'
                  : `status-${project.run.status}`
            }`}
          >
            <span className="status-dot" />
            {setupActive
              ? setup?.phase === 'cloning'
                ? 'Downloading'
                : 'Installing'
              : setupFailed
                ? 'Setup failed'
                : statusLabel(project.run.status)}
          </span>
        </div>
        <h3>{project.name}</h3>
        <p className="project-source">{shortSource(project.source)}</p>
        <div className="project-meta">
          <span className="badge">
            {project.stack.framework === 'Unknown' && setupActive ? 'Inspecting…' : project.stack.framework}
          </span>
          {project.stack.packageManager && <span className="badge">{project.stack.packageManager}</span>}
          {project.snapshot && (
            <span
              className="badge badge-snapshot"
              title="One-page HTML snapshot — scripts removed, changes stay local"
            >
              Snapshot
            </span>
          )}
          {needsSetup && (
            <span className="badge badge-setup" title="LiveGrid needs to confirm the folder and start command">
              <TriangleAlert size={10} /> Needs setup
            </span>
          )}
          <span className="project-time">{relativeTime(project.createdAt)}</span>
        </div>
        {setupActive && setup && (
          <div className="setup-panel">
            <div className="setup-row">
              <span>Repository</span>
              <span className="setup-value">{Math.round(setup.repoPercent)}%</span>
            </div>
            <div className="setup-track">
              <span className="setup-fill" style={{ width: `${setup.repoPercent}%` }} />
            </div>
            <div className="setup-row">
              <span>Dependencies</span>
              <span className="setup-value">
                {setup.phase === 'cloning' ? 'waiting' : `${Math.round(setup.depsPercent)}%`}
              </span>
            </div>
            <div className="setup-track">
              <span
                className={`setup-fill${setup.phase === 'cloning' ? ' pending' : ''}`}
                style={{ width: setup.phase === 'cloning' ? 0 : `${setup.depsPercent}%` }}
              />
            </div>
            <div className="setup-status">
              <span className="setup-message">
                <Spinner size={11} /> {setup.message}
              </span>
              <span className="setup-elapsed">{elapsed}</span>
            </div>
            {setup.detail && (
              <div className="setup-detail" title={setup.detail}>
                {setup.detail}
              </div>
            )}
          </div>
        )}
        {setupReady && setup && (
          <div className="setup-done" title="Repository downloaded and dependencies installed">
            <CheckCircle2 size={12} />
            <span>Ready{setupDuration ? ` · ${setupDuration}` : ''}</span>
          </div>
        )}
        {setupFailed && setup && (
          <div className="setup-error" title={setup.error ?? undefined}>
            <TriangleAlert size={12} />
            <span>{setup.error ?? 'Setup failed. Delete this workspace and import it again.'}</span>
          </div>
        )}
        {needsSetup && !setupActive && (
          <div className="setup-needed">
            <TriangleAlert size={12} />
            <span>Choose the project folder and start command before running.</span>
          </div>
        )}
        <span className="project-open">
          {setupActive ? (
            <>
              Setting up… <Spinner size={12} />
            </>
          ) : needsSetup ? (
            <>
              Choose how to run <ArrowRight size={14} />
            </>
          ) : (
            <>
              Open workspace <ArrowRight size={14} />
            </>
          )}
        </span>
        <span className={`hold-overlay${overlayActive ? ' active' : ''}`} aria-hidden={!overlayActive}>
          <span className="hold-center">
            <svg className="hold-ring" viewBox="0 0 48 48">
              <circle className="hold-ring-bg" cx="24" cy="24" r="20" />
              <circle
                className="hold-ring-fg"
                cx="24"
                cy="24"
                r="20"
                style={{ strokeDashoffset: RING_CIRCUMFERENCE * (1 - holdProgress) }}
              />
            </svg>
            <Trash2 size={16} />
          </span>
          <span className="hold-label">{label}</span>
        </span>
      </button>
      {shattering && (
        <>
          <span className="burst-glow" />
          {sparks.map((spark) => (
            <span
              key={spark.id}
              className="spark"
              style={{
                '--dx': `${spark.dx}px`,
                '--dy': `${spark.dy}px`,
                animationDelay: `${spark.delay}ms`,
                width: `${spark.size}px`,
                height: `${spark.size}px`,
                background: spark.color,
                color: spark.color,
              } as CSSProperties}
            />
          ))}
        </>
      )}
    </div>
  )
}

export default function Home({
  projects,
  dockerAvailable,
  onOpenProject,
  onProjectAdded,
  onDeleteProject,
  onStopAll,
  onOpenSettings,
  onSetupProject,
  notify,
}: HomeProps) {
  const [mode, setMode] = useState<'github' | 'local' | 'snapshot'>('github')
  const [source, setSource] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [demoBusy, setDemoBusy] = useState(false)
  const [stoppingRunning, setStoppingRunning] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const sourceRef = useRef<HTMLInputElement>(null)
  const runningCount = projects.filter((project) => isRunLive(project.run.status)).length

  function startNewWorkspace() {
    setSource('')
    setBranch('')
    setName('')
    setError('')
    document.querySelector('.home')?.scrollTo({ top: 0, behavior: 'smooth' })
    window.setTimeout(() => sourceRef.current?.focus(), 350)
  }

  async function handleDelete(project: Project) {
    setDeletingId(project.id)
    try {
      await onDeleteProject(project)
      notify(`Deleted ${project.name}`, 'info')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete the project.', 'error')
    } finally {
      setDeletingId(null)
    }
  }

  async function handleStopAll() {
    setStoppingRunning(true)
    try {
      await onStopAll()
    } finally {
      setStoppingRunning(false)
    }
  }

  async function handleImport(event: React.FormEvent) {
    event.preventDefault()
    if (!source.trim()) {
      setError(
        mode === 'snapshot'
          ? 'Paste the full URL of the page you want to snapshot.'
          : 'Paste a repository URL or a local folder path first.',
      )
      return
    }
    if (mode === 'snapshot' && !/^https?:\/\/\S+$/i.test(source.trim())) {
      setError('The page URL must start with http:// or https://.')
      return
    }
    setBusy(true)
    setError('')
    try {
      if (mode === 'snapshot') {
        const { project } = await api.snapshot({
          url: source.trim(),
          name: name.trim() || undefined,
        })
        onProjectAdded(project)
        notify(`Saved a snapshot of ${shortSource(project.source)}. Open it, then press Run.`, 'success')
        setSource('')
        setName('')
        window.setTimeout(() => {
          document.querySelector('.recent')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }, 250)
        return
      }
      const { project } = await api.importProject({
        source: source.trim(),
        branch: branch.trim() || undefined,
        name: name.trim() || undefined,
      })
      onProjectAdded(project)
      notify(`Importing ${project.name} — downloading the repository…`, 'info')
      setSource('')
      setBranch('')
      setName('')
      window.setTimeout(() => {
        document.querySelector('.recent')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }, 250)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDemo() {
    setDemoBusy(true)
    setError('')
    try {
      const { project } = await api.demo()
      notify('Demo site imported')
      onOpenProject(project)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not import the demo.')
    } finally {
      setDemoBusy(false)
    }
  }

  return (
    <div className="home">
      <section className="home-hero">
        <div className="hero-copy">
          <div className="hero-eyebrow">
            <span className="live-dot" /> Local AI visual editor
          </div>
          <h1>
            Edit any website
            <br />
            <span className="hero-serif">like a canvas.</span>
          </h1>
          <p className="hero-sub">
            Paste a GitHub repo, open a local folder, or snapshot a live page. LiveGrid runs the
            real site — or saves the page as editable HTML — then opens it in a visual editor. Drag
            the layout, add buttons, and let AI write the source changes on your machine.
          </p>
          <ul className="hero-points">
            <li>Clone, folder, or snapshot</li>
            <li>Drag, resize, edit text</li>
            <li>Real git commits, instant undo</li>
          </ul>
          <div className="hero-meta-line">
            <span className={`sys-dot ${dockerAvailable ? 'ok' : 'off'}`} />
            {dockerAvailable ? 'Docker detected — container runs supported' : 'Docker not detected — projects run with the host toolchain'}
          </div>
        </div>

        <div className="import-card">
          <div className="import-card-head">
            <div>
              <p className="kicker">Start a workspace</p>
              <h2>Open a project</h2>
            </div>
            <span className="local-tag">runs locally</span>
          </div>

          <div className="import-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={mode === 'github'}
              className={`import-tab ${mode === 'github' ? 'active' : ''}`}
              onClick={() => {
                setMode('github')
                setError('')
              }}
              type="button"
              title="Clone and run a GitHub repository"
            >
              <Github size={14} /> GitHub
            </button>
            <button
              role="tab"
              aria-selected={mode === 'local'}
              className={`import-tab ${mode === 'local' ? 'active' : ''}`}
              onClick={() => {
                setMode('local')
                setError('')
              }}
              type="button"
              title="Copy a project folder that is already on this PC"
            >
              <FolderOpen size={14} /> Local folder
            </button>
            <button
              role="tab"
              aria-selected={mode === 'snapshot'}
              className={`import-tab ${mode === 'snapshot' ? 'active' : ''}`}
              onClick={() => {
                setMode('snapshot')
                setError('')
              }}
              type="button"
              title="Save a live page as editable HTML — no clone, no install"
            >
              <Globe size={14} /> Snapshot
            </button>
          </div>

          <form className="import-form" onSubmit={handleImport}>
            <label className="field">
              <span className="field-label">
                {mode === 'github' ? 'Repository URL' : mode === 'local' ? 'Folder path' : 'Page URL'}
              </span>
              <input
                className="input"
                autoFocus
                ref={sourceRef}
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder={
                  mode === 'github'
                    ? 'https://github.com/user/project or user/project'
                    : mode === 'local'
                      ? 'C:\\projects\\my-site'
                      : 'https://example.com/page'
                }
                spellCheck={false}
              />
            </label>

            <div className={mode === 'github' ? 'field-row' : 'field-row single'}>
              {mode === 'github' && (
                <label className="field">
                  <span className="field-label">Branch <em>optional</em></span>
                  <input
                    className="input"
                    value={branch}
                    onChange={(event) => setBranch(event.target.value)}
                    placeholder="main"
                    spellCheck={false}
                  />
                </label>
              )}
              <label className="field">
                <span className="field-label">
                  {mode === 'snapshot' ? 'Snapshot name' : 'Workspace name'} <em>optional</em>
                </span>
                <input
                  className="input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={mode === 'github' ? 'my-project' : mode === 'snapshot' ? 'my-page' : 'my-site'}
                  spellCheck={false}
                />
              </label>
            </div>

            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-lime import-submit" type="submit" disabled={busy}>
              {busy ? (
                <>
                  <Spinner /> {mode === 'snapshot' ? 'Saving page…' : 'Starting import…'}
                </>
              ) : mode === 'snapshot' ? (
                <>
                  Snapshot page <ArrowRight size={16} />
                </>
              ) : (
                <>
                  Import &amp; set up <ArrowRight size={16} />
                </>
              )}
            </button>
            <p className="form-note">
              {mode === 'snapshot' ? (
                <>
                  Saves one page as <code>index.html</code> — no repo, no install. Scripts are
                  removed for safety; styles and images still load from the original site.
                </>
              ) : (
                <>
                  Cloned into <code>./workspaces</code>. Watch the download and dependency install
                  progress on the workspace card.
                </>
              )}
            </p>
          </form>

          <div className="import-divider"><span>or take a shortcut</span></div>

          <button className="demo-button" onClick={handleDemo} disabled={demoBusy} type="button">
            <span className="demo-icon"><Sparkles size={17} /></span>
            <span className="demo-text">
              <strong>Try the built-in demo site</strong>
              <span>A polished landing page — perfect for testing drag &amp; AI edits.</span>
            </span>
            {demoBusy ? <Spinner /> : <Play size={15} />}
          </button>
        </div>
      </section>

      <section className="steps-strip" aria-label="How it works">
        {[
          ['01', 'Import', 'A GitHub URL, local folder, or live page. Clone it, copy it, or snapshot a single page.'],
          ['02', 'Run', 'Dependencies install, the dev server starts, and the live page lands in your browser.'],
          ['03', 'Edit', 'Toggle the grid, drag elements, rewrite copy, or ask the AI agent for bigger changes.'],
          ['04', 'Ship', 'Every edit is written to real source files and committed to git. Undo is one click.'],
        ].map(([num, title, copy]) => (
          <div className="step-card" key={num}>
            <span className="step-num">{num}</span>
            <h3>{title}</h3>
            <p>{copy}</p>
          </div>
        ))}
      </section>

      {projects.length > 0 && (
        <section className="recent">
          <div className="section-row">
            <div>
              <p className="kicker">Pick up where you left off</p>
              <h2>Recent workspaces</h2>
              <p className="hold-hint">
                Hold a card for 4 seconds to delete it.
                {runningCount > 0 && (
                  <span className="hold-hint-run">
                    {runningCount} {runningCount === 1 ? 'site is' : 'sites are'} still running in
                    the background.
                  </span>
                )}
              </p>
            </div>
            <div className="recent-actions">
              {runningCount > 0 && (
                <button
                  className="btn btn-ghost btn-sm stop-running"
                  onClick={() => void handleStopAll()}
                  disabled={stoppingRunning}
                  title="Stop every running dev server and free CPU and RAM"
                >
                  {stoppingRunning ? <Spinner size={11} /> : <Square size={12} />}
                  {stoppingRunning ? 'Stopping…' : `Stop ${runningCount} running`}
                </button>
              )}
              <button className="btn btn-ghost btn-sm" onClick={onOpenSettings}>
                Settings
              </button>
            </div>
          </div>
          <div className="project-grid">
            {projects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                deleting={deletingId === project.id}
                onOpen={() => {
                  if (project.stack.needsSetup && !project.runConfig) {
                    onSetupProject(project)
                    return
                  }
                  onOpenProject(project)
                }}
                onDelete={() => handleDelete(project)}
              />
            ))}
            <button className="project-card project-card-new" onClick={startNewWorkspace}>
              <Plus size={20} />
              <span>New workspace</span>
              <p>Import another repository or folder.</p>
            </button>
          </div>
        </section>
      )}

      <footer className="home-footer">
        <div className="brand brand-small">
          <span className="brand-mark"><span /></span> LiveGrid
        </div>
        <p>Runs locally · No database · No hosted backend · Your code never leaves your machine.</p>
        <button className="link-button" onClick={onOpenSettings}>
          <LayoutGrid size={13} /> Configure AI provider
        </button>
      </footer>
    </div>
  )
}

