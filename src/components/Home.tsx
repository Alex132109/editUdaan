import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  FolderOpen,
  Github,
  LayoutGrid,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react'
import type { Project } from '../../shared/types'
import { api } from '../api'
import { relativeTime, shortSource, statusLabel } from '../lib/utils'
import { Spinner, type ToastKind } from './Toasts'

interface HomeProps {
  projects: Project[]
  dockerAvailable: boolean
  onOpenProject: (project: Project) => void
  onDeleteProject: (project: Project) => Promise<void>
  onOpenSettings: () => void
  notify: (text: string, kind?: ToastKind) => void
}

const HOLD_MS = 4000
const RING_CIRCUMFERENCE = 2 * Math.PI * 20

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
    if (completedRef.current || shattering) return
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
        className="project-card"
        title={`Open ${project.name} — hold for 4 seconds to delete`}
        onClick={handleClick}
        onPointerDown={beginHold}
        onPointerUp={endHold}
        onPointerLeave={endHold}
        onPointerCancel={endHold}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div className="project-card-top">
          <span className="project-avatar">{project.name.slice(0, 2).toUpperCase()}</span>
          <span className={`status-pill status-${project.run.status}`}>
            <span className="status-dot" />
            {statusLabel(project.run.status)}
          </span>
        </div>
        <h3>{project.name}</h3>
        <p className="project-source">{shortSource(project.source)}</p>
        <div className="project-meta">
          <span className="badge">{project.stack.framework}</span>
          {project.stack.packageManager && <span className="badge">{project.stack.packageManager}</span>}
          <span className="project-time">{relativeTime(project.createdAt)}</span>
        </div>
        <span className="project-open">
          Open workspace <ArrowRight size={14} />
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
  onDeleteProject,
  onOpenSettings,
  notify,
}: HomeProps) {
  const [mode, setMode] = useState<'github' | 'local'>('github')
  const [source, setSource] = useState('')
  const [branch, setBranch] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [demoBusy, setDemoBusy] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const sourceRef = useRef<HTMLInputElement>(null)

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

  async function handleImport(event: React.FormEvent) {
    event.preventDefault()
    if (!source.trim()) {
      setError('Paste a repository URL or a local folder path first.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const { project } = await api.importProject({
        source: source.trim(),
        branch: branch.trim() || undefined,
        name: name.trim() || undefined,
      })
      notify(
        dockerAvailable && project.stack.hasCompose
          ? `Imported ${project.name} · pre-building Docker image in the background`
          : `Imported ${project.name}`,
      )
      onOpenProject(project)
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
            Paste a GitHub repo. LiveGrid clones it, installs the dependencies, starts the dev
            server, and opens the real site in an editable preview. Drag the layout, add buttons,
            and let AI write the source changes — on your machine, in your repo.
          </p>
          <ul className="hero-points">
            <li>Clones &amp; runs automatically</li>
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
              onClick={() => setMode('github')}
              type="button"
            >
              <Github size={14} /> GitHub repository
            </button>
            <button
              role="tab"
              aria-selected={mode === 'local'}
              className={`import-tab ${mode === 'local' ? 'active' : ''}`}
              onClick={() => setMode('local')}
              type="button"
            >
              <FolderOpen size={14} /> Local folder
            </button>
          </div>

          <form className="import-form" onSubmit={handleImport}>
            <label className="field">
              <span className="field-label">{mode === 'github' ? 'Repository URL' : 'Folder path'}</span>
              <input
                className="input"
                autoFocus
                ref={sourceRef}
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder={mode === 'github' ? 'https://github.com/user/project or user/project' : 'C:\\projects\\my-site'}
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
                <span className="field-label">Workspace name <em>optional</em></span>
                <input
                  className="input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={mode === 'github' ? 'my-project' : 'my-site'}
                  spellCheck={false}
                />
              </label>
            </div>

            {error && <div className="form-error">{error}</div>}

            <button className="btn btn-lime import-submit" type="submit" disabled={busy}>
              {busy ? (
                <>
                  <Spinner /> Cloning &amp; inspecting…
                </>
              ) : (
                <>
                  Import &amp; open <ArrowRight size={16} />
                </>
              )}
            </button>
            <p className="form-note">
              Cloned into <code>./workspaces</code>. Git history is preserved; every edit can be reverted.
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
          ['01', 'Import', 'A GitHub URL or local folder. LiveGrid clones it and sniffs the stack.'],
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
              <p className="hold-hint">Hold a card for 4 seconds to delete it.</p>
            </div>
            <button className="btn btn-ghost btn-sm" onClick={onOpenSettings}>
              Settings
            </button>
          </div>
          <div className="project-grid">
            {projects.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                deleting={deletingId === project.id}
                onOpen={() => onOpenProject(project)}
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
