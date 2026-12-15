import fs from 'node:fs'
import path from 'node:path'
import fg from 'fast-glob'
import type { CodeMatch, CodeSearchResult, LocateCandidate } from '../shared/types.js'
import { safeJoin, truncate } from './util.js'

export const IGNORE_GLOBS = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/.next/**',
  '**/.nuxt/**',
  '**/.output/**',
  '**/.vercel/**',
  '**/.cache/**',
  '**/.turbo/**',
  '**/coverage/**',
]

export const CODE_EXTENSIONS = [
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.vue',
  '.svelte',
  '.astro',
  '.mdx',
]

const LANGUAGE_MAP: Record<string, string> = {
  '.html': 'html',
  '.htm': 'html',
  '.css': 'css',
  '.scss': 'scss',
  '.sass': 'sass',
  '.less': 'less',
  '.js': 'javascript',
  '.jsx': 'jsx',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.vue': 'vue',
  '.svelte': 'svelte',
  '.astro': 'astro',
  '.mdx': 'mdx',
  '.json': 'json',
  '.md': 'markdown',
}

export function languageFor(file: string): string {
  return LANGUAGE_MAP[path.extname(file).toLowerCase()] ?? 'text'
}

export async function listProjectFiles(projectDir: string): Promise<string[]> {
  const files = await fg('**/*', {
    cwd: projectDir,
    ignore: IGNORE_GLOBS,
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    suppressErrors: true,
  })
  return files
    .filter((file) => !file.startsWith('data/'))
    .sort((a, b) => a.localeCompare(b))
    .slice(0, 2000)
}

export async function listCodeFiles(projectDir: string): Promise<string[]> {
  const patterns = CODE_EXTENSIONS.map((ext) => `**/*${ext}`)
  const files = await fg(patterns, {
    cwd: projectDir,
    ignore: IGNORE_GLOBS,
    onlyFiles: true,
    dot: false,
    followSymbolicLinks: false,
    suppressErrors: true,
  })
  return files.sort((a, b) => a.localeCompare(b)).slice(0, 900)
}

/**
 * Build a short snippet around a match so long lines never hide the keyword.
 */
function previewAround(line: string, needle: string): string {
  const compact = line.replace(/\s+/g, ' ').trim()
  const at = compact.toLowerCase().indexOf(needle.toLowerCase())
  if (at === -1) return truncate(compact, 180)
  const start = Math.max(0, at - 60)
  const end = Math.min(compact.length, at + needle.length + 90)
  return `${start > 0 ? '…' : ''}${compact.slice(start, end)}${end < compact.length ? '…' : ''}`
}

/**
 * Keyword search over the project's source files, used by the sidebar search.
 * Returns one row per matching line so the UI can point at exact locations.
 */
export async function searchCode(
  projectDir: string,
  rawQuery: string,
  limit = 80,
): Promise<CodeSearchResult> {
  const query = rawQuery.trim()
  if (query.length < 2) return { matches: [], truncated: false }

  const needle = query.toLowerCase()
  const files = (await listCodeFiles(projectDir)).filter(
    (file) => !/\.min\.|package-lock|yarn\.lock|pnpm-lock/i.test(file),
  )
  const matches: CodeMatch[] = []
  const maxPerFile = 6

  for (const file of files) {
    let content: string
    try {
      const stat = fs.statSync(path.join(projectDir, file))
      if (stat.size > 400 * 1024) continue
      content = fs.readFileSync(path.join(projectDir, file), 'utf8')
    } catch {
      continue
    }

    let fileMatches = 0
    const lines = content.split('\n')
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]
      const at = line.toLowerCase().indexOf(needle)
      if (at === -1) continue
      if (matches.length >= limit) return { matches, truncated: true }

      matches.push({
        path: file,
        line: index + 1,
        preview: previewAround(line, query),
      })
      fileMatches++
      if (fileMatches >= maxPerFile) break
    }
  }

  return { matches, truncated: false }
}

export function readTextFile(projectDir: string, relative: string): string {
  const absolute = safeJoin(projectDir, relative)
  const stat = fs.statSync(absolute)
  if (!stat.isFile()) throw new Error('That path is not a file.')
  if (stat.size > 1024 * 1024) throw new Error('File is too large to open (max 1 MB).')
  const content = fs.readFileSync(absolute, 'utf8')
  if (content.includes('\u0000')) throw new Error('Binary files cannot be opened here.')
  return content
}

export async function locateSource(
  projectDir: string,
  query: { text?: string; classes?: string[]; tag?: string; selector?: string },
): Promise<LocateCandidate[]> {
  const files = await listCodeFiles(projectDir)
  const text = (query.text ?? '').trim().toLowerCase()
  const classes = (query.classes ?? []).filter((name) => name.length > 2).slice(0, 8)
  const tag = (query.tag ?? '').toLowerCase()
  const candidates: LocateCandidate[] = []

  for (const file of files) {
    let content: string
    try {
      const stat = fs.statSync(path.join(projectDir, file))
      if (stat.size > 400 * 1024) continue
      content = fs.readFileSync(path.join(projectDir, file), 'utf8')
    } catch {
      continue
    }
    const lower = content.toLowerCase()
    let score = 0
    let matchIndex = -1

    if (text.length >= 4) {
      const idx = lower.indexOf(text)
      if (idx !== -1) {
        score += 12
        matchIndex = idx
      } else if (text.length >= 12) {
        const flexible = text.split(/\s+/).map(escapeRegex).join('[\\s\\S]{0,40}')
        try {
          const regex = new RegExp(flexible, 'i')
          const match = regex.exec(content)
          if (match) {
            score += 9
            matchIndex = match.index
          }
        } catch {
          // ignore invalid pattern
        }
      }
    }

    let classMatches = 0
    for (const name of classes) {
      if (lower.includes(name.toLowerCase())) {
        score += 3
        classMatches++
        if (matchIndex === -1) matchIndex = lower.indexOf(name.toLowerCase())
      }
    }
    if (classMatches >= 2) score += 2

    if (tag && (lower.includes(`<${tag}`) || file.endsWith(`.${tag}`))) score += 1

    if (query.selector && query.selector.length > 0) {
      const selectorClasses = [...query.selector.matchAll(/\.([A-Za-z0-9_-]{3,})/g)].map((m) => m[1])
      const hits = selectorClasses.filter((name) => lower.includes(name)).length
      score += hits
    }

    if (file.endsWith('.css') || file.endsWith('.scss')) score -= 4
    if (file.includes('package-lock') || file.endsWith('.min.js')) score -= 10

    if (score >= 4 && matchIndex !== -1) {
      const line = content.slice(0, matchIndex).split('\n').length
      const lineText = content.split('\n')[line - 1] ?? ''
      candidates.push({
        path: file,
        line,
        preview: truncate(lineText.trim().slice(0, 220), 220),
        score,
      })
    }
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 8)
}

export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

