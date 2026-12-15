import fs from 'node:fs'
import path from 'node:path'
import fg from 'fast-glob'
import * as cheerio from 'cheerio'
import { parse as parseHtml } from 'parse5'
import type {
  ElementInfo,
  MovePayload,
  PlacePayload,
  Project,
  QuickResult,
  ResizePayload,
  TextPayload,
} from '../shared/types.js'
import { IGNORE_GLOBS, escapeRegex, listCodeFiles } from './locate.js'
import { checkpointIfDirty, commitAll, git, showCommit } from './gitops.js'
import { ensureDir } from './util.js'

function cleanSelector(selector: string): string {
  const value = String(selector ?? '')
    .replace(/[{}\n\r;]/g, ' ')
    .trim()
  if (value.length < 2 || value.length > 300) {
    throw new Error('The element selector is not usable for a code edit.')
  }
  return value
}

function cleanLabel(value: string): string {
  return value.replace(/\*\//g, '* /').replace(/\s+/g, ' ').trim().slice(0, 60)
}

function px(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 10) / 10
}

function findStaticStylesheet(project: Project): string | null {
  const entry = path.join(project.dir, project.stack.entryFile ?? 'index.html')
  if (!fs.existsSync(entry)) return null
  const html = fs.readFileSync(entry, 'utf8')
  for (const match of html.matchAll(/<link[^>]+href=["']([^"']+\.css[^"']*)["'][^>]*>/gi)) {
    const href = match[1].split('?')[0]
    if (/^(https?:)?\/\//.test(href) || href.startsWith('data:')) continue
    const relative = href.replace(/^\.\//, '').replace(/^\//, '')
    if (fs.existsSync(path.join(project.dir, relative))) return relative
  }
  return null
}

async function ensureStylesheet(project: Project): Promise<string> {
  const candidates = [
    'src/index.css',
    'src/App.css',
    'src/main.css',
    'src/global.css',
    'src/globals.css',
    'src/styles/global.css',
    'src/styles/globals.css',
    'app/globals.css',
    'styles/globals.css',
    'styles.css',
    'style.css',
    'index.css',
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(project.dir, candidate))) return candidate
  }
  if (project.stack.isStatic) {
    const linked = findStaticStylesheet(project)
    if (linked) return linked
  }
  const found = await fg('**/*.css', {
    cwd: project.dir,
    ignore: IGNORE_GLOBS,
    onlyFiles: true,
    suppressErrors: true,
  })
  if (found.length) {
    found.sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length || a.localeCompare(b))
    return found[0]
  }

  const newFile = project.stack.isStatic ? 'livedit.css' : 'src/livedit.css'
  const absolute = path.join(project.dir, newFile)
  ensureDir(path.dirname(absolute))
  if (!fs.existsSync(absolute)) {
    fs.writeFileSync(absolute, '/* LiveGrid visual edits */\n', 'utf8')
  }
  const entry = path.join(project.dir, 'index.html')
  if (fs.existsSync(entry)) {
    const html = fs.readFileSync(entry, 'utf8')
    if (!html.includes(newFile)) {
      const href = project.stack.isStatic ? `./${newFile.replace(/\\/g, '/')}` : `/${newFile.replace(/\\/g, '/')}`
      const tag = `  <link rel="stylesheet" href="${href}" />\n`
      const next = html.includes('</head>') ? html.replace('</head>', `${tag}</head>`) : `${tag}${html}`
      fs.writeFileSync(entry, next, 'utf8')
    }
  } else {
    throw new Error('No stylesheet was found in this project, and LiveGrid could not create one safely.')
  }
  return newFile
}

async function appendCss(project: Project, selector: string, declarations: Record<string, string>, note: string) {
  const stylesheet = await ensureStylesheet(project)
  const absolute = path.join(project.dir, stylesheet)
  const timestamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
  const body = Object.entries(declarations)
    .map(([key, value]) => `  ${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}: ${value};`)
    .join('\n')
  const block = `\n/* LiveGrid · ${timestamp} · ${cleanLabel(note)} */\n${selector} {\n${body}\n}\n`
  fs.appendFileSync(absolute, block, 'utf8')
  return stylesheet
}

async function changedFiles(projectDir: string): Promise<string[]> {
  try {
    const { stdout } = await git(projectDir, ['show', '--name-only', '--pretty=format:', 'HEAD'], 20_000)
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

async function finish(project: Project, message: string): Promise<QuickResult> {
  const commit = await commitAll(project.dir, `livedit: ${message}`)
  const diff = commit ? await showCommit(project.dir) : ''
  return {
    ok: true,
    message,
    files: commit ? await changedFiles(project.dir) : [],
    diff,
    commit,
  }
}

export async function quickMove(project: Project, payload: MovePayload): Promise<QuickResult> {
  const element = payload.element
  if (!element?.selector) throw new Error('No element was selected.')
  const selector = cleanSelector(element.selector)
  const dx = px(payload.delta?.x ?? 0)
  const dy = px(payload.delta?.y ?? 0)
  if (!dx && !dy) {
    return { ok: true, message: 'The element did not move.', files: [], diff: '', commit: null }
  }
  await checkpointIfDirty(project.dir, 'before visual move')

  const offsetX = Number.isFinite(payload.offset?.x) ? px(payload.offset!.x) : dx
  const offsetY = Number.isFinite(payload.offset?.y) ? px(payload.offset!.y) : dy
  const declarations: Record<string, string> = {}
  if (element.position === 'static' || !element.position || element.position === '') {
    declarations.position = 'relative'
  }
  declarations.left = `${offsetX}px`
  declarations.top = `${offsetY}px`
  await appendCss(project, selector, declarations, `move ${element.tag} "${element.text.slice(0, 30)}" by ${dx}, ${dy}`)

  return finish(
    project,
    `Moved <${element.tag}> by ${dx >= 0 ? '+' : ''}${dx}px, ${dy >= 0 ? '+' : ''}${dy}px using a visual offset`,
  )
}

export async function quickResize(project: Project, payload: ResizePayload): Promise<QuickResult> {
  const element = payload.element
  if (!element?.selector) throw new Error('No element was selected.')
  const selector = cleanSelector(element.selector)
  const width = Math.max(8, Math.min(4000, px(payload.width)))
  const height = Math.max(8, Math.min(4000, px(payload.height)))
  if (Math.abs(width - element.rect.width) < 1 && Math.abs(height - element.rect.height) < 1) {
    return { ok: true, message: 'The element size did not change.', files: [], diff: '', commit: null }
  }
  await checkpointIfDirty(project.dir, 'before visual resize')
  const declarations: Record<string, string> = { boxSizing: 'border-box', width: `${width}px`, height: `${height}px` }
  if (width > element.rect.width + 1) declarations.maxWidth = 'none'
  if (height > element.rect.height + 1) declarations.maxHeight = 'none'
  if (element.display?.startsWith('inline') && element.display !== 'inline-block') {
    declarations.display = 'inline-block'
  }
  await appendCss(project, selector, declarations, `resize ${element.tag} to ${width}×${height}`)
  return finish(project, `Resized <${element.tag}> to ${width}×${height}px`)
}

/** Resolve the page's source file (static/multi-page sites) from the overlay's page path. */
function resolvePageFile(pagePath: string | undefined, files: string[]): string | null {
  if (!pagePath) return null
  let rel = pagePath.split(/[?#]/)[0]
  try {
    rel = decodeURIComponent(rel)
  } catch {
    // keep the raw path
  }
  rel = rel.replace(/\\/g, '/').replace(/^\/+/, '')

  const candidates: string[] = []
  if (!rel) candidates.push('index.html')
  else if (rel.endsWith('/')) candidates.push(`${rel}index.html`)
  else {
    candidates.push(rel, `${rel}.html`)
    if (!/\.[a-z0-9]+$/i.test(rel)) candidates.push(`${rel}/index.html`)
  }

  const known = new Set(files.map((file) => file.replace(/\\/g, '/')))
  for (const candidate of candidates) {
    const normalized = candidate.replace(/^\/+/, '')
    if (known.has(normalized)) return normalized
  }
  return null
}

function textOccurrences(content: string, oldText: string, region?: { start: number; end: number }) {
  const start = region?.start ?? 0
  const end = region?.end ?? content.length
  const pattern = new RegExp(oldText.split(/\s+/).map(escapeRegex).join('\\s+'), 'g')
  return [...content.slice(start, end).matchAll(pattern)].map((match) => ({
    index: start + (match.index ?? 0),
    length: match[0].length,
  }))
}

export async function quickText(project: Project, payload: TextPayload): Promise<QuickResult> {
  const element = payload.element
  const oldText = (payload.oldText ?? '').trim()
  const newText = (payload.newText ?? '').trim()
  if (!element?.selector) throw new Error('No element was selected.')
  if (!oldText) throw new Error('The original text is empty.')
  if (!newText) throw new Error('The new text is empty.')
  if (/[<>{}]/.test(newText)) {
    throw new Error('That text contains characters LiveGrid will not write automatically. Ask the AI editor instead.')
  }

  const files = await listCodeFiles(project.dir)
  const pageFile = resolvePageFile(payload.pagePath, files)
  const searchFiles = pageFile ? [pageFile] : files
  let target: { file: string; content: string; index: number; length: number } | null = null
  let totalMatches = 0
  let anchored = false

  for (const file of searchFiles) {
    let content: string
    try {
      const stat = fs.statSync(path.join(project.dir, file))
      if (stat.size > 400 * 1024) continue
      content = fs.readFileSync(path.join(project.dir, file), 'utf8')
    } catch {
      continue
    }

    // The selected element's own markup is the safest anchor: shared headers and footers
    // repeat the same words all over big multi-page sites.
    const anchor = (element.html ?? '').trim()
    if (anchor) {
      const at = content.indexOf(anchor)
      if (at !== -1 && content.indexOf(anchor, at + 1) === -1) {
        const inside = textOccurrences(content, oldText, { start: at, end: at + anchor.length })
        if (inside.length === 1) {
          target = { file, content, index: inside[0].index, length: inside[0].length }
          anchored = true
          break
        }
      }
    }

    const matches = textOccurrences(content, oldText)
    if (matches.length) {
      totalMatches += matches.length
      if (matches.length === 1) {
        target = {
          file,
          content,
          index: matches[0].index,
          length: matches[0].length,
        }
      }
    }
  }

  if (!target || (!anchored && totalMatches !== 1)) {
    if (totalMatches > 1) {
      throw new Error(
        pageFile
          ? 'That text appears more than once on this page, so it cannot be safely changed automatically. Use the AI editor.'
          : 'That text appears in more than one place, so it cannot be safely changed automatically. Use the AI editor.',
      )
    }
    throw new Error(
      pageFile
        ? 'Could not locate that text in this page’s source file. Use the AI editor for this change.'
        : 'Could not locate that text in a source file. Use the AI editor for this change.',
    )
  }

  await checkpointIfDirty(project.dir, 'before text edit')
  const next = target.content.slice(0, target.index) + newText + target.content.slice(target.index + target.length)
  fs.writeFileSync(path.join(project.dir, target.file), next, 'utf8')
  return finish(project, `Changed text "${oldText.slice(0, 40)}" → "${newText.slice(0, 40)}"`)
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;')
}

function nodePath(node: any): number[] {
  const path: number[] = []
  let current = node
  while (current?.parent && current.parent.type !== 'root') {
    const parent = current.parent
    const siblings = (parent.children as any[]).filter(
      (child) => child.type === 'tag' || child.type === 'script' || child.type === 'style',
    )
    const index = siblings.indexOf(current)
    if (index === -1) return []
    path.unshift(index)
    current = parent
  }
  return path
}

function nodeAtPath(root: any, indexes: number[]): any {
  const topLevel = (root.childNodes ?? []).filter(
    (child: any) => typeof child.nodeName === 'string' && !child.nodeName.startsWith('#'),
  )
  let node: any = topLevel[0]
  if (!node) return null
  for (const index of indexes) {
    const children = (node.childNodes ?? []).filter(
      (child: any) => typeof child.nodeName === 'string' && !child.nodeName.startsWith('#'),
    )
    node = children[index]
    if (!node) return null
  }
  return node
}

function lineIndent(source: string, offset: number): string | null {
  const start = source.lastIndexOf('\n', Math.max(0, offset - 1)) + 1
  const before = source.slice(start, offset)
  return /^[ \t]*$/.test(before) ? before : null
}

function insertMarkup(
  source: string,
  location: { startOffset: number; endOffset: number; endTag?: { startOffset: number } },
  position: PlacePayload['position'],
  markup: string,
): string {
  if (position === 'before') {
    const indent = lineIndent(source, location.startOffset)
    if (indent !== null) {
      const lineStart = location.startOffset - indent.length
      return source.slice(0, lineStart) + indent + markup + '\n' + source.slice(lineStart)
    }
    return source.slice(0, location.startOffset) + markup + source.slice(location.startOffset)
  }
  if (position === 'after') {
    const indent = lineIndent(source, location.startOffset) ?? ''
    return source.slice(0, location.endOffset) + '\n' + indent + markup + source.slice(location.endOffset)
  }
  if (!location.endTag) {
    throw new Error('The target element cannot contain child elements.')
  }
  const closingIndent = lineIndent(source, location.endTag.startOffset)
  if (closingIndent !== null) {
    const lineStart = location.endTag.startOffset - closingIndent.length
    return source.slice(0, lineStart) + closingIndent + '  ' + markup + '\n' + source.slice(lineStart)
  }
  return (
    source.slice(0, location.endTag.startOffset) + markup + source.slice(location.endTag.startOffset)
  )
}

function existingButtonClass($: cheerio.CheerioAPI, scope: any): string {
  const rank = (value: string) => {
    if (/\bbtn-primary\b/.test(value)) return 0
    if (/\bbtn-lime\b/.test(value)) return 1
    if (/\bbtn\b/.test(value)) return 2
    if (/button/i.test(value)) return 3
    return 4
  }
  const scoped = scope
    .find('a, button')
    .toArray()
    .map((el: any) => $(el).attr('class') ?? '')
    .filter(Boolean)
  const global = $('a, button')
    .toArray()
    .map((el) => $(el).attr('class') ?? '')
    .filter(Boolean)
  const all = [...scoped, ...global].filter((value) => /\bbtn\b|button/i.test(value))
  all.sort((a, b) => rank(a) - rank(b))
  return all[0] ?? ''
}

function safeHref(value: string | undefined, fallback = '#'): string {
  const href = (value ?? '').trim()
  if (!href) return fallback
  if (/^(https?:\/\/|mailto:|tel:|\/|#|\.)/i.test(href)) return href
  return fallback
}

function placeholderImage(): string {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop stop-color="#e6f3d2"/><stop offset="1" stop-color="#cfe0f7"/>' +
    '</linearGradient></defs><rect width="960" height="540" fill="url(#g)"/>' +
    '<text x="480" y="282" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#65725a">Image placeholder</text></svg>'
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

export interface AddElementInput {
  target: ElementInfo
  position: PlacePayload['position']
  kind: 'button' | 'heading' | 'paragraph' | 'divider' | 'image' | 'link'
  label: string
  href?: string
}

export async function quickAdd(project: Project, input: AddElementInput): Promise<QuickResult> {
  if (!project.stack.isStatic) {
    throw new Error(
      'Quick-add is only available for static HTML projects. Connect an AI provider to add elements to framework projects.',
    )
  }
  const entry = project.stack.entryFile ?? 'index.html'
  const file = path.join(project.dir, entry)
  if (!fs.existsSync(file)) throw new Error('The project entry file was not found.')
  const original = fs.readFileSync(file, 'utf8')
  const $ = cheerio.load(original)

  let targetElement = $()
  try {
    targetElement = $(input.target.selector)
  } catch {
    targetElement = $()
  }
  if (targetElement.length !== 1 && input.target.id) {
    targetElement = $('[id]').filter((_, el) => $(el).attr('id') === input.target.id)
  }
  if (targetElement.length !== 1 && input.target.text) {
    const wanted = input.target.text.trim().replace(/\s+/g, ' ')
    const matches = $('*').filter((_, el) => {
      if ($(el).children().length > 0) return false
      return ($(el).text() || '').trim().replace(/\s+/g, ' ') === wanted
    })
    if (matches.length === 1) targetElement = matches
  }
  if (targetElement.length !== 1) {
    throw new Error('Could not map that drop point back to the HTML source. Use the AI editor for this element.')
  }

  const label = escapeText(input.label.trim() || 'New element')
  const href = safeHref(input.href)
  let markup = ''
  switch (input.kind) {
    case 'button': {
      const existing = existingButtonClass($, targetElement)
      const classAttr = existing ? ` class="${escapeAttr(existing)}"` : ''
      markup = `<a href="${escapeAttr(href)}"${classAttr}>${label}</a>`
      break
    }
    case 'link':
      markup = `<a href="${escapeAttr(href)}">${label}</a>`
      break
    case 'heading':
      markup = `<h2>${label}</h2>`
      break
    case 'paragraph':
      markup = `<p>${label}</p>`
      break
    case 'divider':
      markup = '<hr />'
      break
    case 'image':
      markup = `<img src="${escapeAttr(href === '#' ? placeholderImage() : href)}" alt="${escapeAttr(
        input.label || 'Image',
      )}" />`
      break
    default:
      throw new Error('Unsupported element type.')
  }

  const targetNode = targetElement.first()
  const pathFromRoot = nodePath(targetNode[0])
  const document = parseHtml(original, { sourceCodeLocationInfo: true })
  const sourceNode = nodeAtPath(document, pathFromRoot)
  const location = sourceNode?.sourceCodeLocation
  if (!location) {
    throw new Error('Could not map that drop point back to the HTML source. Use the AI editor for this element.')
  }
  const next = insertMarkup(original, location, input.position, markup)

  await checkpointIfDirty(project.dir, 'before adding an element')
  fs.writeFileSync(file, next, 'utf8')
  return finish(project, `Added a ${input.kind} to ${entry}`)
}

