import { useEffect, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileSearch,
  FileText,
  Folder,
  FolderOpen,
  Pencil,
  Search,
  X,
} from 'lucide-react'
import type { CodeMatch } from '../../shared/types'
import { api } from '../api'
import { Spinner } from './Toasts'

export interface FileTarget {
  /** 1-based line number from the code search result. */
  line: number
  /** The searched keyword, so the viewer can highlight it. */
  query: string
}

interface FileTreeProps {
  projectId: string
  onOpenFile: (path: string, target?: FileTarget) => void
  onEditFile: (path: string, target?: FileTarget) => void
}

interface TreeNode {
  name: string
  path: string
  dir: boolean
  children: TreeNode[]
}

function buildTree(files: string[]): TreeNode[] {
  const root: TreeNode[] = []
  for (const file of files) {
    const parts = file.split('/')
    let level = root
    let current = ''
    parts.forEach((part, index) => {
      current = current ? `${current}/${part}` : part
      const isDir = index < parts.length - 1
      let node = level.find((item) => item.name === part && item.dir === isDir)
      if (!node) {
        node = { name: part, path: current, dir: isDir, children: [] }
        level.push(node)
      }
      level = node.children
    })
  }
  const sortLevel = (items: TreeNode[]): TreeNode[] => {
    items.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
    items.forEach((item) => sortLevel(item.children))
    return items
  }
  return sortLevel(root)
}

function fileIcon(name: string) {
  if (/\.(md|mdx|txt|json)$/i.test(name)) return <FileText size={13} />
  return <FileCode2 size={13} />
}

function Highlight({ text, query }: { text: string; query: string }) {
  const needle = query.trim().toLowerCase()
  if (!needle) return <>{text}</>
  const lower = text.toLowerCase()
  const parts: React.ReactNode[] = []
  let from = 0
  let at = lower.indexOf(needle)
  while (at !== -1) {
    if (at > from) parts.push(text.slice(from, at))
    parts.push(<mark key={`${at}-${parts.length}`}>{text.slice(at, at + needle.length)}</mark>)
    from = at + needle.length
    at = lower.indexOf(needle, from)
  }
  if (from === 0) return <>{text}</>
  if (from < text.length) parts.push(text.slice(from))
  return <>{parts}</>
}

function TreeRow({
  node,
  depth,
  forceOpen,
  onOpenFile,
  onEditFile,
}: {
  node: TreeNode
  depth: number
  forceOpen: boolean
  onOpenFile: (path: string, target?: FileTarget) => void
  onEditFile: (path: string, target?: FileTarget) => void
}) {
  const [open, setOpen] = useState(depth === 0)
  const isOpen = forceOpen || open

  if (node.dir) {
    return (
      <div>
        <button
          className="tree-row tree-dir"
          style={{ paddingLeft: `${10 + depth * 14}px` }}
          onClick={() => setOpen((value) => !value)}
        >
          {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          {isOpen ? <FolderOpen size={13} className="tree-folder" /> : <Folder size={13} className="tree-folder" />}
          <span className="tree-name">{node.name}</span>
        </button>
        {isOpen && node.children.map((child) => (
          <TreeRow
            key={child.path}
            node={child}
            depth={depth + 1}
            forceOpen={forceOpen}
            onOpenFile={onOpenFile}
            onEditFile={onEditFile}
          />
        ))}
      </div>
    )
  }

  return (
    <div className="tree-file-wrap" style={{ paddingLeft: `${depth * 14}px` }}>
      <button
        className="tree-row tree-file"
        style={{ paddingLeft: `${10 + 14}px` }}
        onClick={() => onOpenFile(node.path)}
        title={node.path}
      >
        {fileIcon(node.name)}
        <span className="tree-name">{node.name}</span>
      </button>
      <button
        className="tree-edit-btn"
        title={`Edit ${node.name}`}
        aria-label={`Edit ${node.name}`}
        onClick={() => onEditFile(node.path)}
      >
        <Pencil size={11} />
      </button>
    </div>
  )
}

export default function FileTree({ projectId, onOpenFile, onEditFile }: FileTreeProps) {
  const [files, setFiles] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'files' | 'code'>('files')
  const [matches, setMatches] = useState<CodeMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError('')
    api
      .files(projectId)
      .then((data) => {
        if (alive) setFiles(data.files)
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : 'Could not load files.')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [projectId])

  const keyword = query.trim()

  // In "code" mode the keyword searches file contents, not just file names.
  useEffect(() => {
    if (mode !== 'code') return
    if (keyword.length < 2) {
      setMatches([])
      setSearchError('')
      setSearching(false)
      setTruncated(false)
      return
    }
    let alive = true
    setSearching(true)
    setSearchError('')
    const timer = window.setTimeout(() => {
      api
        .search(projectId, keyword)
        .then((data) => {
          if (!alive) return
          setMatches(data.matches)
          setTruncated(data.truncated)
        })
        .catch((err) => {
          if (!alive) return
          setMatches([])
          setSearchError(err instanceof Error ? err.message : 'Could not search inside files.')
        })
        .finally(() => {
          if (alive) setSearching(false)
        })
    }, 280)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [mode, keyword, projectId])

  const filtered = useMemo(() => {
    const value = query.trim().toLowerCase()
    if (!value) return files
    return files.filter((file) => file.toLowerCase().includes(value))
  }, [files, query])

  const tree = useMemo(() => buildTree(filtered), [filtered])

  return (
    <div className="file-tree">
      <div className="tree-search">
        <Search size={13} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={mode === 'code' ? 'Search inside files' : 'Filter files'}
          spellCheck={false}
          aria-label={mode === 'code' ? 'Search inside file contents' : 'Filter files by name'}
        />
        {query && (
          <button
            type="button"
            className="tree-search-clear"
            onClick={() => setQuery('')}
            title="Clear search"
            aria-label="Clear search"
          >
            <X size={12} />
          </button>
        )}
        <button
          type="button"
          className={`tree-search-toggle ${mode === 'code' ? 'active' : ''}`}
          onClick={() => setMode((value) => (value === 'files' ? 'code' : 'files'))}
          title={mode === 'code' ? 'Search file names instead' : 'Search inside file contents'}
          aria-pressed={mode === 'code'}
        >
          <FileSearch size={12} />
          Code
        </button>
      </div>
      <div className="tree-scroll">
        {mode === 'code' ? (
          <>
            {keyword.length < 2 && (
              <div className="tree-empty">Type at least 2 characters to search inside file contents.</div>
            )}
            {keyword.length >= 2 && searching && (
              <div className="tree-loading">
                <Spinner size={14} /> Searching…
              </div>
            )}
            {keyword.length >= 2 && !searching && searchError && (
              <div className="tree-error">{searchError}</div>
            )}
            {keyword.length >= 2 && !searching && !searchError && matches.length === 0 && (
              <div className="tree-empty">No code matches.</div>
            )}
            {matches.map((match) => (
              <div className="code-match-wrap" key={`${match.path}:${match.line}`}>
                <button
                  className="code-match"
                  onClick={() => onOpenFile(match.path, { line: match.line, query: keyword })}
                  title={`${match.path}:${match.line}`}
                >
                  <span className="code-match-file">
                    {match.path}
                    <span className="code-match-line">:{match.line}</span>
                  </span>
                  <span className="code-match-preview">
                    <Highlight text={match.preview} query={keyword} />
                  </span>
                </button>
                <button
                  className="tree-edit-btn"
                  title={`Edit ${match.path}`}
                  aria-label={`Edit ${match.path}`}
                  onClick={() => onEditFile(match.path, { line: match.line, query: keyword })}
                >
                  <Pencil size={11} />
                </button>
              </div>
            ))}
            {truncated && (
              <div className="tree-empty">
                Showing the first {matches.length} matches. Narrow the keyword.
              </div>
            )}
          </>
        ) : (
          <>
            {loading && (
              <div className="tree-loading">
                <Spinner size={14} /> Loading files…
              </div>
            )}
            {!loading && error && <div className="tree-error">{error}</div>}
            {!loading && !error && tree.length === 0 && <div className="tree-empty">No files match.</div>}
            {!loading &&
              !error &&
              tree.map((node) => (
                <TreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  forceOpen={Boolean(query.trim())}
                  onOpenFile={onOpenFile}
                  onEditFile={onEditFile}
                />
              ))}
          </>
        )}
      </div>
      <div className="tree-count">
        {mode === 'code'
          ? searching
            ? 'Searching…'
            : `${matches.length}${truncated ? '+' : ''} ${matches.length === 1 && !truncated ? 'match' : 'matches'}`
          : `${filtered.length} files`}
      </div>
    </div>
  )
}

