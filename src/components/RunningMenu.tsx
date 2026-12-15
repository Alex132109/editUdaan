import { useEffect, useRef, useState } from 'react'
import { Activity, Square } from 'lucide-react'
import type { Project } from '../../shared/types'
import { MAX_CONCURRENT_RUNS } from '../../shared/limits'
import { cn, statusLabel } from '../lib/utils'
import { Spinner } from './Toasts'

interface RunningMenuProps {
  running: Project[]
  activeId: string | null
  onStop: (project: Project) => Promise<void>
  onStopAll: () => Promise<void>
  onOpenProject: (project: Project) => void
}

function uptime(startedAt: string | null): string {
  if (!startedAt) return ''
  const ms = Date.now() - new Date(startedAt).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${total % 60}s`
  return `${total}s`
}

/**
 * Shows how many dev servers LiveGrid is keeping alive. Each one holds a Node
 * process with watchers, so this menu is the quick way to free CPU and RAM.
 */
export default function RunningMenu({
  running,
  activeId,
  onStop,
  onStopAll,
  onOpenProject,
}: RunningMenuProps) {
  const [open, setOpen] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [busyAll, setBusyAll] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [, setTick] = useState(0)

  useEffect(() => {
    if (!open) return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000)
    const onPointer = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    if (running.length === 0) setOpen(false)
  }, [running.length])

  const count = running.length
  const atLimit = count >= MAX_CONCURRENT_RUNS

  async function stop(project: Project) {
    setBusyId(project.id)
    try {
      await onStop(project)
    } finally {
      setBusyId(null)
    }
  }

  async function stopAll() {
    setBusyAll(true)
    try {
      await onStopAll()
    } finally {
      setBusyAll(false)
    }
  }

  return (
    <div className="running-wrap" ref={wrapRef}>
      <button
        type="button"
        className={cn('running-pill', atLimit && 'warn')}
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={`${count} project${count === 1 ? '' : 's'} running — click to manage memory`}
      >
        <span className="run-dot" />
        {count} running
      </button>

      {open && (
        <div className="running-menu" role="dialog" aria-label="Running projects">
          <div className="running-head">
            <span className="running-title">
              <Activity size={12} /> Running projects
            </span>
            <span className="running-sub">
              Each site keeps a dev server in memory. Stop the ones you are not using.
            </span>
          </div>

          <div className="running-list">
            {running.map((project) => {
              const up = uptime(project.run.startedAt)
              return (
                <div className="running-row" key={project.id}>
                  <span className="run-row-dot" />
                  <button
                    type="button"
                    className="running-info"
                    onClick={() => {
                      onOpenProject(project)
                      setOpen(false)
                    }}
                    title={`Open ${project.name}`}
                  >
                    <span className="running-name">
                      {project.name}
                      {activeId === project.id && <em>open</em>}
                    </span>
                    <span className="running-meta">
                      {statusLabel(project.run.status)}
                      {project.run.port ? ` · :${project.run.port}` : ''}
                      {up ? ` · up ${up}` : ''}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="running-stop"
                    onClick={() => void stop(project)}
                    disabled={busyId === project.id || busyAll}
                    title={`Stop ${project.name} and free its memory`}
                  >
                    {busyId === project.id ? <Spinner size={10} /> : 'Stop'}
                  </button>
                </div>
              )
            })}
          </div>

          {atLimit && (
            <p className="running-warn">
              Limit reached — LiveGrid runs at most {MAX_CONCURRENT_RUNS} sites at once to keep your
              PC responsive.
            </p>
          )}

          <button
            type="button"
            className="running-all"
            onClick={() => void stopAll()}
            disabled={busyAll}
          >
            {busyAll ? (
              <>
                <Spinner size={11} /> Stopping…
              </>
            ) : (
              <>
                <Square size={11} /> Stop all {count} running
              </>
            )}
          </button>
        </div>
      )}
    </div>
  )
}

