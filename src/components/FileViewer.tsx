import { useEffect, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { api } from '../api'
import { copyText } from '../lib/utils'
import { Spinner } from './Toasts'

interface FileViewerProps {
  projectId: string
  filePath: string
  onClose: () => void
}

export default function FileViewer({ projectId, filePath, onClose }: FileViewerProps) {
  const [content, setContent] = useState('')
  const [language, setLanguage] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    api
      .file(projectId, filePath)
      .then((data) => {
        if (!alive) return
        setContent(data.content)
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
    if (await copyText(content)) {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    }
  }

  const lines = content.split('\n').slice(0, 4000)

  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal file-modal" role="dialog" aria-modal="true" aria-label={filePath}>
        <div className="modal-head">
          <div className="file-head-text">
            <p className="kicker">Read-only source</p>
            <h2 className="file-path">{filePath}</h2>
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
          {!loading && !error && (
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
          <span>Read-only preview. Use the AI editor or visual tools to change files.</span>
          {content.split('\n').length > 4000 && <span>Showing first 4,000 lines</span>}
        </div>
      </div>
    </div>
  )
}
