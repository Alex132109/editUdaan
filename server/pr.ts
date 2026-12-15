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

interface RepoInfo {
  default_branch?: string
  full_name?: string
  fork?: boolean
  parent?: { full_name?: string } | null
  permissions?: { push?: boolean }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Return the signed-in user's fork of this repo, or null when it does not exist yet. */
async function findFork(login: string, repo: string, upstream: string, token: string): Promise<RepoInfo | null> {
  try {
    const fork = (await githubApi(`/repos/${login}/${repo}`, token)) as RepoInfo
    if (fork.fork && fork.parent?.full_name?.toLowerCase() === upstream.toLowerCase()) return fork
    throw new Error(
      `GitHub already has a repository named ${login}/${repo}, but it is not a fork of ${upstream}. Rename or delete it, then try again.`,
    )
  } catch (error) {
    if ((error as { status?: number }).status === 404) return null
    throw error
  }
}

/** Create a fork when needed and wait for GitHub to finish preparing it. */
async function ensureFork(owner: string, repo: string, token: string, login: string): Promise<RepoInfo> {
  const upstream = `${owner}/${repo}`
  const existing = await findFork(login, repo, upstream, token)
  if (existing) return existing

  try {
    await githubApi(`/repos/${owner}/${repo}/forks`, token, {
      method: 'POST',
      body: { default_branch_only: true },
    })
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 422) {
      const raced = await findFork(login, repo, upstream, token)
      if (raced) return raced
    }
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`GitHub could not create a fork of ${owner}/${repo}. ${detail}`)
  }

  // GitHub creates forks asynchronously, so the repo can briefly return 404.
  for (let attempt = 0; attempt < 20; attempt++) {
    await sleep(1500)
    const fork = await findFork(login, repo, upstream, token)
    if (fork) return fork
  }
  throw new Error(`GitHub is still preparing your fork ${login}/${repo}. Wait a minute, then try Request PR again.`)
}

interface PullInfo {
  number: number
  html_url: string
  head?: { ref?: string; repo?: { full_name?: string } | null }
  user?: { login?: string }
}

/** Find an open LiveGrid PR for this project so repeated clicks update it instead of duplicating it. */
async function findOpenPullRequest(
  owner: string,
  repo: string,
  base: string,
  headRepo: string,
  login: string | undefined,
  branchPrefix: string,
  token: string,
): Promise<PullInfo | null> {
  const pulls = (await githubApi(
    `/repos/${owner}/${repo}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`,
    token,
  )) as PullInfo[]
  if (!Array.isArray(pulls)) return null
  return (
    pulls.find((pr) => {
      const ref = pr.head?.ref ?? ''
      const repoName = pr.head?.repo?.full_name ?? ''
      return (
        repoName.toLowerCase() === headRepo.toLowerCase() &&
        ref.startsWith(branchPrefix) &&
        (!login || pr.user?.login?.toLowerCase() === login.toLowerCase())
      )
    }) ?? null
  )
}

/**
 * Push the workspace's LiveGrid commits to a new branch on the project's
 * GitHub remote — or the signed-in user's fork when upstream is read-only —
 * and open a pull request against the upstream default branch.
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

  const repository = (await githubApi(`/repos/${owner}/${repo}`, token)) as RepoInfo
  const base: string = repository.default_branch || 'main'
  const prefix = `livedit/${slug(project.name)}-`
  const viewer = (await githubApi('/user', token)) as { login?: string }
  const login = viewer.login
  const canPush = repository.permissions?.push === true

  let forkOwner: string | undefined
  let forkFullName: string | undefined
  let pushTarget = 'origin'
  let headRepoFullName = `${owner}/${repo}`

  if (!canPush) {
    if (!login) throw new Error('Could not determine which GitHub account is signed in.')
    const existingFork = await findFork(login, repo, `${owner}/${repo}`, token)
    if (existingFork) {
      forkOwner = login
      forkFullName = existingFork.full_name || `${login}/${repo}`
      pushTarget = `https://github.com/${forkFullName}.git`
      headRepoFullName = forkFullName
    }
  }

  // Reuse an open LiveGrid PR for this project instead of creating duplicate PRs.
  const existingPr =
    canPush || forkFullName
      ? await findOpenPullRequest(owner, repo, base, headRepoFullName, login, prefix, token)
      : null
  const reused = Boolean(existingPr?.head?.ref)
  const branch = reused && existingPr?.head?.ref ? existingPr.head.ref : `${prefix}${Date.now().toString(36)}`

  if (!canPush && !forkFullName) {
    if (!login) throw new Error('Could not determine which GitHub account is signed in.')
    const fork = await ensureFork(owner, repo, token, login)
    forkOwner = login
    forkFullName = fork.full_name || `${login}/${repo}`
    pushTarget = `https://github.com/${forkFullName}.git`
  }

  const prHead = forkOwner ? `${forkOwner}:${branch}` : branch
  const headQuery = forkOwner ? `${forkOwner}:${branch}` : `${owner}:${branch}`

  try {
    await gitExec(project.dir, ['push', pushTarget, `HEAD:refs/heads/${branch}`], 180_000)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    const authFailure = /403|401|permission|rejected|could not read Username|Authentication failed/i.test(detail)
    if (reused) {
      throw new Error(`Could not update the open pull request branch "${branch}". ${detail}`)
    }
    if (forkFullName) {
      if (authFailure) {
        throw new Error(
          `GitHub refused the push to your fork ${forkFullName}. Sign in to GitHub as ${forkOwner} again, then retry.`,
        )
      }
      throw new Error(`Could not push the branch "${branch}" to your fork ${forkFullName}. ${detail}`)
    }
    if (authFailure) {
      throw new Error(
        `GitHub refused the push for ${owner}/${repo}. Your login (${login ?? credential.username}) needs write access to that repository.`,
      )
    }
    throw new Error(`Could not push the branch "${branch}". ${detail}`)
  }

  const title = `LiveGrid edits (${livedit.length} change${livedit.length === 1 ? '' : 's'})`
  const headLabel = forkFullName ? `${forkFullName}:${branch}` : branch
  const body = [
    `Visual edits made in **LiveGrid** for \`${project.name}\`.`,
    '',
    ...livedit.map((entry) => `- \`${entry.hash}\` ${entry.subject}`),
    '',
    `Base: \`${base}\` · Head: \`${headLabel}\``,
  ].join('\n')
  const commits = livedit.map((entry) => entry.subject)

  if (existingPr) {
    // Keep the PR description in sync with the commits now on the branch.
    try {
      await githubApi(`/repos/${owner}/${repo}/pulls/${existingPr.number}`, token, {
        method: 'PATCH',
        body: { title, body },
      })
    } catch {
      // The push already updated the PR; a stale title/body is not fatal.
    }
    return {
      url: existingPr.html_url,
      branch,
      base,
      title,
      commits,
      fork: forkFullName,
      number: existingPr.number,
      reused: true,
    }
  }

  let pr: { html_url: string; number?: number }
  try {
    pr = await githubApi(`/repos/${owner}/${repo}/pulls`, token, {
      method: 'POST',
      body: { title, head: prHead, base, body },
    })
  } catch (error) {
    const status = (error as { status?: number }).status
    if (status === 422) {
      // A PR for this branch already exists — reuse it.
      const existing = await githubApi(
        `/repos/${owner}/${repo}/pulls?state=open&head=${encodeURIComponent(headQuery)}&per_page=1`,
        token,
      )
      if (Array.isArray(existing) && existing[0]?.html_url) {
        return {
          url: existing[0].html_url,
          branch,
          base,
          title,
          commits,
          fork: forkFullName,
          number: existing[0].number,
          reused: true,
        }
      }
    }
    throw error
  }

  return {
    url: pr.html_url,
    branch,
    base,
    title,
    commits,
    fork: forkFullName,
    number: pr.number,
    reused: false,
  }
}

