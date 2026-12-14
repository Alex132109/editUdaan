import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const ROOT = path.resolve(process.cwd())
export const WORKSPACES_DIR = path.join(ROOT, 'workspaces')
export const DATA_DIR = path.join(ROOT, 'data')
export const SAMPLE_APP_DIR = path.join(ROOT, 'sample-app')
export const BRIDGE_PORT = 4700
export const PREVIEW_PORT = 4848

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true })
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base.slice(0, 48) || 'project'
}

export function uniqueDir(baseName: string): string {
  ensureDir(WORKSPACES_DIR)
  let name = baseName
  let i = 2
  while (fs.existsSync(path.join(WORKSPACES_DIR, name))) {
    name = `${baseName}-${i++}`
  }
  return path.join(WORKSPACES_DIR, name)
}

export function normalizeRepoSource(input: string): string {
  const value = input.trim()
  if (!value) throw new Error('Repository URL is required.')
  if (value.startsWith('http://') || value.startsWith('https://') || value.startsWith('git@') || value.startsWith('ssh://')) {
    return value
  }
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return `https://github.com/${value}.git`
  if (fs.existsSync(value)) return path.resolve(value)
  throw new Error('Enter a GitHub URL, owner/repo, or a local folder path.')
}

export function safeJoin(root: string, relative: string): string {
  const resolved = path.resolve(root, relative)
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep
  if (resolved !== root && !resolved.startsWith(rootWithSep)) {
    throw new Error('Path is outside of the project.')
  }
  return resolved
}

export function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
}

export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer()
    srv.once('error', () => resolve(false))
    srv.once('listening', () => {
      srv.close(() => resolve(true))
    })
    srv.listen(port, '127.0.0.1')
  })
}

export async function getFreePort(preferred?: number): Promise<number> {
  if (preferred && (await isPortFree(preferred))) return preferred
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address()
      const port = typeof address === 'object' && address ? address.port : 0
      srv.close(() => resolve(port))
    })
  })
}

export async function findFreePort(preferred = 3000, attempts = 50): Promise<number> {
  const start = Math.min(Math.max(preferred, 1024), 65535)
  for (let i = 0; i < attempts; i++) {
    const port = start + i
    if (port > 65535) break
    if (await isPortFree(port)) return port
  }
  return getFreePort()
}

export async function urlResponds(url: string, timeoutMs = 1500): Promise<boolean> {
  try {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return response.status > 0 && response.status < 500
  } catch {
    return false
  }
}

export async function execFileSafe(
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(command, args, {
    cwd: options.cwd,
    timeout: options.timeout ?? 120_000,
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    windowsHide: true,
  })
}

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeJson(file: string, value: unknown) {
  ensureDir(path.dirname(file))
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

export function truncate(value: string, max = 4000): string {
  if (value.length <= max) return value
  return value.slice(0, max) + `\n… (${value.length - max} more characters)`
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function todayIso() {
  return new Date().toISOString()
}

export function formatTime() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
