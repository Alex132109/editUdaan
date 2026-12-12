import { useEffect, useState } from 'react'
import { Check, Copy, Save, X } from 'lucide-react'
import { api } from '../api'
import { copyText } from '../lib/utils'
import { Spinner } from './Toasts'

interface FileViewerProps {
  projectId: string
  filePath: string
  onClose: () => void
  editable?: boolean
  onSaved?: (commit: string | null) => void
}

export default function FileViewer({ projectId, filePath, onClose, editable = false, onSaved }: FileViewerProps) {
  const [content, setContent] = useState('')
  const [draft, setDraft] = useState('')
  const [language, setLanguage] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedCommit, setSavedCommit] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setSaveError('')
    setSavedCommit(undefined)
    api
      .file(projectId, filePath)
      .then((data) => {
        if (!alive) return
        setContent(data.content)
        setDraft(data.content)
        setLanguage(data.language)
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Could not read this file.')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [projectId, filePath])

  async function copy() {
    if (await copyText(editable ? draft : content)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    }
  }

  async function save() {
    if (saving || draft === content) return
    setSaving(true)
    setSaveError('')
    try {
      const result = await api.saveFile(projectId, filePath, draft)
      setContent(draft)
      setSavedCommit(result.commit)
      onSaved?.(result.commit)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save this file.')
    } finally {
      setSaving(false)
    }
  }

  const dirty = editable && draft !== content
  const lines = content.split('\n').slice(0, 4000)

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal file-modal" role="dialog" aria-modal="true" aria-label={filePath}>
        <div className="modal-head">
          <div className="file-head-text">
            <p className="kicker">{editable ? 'Editing source' : 'Read-only source'}</p>
            <h2 className="file-path">
              {filePath}
              {editable && dirty && <span className="file-dirty"> •</span>}
            </h2>
          </div>
          <div className="modal-head-actions">
            <span className="lang-badge">{language || 'text'}</span>
            <button className="icon-btn" onClick={copy} title="Copy file">
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close file">
              <X size={17} />
            </button>
          </div>
        </div>
        <div className="file-body">
          {loading && <div className="file-loading"><Spinner /> Loading source…</div>}
          {!loading && error && <div className="file-error">{error}</div>}
          {!loading && !error && editable && (
            <textarea
              className="code-edit"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              aria-label={`Edit ${filePath}`}
            />
          )}
          {!loading && !error && !editable && (
            <div className="code-view">
              {lines.map((line, index) => (
                <div className="code-line" key={index}>
                  <span className="code-ln">{index + 1}</span>
                  <span className="code-text">{line || ' '}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="file-foot">
          {saveError ? (
            <span className="file-save-error">{saveError}</span>
          ) : editable ? (
            <span>
              {saving
                ? 'Saving…'
                : savedCommit === null
                  ? 'Saved — no changes to commit.'
                  : savedCommit
                    ? `Saved as ${savedCommit} (livedit: edit).`
                    : 'Saving writes the file and creates a livedit: commit.'}
            </span>
          ) : (
            <span>Read-only preview. Use the AI editor or visual tools to change files.</span>
          )}
          {editable && (
            <button className="btn btn-lime btn-sm" onClick={save} disabled={saving || !dirty || Boolean(error)}>
              {saving ? <Spinner size={12} /> : <Save size={13} />} Save
            </button>
          )}
          {content.split('\n').length > 4000 && <span>Showing first 4,000 lines</span>}
        </div>
      </div>
    </div>
  )
}
