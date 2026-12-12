import { spawn, execFile, type ExecFileOptions } from 'node:child_process'
import type { PrInfo, Project } from '../shared/types.js'
import { truncate } from './util.js'

export type { PrInfo }

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
}

/** Run git with a non-interactive environment (never prompts for credentials). */
function gitExec(dir: string, args: string[], timeout = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: dir, timeout, windowsHide: true, env: gitEnv(), maxBuffer: 32 * 1024 * 1024 } as ExecFileOptions, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || error.message || '').toString().trim()
        reject(new Error(truncate(detail, 600)))
        return
      }
      resolve({ stdout: stdout.toString(), stderr: stderr.toString() })
    })
  })
}

/** Ask Git Credential Manager for the stored github.com credential (never logs the secret). */
function storedGithubCredential(): Promise<{ username: string; token: string } | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: { username: string; token: string } | null) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      const child = spawn('git', ['credential', 'fill'], { windowsHide: true, env: gitEnv() })
      let out = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        out += chunk.toString()
      })
      child.on('error', () => finish(null))
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          // ignore
        }
        finish(null)
      }, 15_000)
      child.on('close', () => {
        clearTimeout(timer)
        const username = out.match(/^username=(.*)$/m)?.[1]?.trim()
        const token = out.match(/^password=(.*)$/m)?.[1]?.trim()
        finish(username && token ? { username, token } : null)
      })
      child.stdin?.write('protocol=https\nhost=github.com\n\n')
      child.stdin?.end()
    } catch {
      finish(null)
    }
  })
}

interface GhOptions {
  method?: string
  body?: unknown
}

async function githubApi(pathname: string, token: string, options: GhOptions = {}): Promise<any> {
  const response = await fetch(`https://api.github.com${pathname}`, {
    method: options.method ?? 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
      'user-agent': 'LiveGrid',
      'content-type': 'application/json',
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await response.text()
  let data: any = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { message: text }
  }
  if (!response.ok) {
    const detail =
      Array.isArray(data.errors) && data.errors.length
        ? data.errors.map((entry: { message?: string }) => entry?.message).filter(Boolean).join('; ')
        : data.message || `GitHub API returned ${response.status}`
    const error = new Error(truncate(String(detail), 600)) as Error & { status: number }
    error.status = response.status
    throw error
  }
  return data
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'project'
  )
}

/**
 * Push the workspace's LiveGrid commits to a new branch on the project's own
 * GitHub remote and open a pull request against its default branch.
 */
export async function requestPullRequest(project: Project): Promise<PrInfo> {
  let remoteUrl = ''
  try {
    remoteUrl = (await gitExec(project.dir, ['remote', 'get-url', 'origin'])).stdout.trim()
  } catch {
    throw new Error('This project has no Git remote, so a pull request cannot be opened.')
  }
  const match = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/i)
  if (!match) {
    throw new Error('Only projects hosted on GitHub can request a pull request.')
  }
  const owner = match[1]
  const repo = match[2]

  const log = (await gitExec(project.dir, ['log', '--pretty=format:%h%x1f%s', '-n', '200'])).stdout
  const livedit = log
    .split('\n')
    .map((line) => line.split('\x1f'))
    .filter(([, subject]) => (subject ?? '').trim().startsWith('livedit:'))
    .map(([hash, subject]) => ({ hash: (hash ?? '').trim(), subject: (subject ?? '').trim() }))
  if (livedit.length === 0) {
    throw new Error('There are no LiveGrid changes to include yet. Make an edit first, then request the PR.')
  }

  const credential = await storedGithubCredential()
  if (!credential) {
    throw new Error(
      'No GitHub credentials found on this machine. Sign in to GitHub once (for example by pushing a repo) so LiveGrid can authenticate.',
    )
  }
  const token = credential.token

  const repository = await githubApi(`/repos/${owner}/${repo}`, token)
  const base: string = repository.default_branch || 'main'

  const branch = `livedit/${slug(project.name)}-${Date.now().toString(36)}`
  try {
    await gitExec(project.dir, ['push', `origin`, `HEAD:refs/heads/${branch}`], 180_000)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (/403|401|permission|rejected|could not read Username|Authentication failed/i.test(detail)) {
      throw new Error(
        `GitHub refused the push for ${owner}/${repo}. Your login (${credential.username}) needs write access to that repository.`,
      )
    }
    throw new Error(`Could not push the branch "${branch}". ${detail}`)
  }

  const title = `LiveGrid edits (${livedit.length} change${livedit.length === 1 ? '' : 's'})`
  const body = [
    `Visual edits made in **LiveGrid** for \`${project.name}\`.`,
    '',
    ...livedit.map((entry) => `- \`${entry.hash}\` ${entry.subject}`),
    '',
    `Base: \`${base}\` · Head: \`${branch}\``,
  ].join('\n')

  let pr: { html_url: string }
  try {
    pr = await githubApi(`/repos/${owner}/${repo}/pulls`, token, {
      method: 'POST',
      body: { title, head: branch, base, body },
    })
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 422) {
      // A PR for this branch already exists — reuse it.
      const existing = await githubApi(
        `/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=1`,
        token,
      )
      if (Array.isArray(existing) && existing[0]?.html_url) {
        return { url: existing[0].html_url, branch, base, title, commits: livedit.map((entry) => entry.subject) }
      }
    }
    throw error
  }

  return {
    url: pr.html_url,
    branch,
    base,
    title,
    commits: livedit.map((entry) => entry.subject),
  }
}
