import { useCallback, useEffect, useState } from 'react'
import { Boxes, LayoutGrid, Plus, Settings } from 'lucide-react'
import type { Project, SettingsPublic } from '../shared/types'
import { api } from './api'
import Home from './components/Home'
import Editor from './components/Editor'
import SettingsModal from './components/SettingsModal'
import { Spinner, ToastStack, useToasts } from './components/Toasts'
import { shortSource, statusLabel } from './lib/utils'

const ACTIVE_KEY = 'livegrid.activeProject'

export default function App() {
  const [projects, setProjects] = useState<Project[]>([])
  const [settings, setSettings] = useState<SettingsPublic | null>(null)
  const [dockerAvailable, setDockerAvailable] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [bootError, setBootError] = useState('')
  const { toasts, notify, dismiss } = useToasts()

  const active = projects.find((project) => project.id === activeId) ?? null

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const [projectData, settingsData, systemData] = await Promise.all([
          api.projects(),
          api.settings(),
          api.system(),
        ])
        if (!alive) return
        setProjects(projectData.projects)
        setSettings(settingsData)
        setDockerAvailable(systemData.dockerAvailable)
        const saved = window.localStorage.getItem(ACTIVE_KEY)
        if (saved && projectData.projects.some((project) => project.id === saved)) {
          setActiveId(saved)
        }
      } catch (error) {
        if (alive) {
          setBootError(error instanceof Error ? error.message : 'Could not reach the LiveGrid bridge.')
        }
      } finally {
        if (alive) setLoaded(true)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!loaded) return
    let alive = true
    const timer = window.setInterval(() => {
      api
        .projects()
        .then((data) => {
          if (alive) setProjects(data.projects)
        })
        .catch(() => {})
    }, 3000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [loaded])

  useEffect(() => {
    if (!loaded) return
    if (activeId && !projects.some((project) => project.id === activeId)) {
      setActiveId(null)
      window.localStorage.removeItem(ACTIVE_KEY)
    }
  }, [projects, activeId, loaded])

  const openProject = useCallback((project: Project) => {
    setProjects((current) => {
      const exists = current.some((item) => item.id === project.id)
      return exists ? current.map((item) => (item.id === project.id ? project : item)) : [project, ...current]
    })
    setActiveId(project.id)
    window.localStorage.setItem(ACTIVE_KEY, project.id)
  }, [])

  const updateProject = useCallback((project: Project) => {
    setProjects((current) => current.map((item) => (item.id === project.id ? project : item)))
  }, [])

  const goHome = useCallback(() => {
    setActiveId(null)
    window.localStorage.removeItem(ACTIVE_KEY)
    // Bring the import card back into view, even if Home is already open and scrolled down.
    window.setTimeout(() => {
      document.querySelector('.home')?.scrollTo({ top: 0, behavior: 'smooth' })
      window.scrollTo({ top: 0 })
    }, 60)
  }, [])

  const deleteProject = useCallback(
    async (project: Project) => {
      await api.deleteProject(project.id)
      setProjects((current) => current.filter((item) => item.id !== project.id))
      if (activeId === project.id) goHome()
    },
    [activeId, goHome],
  )

  return (
    <div className="app">
      <header className="topbar">
        <button className="tb-brand" onClick={goHome} title="LiveGrid home">
          <span className="tb-mark">
            <span />
            <span />
            <span />
            <span />
          </span>
          LiveGrid
          <span className="tb-beta">beta</span>
        </button>

        {active && (
          <>
            <span className="tb-slash">/</span>
            <div className="tb-project">
              <span className="tb-project-name">{active.name}</span>
              <span className="tb-project-source">{shortSource(active.source)}</span>
            </div>
            <span className={`top-status top-status-${active.run.status}`}>
              <span className="status-dot" />
              {statusLabel(active.run.status)}
            </span>
          </>
        )}

        <div className="tb-spacer" />

        <div className="tb-actions">
          <span className="tb-local">
            <span className="sys-dot ok" /> local only
          </span>
          {active && (
            <button className="btn btn-ghost btn-sm tb-hide-sm" onClick={goHome}>
              <LayoutGrid size={13} /> Projects
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={goHome}>
            <Plus size={13} /> New
          </button>
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} title="Settings">
            <Settings size={16} />
          </button>
        </div>
      </header>

      {!loaded ? (
        <div className="boot">
          <span className="boot-mark">
            <Boxes size={26} />
          </span>
          <div className="boot-title">LiveGrid</div>
          <div className="boot-sub">
            <Spinner size={13} /> Connecting to the local bridge…
          </div>
          {bootError && <div className="boot-error">{bootError}</div>}
        </div>
      ) : active ? (
        <Editor
          key={active.id}
          project={active}
          settings={settings}
          dockerAvailable={dockerAvailable}
          onProjectUpdate={updateProject}
          onNewProject={goHome}
          onOpenSettings={() => setSettingsOpen(true)}
          notify={notify}
        />
      ) : (
        <Home
          projects={projects}
          dockerAvailable={dockerAvailable}
          onOpenProject={openProject}
          onDeleteProject={deleteProject}
          onOpenSettings={() => setSettingsOpen(true)}
          notify={notify}
        />
      )}

      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onSaved={(next) => setSettings(next)}
        notify={notify}
      />
      <ToastStack toasts={toasts} dismiss={dismiss} />
    </div>
  )
}
