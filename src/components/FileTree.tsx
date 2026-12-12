import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FileCode2, FileText, Folder, FolderOpen, Pencil, Search } from 'lucide-react'
import { api } from '../api'
import { Spinner } from './Toasts'

interface FileTreeProps {
  projectId: string
  onOpenFile: (path: string) => void
  onEditFile: (path: string) => void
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
  onOpenFile: (path: string) => void
  onEditFile: (path: string) => void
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
          placeholder="Filter files"
          spellCheck={false}
        />
      </div>
      <div className="tree-scroll">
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
      </div>
      <div className="tree-count">{filtered.length} files</div>
    </div>
  )
}
