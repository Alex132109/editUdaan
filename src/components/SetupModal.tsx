import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, FolderCog, Play, Save, TriangleAlert, X } from 'lucide-react'
import type {
  AppMode,
  DetectedApp,
  DetectionResult,
  PackageManager,
  Project,
  PythonModule,
  RunConfigInput,
  SetupOptions,
} from '../../shared/types'
import { api } from '../api'
import { Spinner, type ToastKind } from './Toasts'

interface SetupModalProps {
  project: Project
  onClose: () => void
  onConfigured: (project: Project, run: boolean) => Promise<void> | void
  notify: (text: string, kind?: ToastKind) => void
}

const FRAMEWORKS = [
  'Next.js',
  'React',
  'React + Vite',
  'Vue',
  'Vue + Vite',
  'Angular',
  'Svelte',
  'SvelteKit',
  'Nuxt',
  'Astro',
  'Vite',
  'Node / custom',
  'Django',
  'Flask',
  'FastAPI',
  'Streamlit (Python)',
  'Python',
  'Spring Boot',
  'Java',
  'Static HTML',
  'Docker Compose',
]

const COMMON_FOLDERS = ['', 'frontend', 'client', 'web', 'app', 'apps/web', 'backend', 'server', 'api']

const MODE_LABELS: Array<{ value: AppMode; label: string; hint: string }> = [
  { value: 'node', label: 'Node.js', hint: 'React, Next.js, Vue, Angular, Vite…' },
  { value: 'python', label: 'Python', hint: 'Django, Flask, FastAPI, Streamlit' },
  { value: 'java', label: 'Java', hint: 'Spring Boot with Maven or Gradle' },
  { value: 'static', label: 'Static HTML', hint: 'No build step — serve the folder' },
  { value: 'docker', label: 'Docker Compose', hint: 'Run every service in compose' },
]

function commandPlaceholder(mode: AppMode, runScript: string): string {
  if (mode === 'node') return runScript ? `Leave empty to run ${runScript}` : 'Leave empty to use the package script'
  if (mode === 'python') return 'Leave empty to use the detected Python command'
  if (mode === 'java') return 'Leave empty for spring-boot:run / bootRun'
  if (mode === 'docker') return 'Leave empty for docker compose up --build'
  return 'Optional custom start command'
}

export default function SetupModal({ project, onClose, onConfigured, notify }: SetupModalProps) {
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<'run' | 'save' | null>(null)
  const [error, setError] = useState('')
  const [options, setOptions] = useState<SetupOptions | null>(null)

  const [root, setRoot] = useState('')
  const [framework, setFramework] = useState('')
  const [mode, setMode] = useState<AppMode>('node')
  const [packageManager, setPackageManager] = useState<string>('npm')
  const [entryFile, setEntryFile] = useState('')
  const [runScript, setRunScript] = useState('')
  const [command, setCommand] = useState('')
  const [pythonModule, setPythonModule] = useState<PythonModule>('plain')
  const [pythonApp, setPythonApp] = useState('app')
  const [javaTool, setJavaTool] = useState<'maven' | 'gradle'>('maven')
  const [port, setPort] = useState('')

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    api
      .setupOptions(project.id)
      .then((data) => {
        if (!alive) return
        setOptions(data)
        applyInitial(data)
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Could not load setup details.')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id])

  function applyDetected(app: DetectedApp) {
    setRoot(app.root)
    setFramework(app.framework)
    setMode(app.mode === 'unknown' ? 'node' : app.mode)
    setPackageManager(app.packageManager ?? (app.mode === 'python' ? 'pip' : 'npm'))
    setEntryFile(app.entryFile ?? '')
    setRunScript(app.runScript ?? '')
    setCommand('')
    setPythonModule(app.pythonModule ?? 'plain')
    setPythonApp(app.pythonApp ?? 'app')
    setJavaTool(app.javaTool ?? 'maven')
    setError('')
  }

  function applyInitial(data: SetupOptions) {
    const config = data.config
    if (config) {
      setRoot(config.root)
      setFramework(config.framework)
      setMode(config.mode === 'unknown' ? 'node' : config.mode)
      setPackageManager(config.packageManager ?? (config.mode === 'python' ? 'pip' : 'npm'))
      setEntryFile(config.entryFile ?? '')
      setRunScript(config.runScript ?? '')
      setCommand(config.command ?? '')
      setPythonModule(config.pythonModule ?? 'plain')
      setPythonApp(config.pythonApp ?? 'app')
      setJavaTool(config.javaTool ?? 'maven')
      setPort(config.preferredPort ? String(config.preferredPort) : '')
      return
    }
    const app = data.detection.recommended ?? data.detection.apps[0]
    if (app) {
      applyDetected(app)
      setPort('')
      return
    }
    setRoot('')
    setFramework('Node / custom')
    setMode('node')
    setPackageManager('npm')
    setEntryFile('')
    setRunScript('')
    setCommand('')
    setPythonModule('plain')
    setPythonApp('app')
    setJavaTool('maven')
    setPort('')
  }

  const apps = options?.detection.apps ?? []
  const selectedApps = useMemo(
    () => apps.filter((app) => !root || app.root === root),
    [apps, root],
  )
  const folderOptions = useMemo(
    () => Array.from(new Set([...COMMON_FOLDERS, ...apps.map((app) => app.root)])),
    [apps],
  )
  const entryOptions = useMemo(() => {
    const relevant = selectedApps.length ? selectedApps : apps
    return Array.from(
      new Set(
        relevant
          .flatMap((app) => [app.entryFile, ...app.entryCandidates])
          .filter((value): value is string => Boolean(value)),
      ),
    )
  }, [apps, selectedApps])
  const scriptOptions = useMemo(() => {
    const relevant = selectedApps.length ? selectedApps : apps
    return Array.from(new Set(relevant.flatMap((app) => app.scripts)))
  }, [apps, selectedApps])

  function chooseMode(next: AppMode) {
    setMode(next)
    if (next === 'python' && packageManager === 'npm') setPackageManager('pip')
    if (next === 'node' && packageManager === 'pip') setPackageManager('npm')
    if (next === 'node' && !framework) setFramework('Node / custom')
    if (next === 'static' && !framework) setFramework('Static HTML')
    if (next === 'docker' && !framework) setFramework('Docker Compose')
    if (next === 'java' && !framework) setFramework('Spring Boot')
  }

  async function submit(run: boolean) {
    if (busy) return
    if (!framework.trim()) {
      setError('Choose a framework or application type.')
      return
    }
    if (mode === 'python' && !entryFile.trim()) {
      setError('Choose the Python entry file. For example backend/app.py or manage.py.')
      return
    }
    setBusy(run ? 'run' : 'save')
    setError('')
    try {
      const payload: RunConfigInput = {
        root,
        framework: framework.trim(),
        mode,
        packageManager: (packageManager || null) as PackageManager,
        entryFile: mode === 'python' || mode === 'static' ? entryFile.trim() || null : null,
        runScript: mode === 'node' ? runScript.trim() || null : null,
        command: command.trim() || null,
        pythonModule: mode === 'python' ? pythonModule : null,
        pythonApp: mode === 'python' ? pythonApp.trim() || 'app' : null,
        javaTool: mode === 'java' ? javaTool : null,
        preferredPort: port.trim() ? Number(port.trim()) : null,
      }
      const { project: updated } = await api.configure(project.id, payload)
      await onConfigured(updated, run)
      notify(run ? `Starting ${updated.name}…` : 'Run setup saved.', 'success')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this setup.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <form
        className="modal setup-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Choose how this project should run"
        onSubmit={(event) => {
          event.preventDefault()
          void submit(true)
        }}
      >
        <div className="modal-head">
          <div>
            <p className="kicker">Confirm and run</p>
            <h2>How should “{project.name}” run?</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close" disabled={Boolean(busy)}>
            <X size={17} />
          </button>
        </div>

        <div className="modal-body">
          {loading ? (
            <div className="setup-loading">
              <Spinner size={16} /> Inspecting the project…
            </div>
          ) : (
            <>
              <div className="setup-intro">
                <span className="confirm-icon">
                  <FolderCog size={17} />
                </span>
                <div>
                  <p>
                    LiveGrid only asks when the framework, folder, or start command is unclear. Your choices are saved
                    and reused every time you run this workspace.
                  </p>
                  {options?.detection.reason && (
                    <p className="setup-reason">
                      <TriangleAlert size={12} /> {options.detection.reason}
                    </p>
                  )}
                </div>
              </div>

              {apps.length > 0 && (
                <div className="setup-apps">
                  <span className="field-label">Detected applications</span>
                  <div className="setup-app-list">
                    {apps.map((app) => (
                      <button
                        type="button"
                        key={app.id}
                        className={`setup-app${root === app.root && framework === app.framework ? ' active' : ''}`}
                        onClick={() => applyDetected(app)}
                      >
                        <span className="setup-app-top">
                          <strong>{app.framework}</strong>
                          <span className={`setup-confidence ${app.confidence}`}>
                            {app.confidence === 'high' ? 'confident' : 'check'}
                          </span>
                        </span>
                        <span className="setup-app-path">{app.root || 'repository root'}</span>
                        {app.command && <code>{app.command}</code>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="setup-grid">
                <label className="field">
                  <span className="field-label">Framework</span>
                  <input
                    className="input"
                    list="setup-frameworks"
                    value={framework}
                    onChange={(event) => setFramework(event.target.value)}
                    placeholder="Next.js"
                    spellCheck={false}
                  />
                  <datalist id="setup-frameworks">
                    {FRAMEWORKS.map((item) => (
                      <option value={item} key={item} />
                    ))}
                  </datalist>
                </label>

                <label className="field">
                  <span className="field-label">Project folder</span>
                  <input
                    className="input"
                    list="setup-folders"
                    value={root}
                    onChange={(event) => setRoot(event.target.value.replace(/\\/g, '/').replace(/^\.\/+/, ''))}
                    placeholder="repository root"
                    spellCheck={false}
                  />
                  <datalist id="setup-folders">
                    {folderOptions.map((item) => (
                      <option value={item} key={item || 'root'}>
                        {item || 'repository root'}
                      </option>
                    ))}
                  </datalist>
                </label>

                <label className="field setup-grid-wide">
                  <span className="field-label">How it runs</span>
                  <select
                    className="input"
                    value={mode}
                    onChange={(event) => chooseMode(event.target.value as AppMode)}
                  >
                    {MODE_LABELS.map((item) => (
                      <option value={item.value} key={item.value}>
                        {item.label} — {item.hint}
                      </option>
                    ))}
                  </select>
                </label>

                {(mode === 'node' || mode === 'python') && (
                  <label className="field">
                    <span className="field-label">Package manager</span>
                    <select
                      className="input"
                      value={packageManager}
                      onChange={(event) => setPackageManager(event.target.value)}
                    >
                      {mode === 'node' ? (
                        <>
                          <option value="npm">npm</option>
                          <option value="pnpm">pnpm</option>
                          <option value="yarn">yarn</option>
                          <option value="bun">bun</option>
                        </>
                      ) : (
                        <>
                          <option value="pip">pip</option>
                          <option value="poetry">poetry / pyproject</option>
                          <option value="pipenv">pipenv</option>
                        </>
                      )}
                    </select>
                  </label>
                )}

                {mode === 'node' && (
                  <label className="field">
                    <span className="field-label">Package script</span>
                    <input
                      className="input"
                      list="setup-scripts"
                      value={runScript}
                      onChange={(event) => setRunScript(event.target.value)}
                      placeholder="dev"
                      spellCheck={false}
                    />
                    <datalist id="setup-scripts">
                      {scriptOptions.map((item) => (
                        <option value={item} key={item} />
                      ))}
                    </datalist>
                  </label>
                )}

                {(mode === 'python' || mode === 'static') && (
                  <label className="field">
                    <span className="field-label">
                      Entry file {mode === 'python' && <em>required</em>}
                    </span>
                    <input
                      className="input"
                      list="setup-entries"
                      value={entryFile}
                      onChange={(event) => setEntryFile(event.target.value.replace(/\\/g, '/'))}
                      placeholder={mode === 'python' ? 'backend/app.py' : 'frontend/index.html'}
                      spellCheck={false}
                    />
                    <datalist id="setup-entries">
                      {entryOptions.map((item) => (
                        <option value={item} key={item} />
                      ))}
                    </datalist>
                  </label>
                )}

                {mode === 'python' && (
                  <>
                    <label className="field">
                      <span className="field-label">Python framework</span>
                      <select
                        className="input"
                        value={pythonModule ?? 'plain'}
                        onChange={(event) => setPythonModule(event.target.value as PythonModule)}
                      >
                        <option value="plain">Plain Python script</option>
                        <option value="django">Django</option>
                        <option value="flask">Flask</option>
                        <option value="fastapi">FastAPI</option>
                        <option value="streamlit">Streamlit</option>
                      </select>
                    </label>
                    {(pythonModule === 'flask' || pythonModule === 'fastapi') && (
                      <label className="field">
                        <span className="field-label">App variable</span>
                        <input
                          className="input"
                          value={pythonApp}
                          onChange={(event) => setPythonApp(event.target.value)}
                          placeholder="app"
                          spellCheck={false}
                        />
                      </label>
                    )}
                  </>
                )}

                {mode === 'java' && (
                  <label className="field">
                    <span className="field-label">Build tool</span>
                    <select
                      className="input"
                      value={javaTool}
                      onChange={(event) => setJavaTool(event.target.value as 'maven' | 'gradle')}
                    >
                      <option value="maven">Maven (pom.xml)</option>
                      <option value="gradle">Gradle (build.gradle)</option>
                    </select>
                  </label>
                )}

                <label className="field">
                  <span className="field-label">
                    Port <em>optional</em>
                  </span>
                  <input
                    className="input"
                    value={port}
                    onChange={(event) => setPort(event.target.value.replace(/[^\d]/g, ''))}
                    placeholder="auto"
                    inputMode="numeric"
                  />
                </label>

                <label className="field setup-grid-wide">
                  <span className="field-label">
                    Run command <em>optional override</em>
                  </span>
                  <input
                    className="input"
                    value={command}
                    onChange={(event) => setCommand(event.target.value)}
                    placeholder={commandPlaceholder(mode, runScript)}
                    spellCheck={false}
                  />
                </label>
              </div>

              <p className="setup-hint">
                LiveGrid uses the project’s own tooling. It never converts the framework, and custom commands are
                checked before they run.
              </p>

              {error && (
                <div className="form-error setup-error-line">
                  <TriangleAlert size={13} /> {error}
                </div>
              )}
            </>
          )}
        </div>

        <div className="modal-foot setup-foot">
          <span className="setup-foot-note">
            <CheckCircle2 size={12} /> Reused on restarts — no repeat prompts
          </span>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={Boolean(busy)}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void submit(false)}
            disabled={Boolean(busy) || loading}
          >
            {busy === 'save' ? <Spinner size={13} /> : <Save size={13} />} Save only
          </button>
          <button type="submit" className="btn btn-lime" disabled={Boolean(busy) || loading}>
            {busy === 'run' ? <Spinner size={13} /> : <Play size={13} />} Confirm and Run
          </button>
        </div>
      </form>
    </div>
  )
}

