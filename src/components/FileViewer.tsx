import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy, Pencil, Save, Search, X } from 'lucide-react'
import { api } from '../api'
import { copyText } from '../lib/utils'
import { Spinner } from './Toasts'

interface FileViewerProps {
  projectId: string
  filePath: string
  onClose: () => void
  editable?: boolean
  onEdit?: () => void
  onSaved?: (commit: string | null) => void
  /** Keyword from the code search result; opens Find with the word highlighted. */
  initialQuery?: string
  /** 1-based line from the code search result to jump to. */
  initialLine?: number
}

interface FindMatch {
  index: number
  line: number
  start: number
  end: number
  offset: number
}

export default function FileViewer({
  projectId,
  filePath,
  onClose,
  editable = false,
  onEdit,
  onSaved,
  initialQuery,
  initialLine,
}: FileViewerProps) {
  const [content, setContent] = useState('')
  const [draft, setDraft] = useState('')
  const [language, setLanguage] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedCommit, setSavedCommit] = useState<string | null | undefined>(undefined)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [activeMatch, setActiveMatch] = useState(0)
  const [pendingLine, setPendingLine] = useState<number | null>(null)

  const findInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const codeBodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    setSaveError('')
    setSavedCommit(undefined)
    setFindOpen(false)
    setFindQuery('')
    setActiveMatch(0)
    setPendingLine(null)
    api
      .file(projectId, filePath)
      .then((data) => {
        if (!alive) return
        setContent(data.content)
        setDraft(data.content)
        setLanguage(data.language)
        const query = initialQuery?.trim()
        if (query) {
          setFindOpen(true)
          setFindQuery(query)
          setPendingLine(initialLine ?? null)
        }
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
  const lines = useMemo(() => content.split('\n').slice(0, 4000), [content])

  // Find in the visible source: the textarea draft while editing, the shown lines otherwise.
  // Textareas normalize CRLF/CR to LF, so normalize the draft the same way or
  // match offsets drift on files saved with Windows line endings.
  const normalizedDraft = useMemo(() => draft.replace(/\r\n?/g, '\n'), [draft])
  const searchable = editable ? normalizedDraft : lines.join('\n')
  const find = useMemo(() => {
    const query = findQuery.trim()
    const matches: FindMatch[] = []
    const byLine = new Map<number, FindMatch[]>()
    if (!findOpen || !query || !searchable) return { query, matches, byLine }

    const needle = query.toLowerCase()
    const sourceLines = searchable.split('\n')
    let offset = 0
    for (let lineIndex = 0; lineIndex < sourceLines.length; lineIndex++) {
      const line = sourceLines[lineIndex]
      const lower = line.toLowerCase()
      let at = lower.indexOf(needle)
      while (at !== -1) {
        const match: FindMatch = {
          index: matches.length,
          line: lineIndex,
          start: at,
          end: at + needle.length,
          offset: offset + at,
        }
        matches.push(match)
        const lineMatches = byLine.get(lineIndex)
        if (lineMatches) lineMatches.push(match)
        else byLine.set(lineIndex, [match])
        at = lower.indexOf(needle, at + Math.max(1, needle.length))
      }
      offset += line.length + 1
    }
    return { query, matches, byLine }
  }, [findOpen, findQuery, searchable])

  const total = find.matches.length
  const current = total ? Math.min(activeMatch, total - 1) : 0

  useEffect(() => {
    setActiveMatch(0)
  }, [findQuery, findOpen])

  // Jump straight to the line the user clicked in the code search results.
  useEffect(() => {
    if (!findOpen || !find.query || pendingLine == null || !find.matches.length) return
    const index = find.matches.findIndex((match) => match.line + 1 === pendingLine)
    setActiveMatch(index === -1 ? 0 : index)
    setPendingLine(null)
  }, [findOpen, find.query, find.matches, pendingLine])

  useEffect(() => {
    if (!findOpen) return
    findInputRef.current?.focus()
    findInputRef.current?.select()
  }, [findOpen])

  useEffect(() => {
    if (!findOpen || !total) return
    const match = find.matches[current]
    if (!match) return
    if (editable) {
      const area = textareaRef.current
      if (!area) return
      area.setSelectionRange(match.offset, match.offset + (match.end - match.start))
      const lineHeight = Number.parseFloat(window.getComputedStyle(area).lineHeight) || 17
      area.scrollTop = Math.max(0, (match.line - 3) * lineHeight)
    } else {
      const node = codeBodyRef.current?.querySelector<HTMLElement>(`[data-line="${match.line}"]`)
      node?.scrollIntoView({ block: 'center' })
    }
  }, [findOpen, total, current, editable, find.matches])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
      } else if (event.key === 'Escape' && findOpen) {
        setFindOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [findOpen])

  function stepMatch(delta: number) {
    if (!total) return
    setActiveMatch((current + delta + total) % total)
  }

  function renderLine(line: string, lineIndex: number) {
    const hits = find.byLine.get(lineIndex)
    if (!hits?.length) return line || ' '
    const parts: React.ReactNode[] = []
    let from = 0
    for (const hit of hits) {
      if (hit.start > from) parts.push(line.slice(from, hit.start))
      parts.push(
        <mark key={hit.index} className={hit.index === current ? 'active' : undefined}>
          {line.slice(hit.start, hit.end)}
        </mark>,
      )
      from = hit.end
    }
    if (from < line.length) parts.push(line.slice(from))
    return parts
  }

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
            <button
              className={`icon-btn ${findOpen ? 'on' : ''}`}
              onClick={() => setFindOpen((value) => !value)}
              title="Find in file (Ctrl+F)"
              aria-label="Find in file"
              aria-pressed={findOpen}
            >
              <Search size={16} />
            </button>
            {!editable && onEdit && (
              <button className="btn btn-outline btn-sm" onClick={onEdit} title={`Edit ${filePath}`}>
                <Pencil size={13} /> Edit
              </button>
            )}
            <button className="icon-btn" onClick={copy} title="Copy file">
              {copied ? <Check size={16} /> : <Copy size={16} />}
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close file">
              <X size={17} />
            </button>
          </div>
        </div>

        {findOpen && (
          <div className="file-find">
            <Search size={13} />
            <input
              ref={findInputRef}
              value={findQuery}
              onChange={(event) => setFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  stepMatch(event.shiftKey ? -1 : 1)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setFindOpen(false)
                }
              }}
              placeholder="Find in this file"
              spellCheck={false}
              aria-label="Find in this file"
            />
            <span className="file-find-count">
              {find.query ? (total ? `${current + 1} / ${total}` : 'No matches') : ''}
            </span>
            <button
              className="icon-btn tiny"
              onClick={() => stepMatch(-1)}
              disabled={!total}
              title="Previous match (Shift+Enter)"
              aria-label="Previous match"
            >
              <ChevronUp size={13} />
            </button>
            <button
              className="icon-btn tiny"
              onClick={() => stepMatch(1)}
              disabled={!total}
              title="Next match (Enter)"
              aria-label="Next match"
            >
              <ChevronDown size={13} />
            </button>
            <button
              className="icon-btn tiny"
              onClick={() => setFindOpen(false)}
              title="Close search (Esc)"
              aria-label="Close search"
            >
              <X size={13} />
            </button>
          </div>
        )}

        <div className="file-body" ref={codeBodyRef}>
          {loading && <div className="file-loading"><Spinner /> Loading source…</div>}
          {!loading && error && <div className="file-error">{error}</div>}
          {!loading && !error && editable && (
            <textarea
              ref={textareaRef}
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
                <div className="code-line" key={index} data-line={index}>
                  <span className="code-ln">{index + 1}</span>
                  <span className="code-text">{renderLine(line, index)}</span>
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
            <span>
              {onEdit ? 'Read-only preview. Click Edit to change this file.' : 'Read-only preview. Use the AI editor or visual tools to change files.'}
            </span>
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

