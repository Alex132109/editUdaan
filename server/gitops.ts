import fs from 'node:fs'
import path from 'node:path'
import type { CommitInfo, Project } from '../shared/types.js'
import { execFileSafe, truncate } from './util.js'

const EXCLUDES = [
  'node_modules/',
  'dist/',
  'build/',
  '.next/',
  '.nuxt/',
  '.output/',
  'coverage/',
  '.cache/',
  '.vite/',
  '.turbo/',
]

function gitArgs(args: string[]): string[] {
  return ['-c', 'user.name=LiveGrid', '-c', 'user.email=livedit@localhost', ...args]
}

export async function git(projectDir: string, args: string[], timeout = 60_000) {
  return execFileSafe('git', gitArgs(args), { cwd: projectDir, timeout, maxBuffer: 32 * 1024 * 1024 })
}

export async function ensureGitRepo(dir: string): Promise<void> {
  const gitDir = path.join(dir, '.git')
  if (!fs.existsSync(gitDir)) {
    await execFileSafe('git', ['init', '-q'], { cwd: dir })
  }
  const excludeFile = path.join(gitDir, 'info', 'exclude')
  try {
    fs.mkdirSync(path.dirname(excludeFile), { recursive: true })
    const current = fs.existsSync(excludeFile) ? fs.readFileSync(excludeFile, 'utf8') : ''
    const missing = EXCLUDES.filter((entry) => !current.split(/\r?\n/).includes(entry))
    if (missing.length) {
      fs.appendFileSync(excludeFile, `\n# LiveGrid\n${missing.join('\n')}\n`)
    }
  } catch {
    // non critical
  }
}

export async function hasChanges(projectDir: string): Promise<boolean> {
  try {
    const { stdout } = await git(projectDir, ['status', '--porcelain'])
    return stdout.trim().length > 0
  } catch {
    return false
  }
}

export async function commitAll(projectDir: string, message: string): Promise<string | null> {
  try {
    await git(projectDir, ['add', '-A'])
    if (!(await hasChanges(projectDir))) return null
    const safeMessage = message.replace(/\s+/g, ' ').trim().slice(0, 120) || 'update'
    await git(projectDir, ['commit', '-q', '-m', safeMessage])
    const { stdout } = await git(projectDir, ['rev-parse', '--short', 'HEAD'])
    return stdout.trim()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Git commit failed: ${detail}`)
  }
}

export async function ensureInitialCommit(dir: string, message = 'import: initial snapshot'): Promise<void> {
  try {
    await git(dir, ['rev-parse', 'HEAD'])
  } catch {
    await commitAll(dir, message)
  }
}

export async function checkpointIfDirty(projectDir: string, reason: string): Promise<void> {
  if (await hasChanges(projectDir)) {
    await commitAll(projectDir, `checkpoint: ${reason}`)
  }
}

export async function listCommits(projectDir: string, limit = 20): Promise<CommitInfo[]> {
  try {
    const { stdout } = await git(projectDir, [
      'log',
      `-n`,
      String(limit),
      '--pretty=format:%h%x1f%s%x1f%cI%x1e',
    ])
    return stdout
      .split('\x1e')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [hash, subject, date] = entry.split('\x1f')
        return {
          hash,
          subject: subject ?? '',
          date: date ?? '',
          isLivedit: (subject ?? '').startsWith('livedit:'),
        }
      })
  } catch {
    return []
  }
}

export async function showCommit(projectDir: string, hash = 'HEAD'): Promise<string> {
  try {
    const { stdout } = await git(projectDir, ['show', '--patch', '--no-color', '--stat', hash], 30_000)
    return truncate(stdout, 120_000)
  } catch {
    return ''
  }
}

export async function lastCommitSubject(projectDir: string): Promise<string> {
  try {
    const { stdout } = await git(projectDir, ['log', '-1', '--pretty=format:%s'])
    return stdout.trim()
  } catch {
    return ''
  }
}

export async function undoLastEdit(projectDir: string): Promise<string> {
  const subject = await lastCommitSubject(projectDir)
  if (!subject.startsWith('livedit:')) {
    throw new Error('The latest commit was not a LiveGrid edit, so it will not be undone automatically.')
  }
  return commitAllReset(projectDir)
}

async function commitAllReset(projectDir: string): Promise<string> {
  await git(projectDir, ['reset', '--hard', 'HEAD~1'])
  return 'Reverted the latest LiveGrid edit.'
}

export async function currentBranch(projectDir: string): Promise<string | null> {
  try {
    const { stdout } = await git(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const branch = stdout.trim()
    return branch && branch !== 'HEAD' ? branch : null
  } catch {
    return null
  }
}

export async function projectDiff(project: Project): Promise<string> {
  return showCommit(project.dir)
}
