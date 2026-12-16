import fs from 'node:fs'
import path from 'node:path'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import websocket from '@fastify/websocket'
import fastifyStatic from '@fastify/static'
import { BRIDGE_PORT, PREVIEW_PORT, ROOT, findFreePort, isPortFree, urlResponds } from './util.js'
import { addClient, logs, removeClient } from './bus.js'
import { listProjects, removeProject, saveSettings, settings } from './store.js'
import { cancelSetup, configureProject, detectDocker, getSetupOptions, importDemo, importProject, importSnapshot } from './projects.js'
import {
  cleanupAll,
  cleanupOrphanedProjects,
  disposeRuntime,
  getTarget,
  isProjectRunning,
  prebuildDocker,
  startProject,
  stopProject,
} from './runner.js'
import { MAX_CONCURRENT_RUNS } from '../shared/limits.js'
import { startPreviewProxy } from './preview.js'
import { listProjectFiles, languageFor, locateSource, readTextFile, searchCode } from './locate.js'
import { checkpointIfDirty, commitAll, hasChanges, listCommits, showCommit, undoLastEdit } from './gitops.js'
import { quickAdd, quickMove, quickResize, quickText, type AddElementInput } from './quick.js'
import { runAiEdit } from './ai.js'
import { requestPullRequest } from './pr.js'
import { findProject } from './projects.js'
import { WORKSPACES_DIR, safeJoin, slugify } from './util.js'
import type {
  ElementInfo,
  MovePayload,
  PlacePayload,
  ResizePayload,
  RunConfigInput,
  TextPayload,
} from '../shared/types.js'

const app = Fastify({
  logger: false,
  bodyLimit: 12 * 1024 * 1024,
  requestTimeout: 600_000,
})

await app.register(websocket)

function publicSettings() {
  return {
    baseUrl: settings.baseUrl,
    model: settings.model,
    hasKey: Boolean(settings.apiKey),
  }
}

function safe(
  handler: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> | unknown,
) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(req, reply)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected error'
      reply.code(400).type('application/json').send({ error: message })
    }
  }
}

app.get('/api/health', () => ({
  ok: true,
  name: 'LiveGrid',
  previewPort: PREVIEW_PORT,
}))

app.get(
  '/ws',
  { websocket: true },
  (socket: any) => {
    addClient(socket)
    socket.on('close', () => removeClient(socket))
    socket.on('error', () => removeClient(socket))
  },
)

app.get('/api/system', async () => ({
  dockerAvailable: await detectDocker(),
}))

app.get('/api/ports/free', async (req) => {
  const query = (req.query ?? {}) as Record<string, unknown>
  const raw = Number(query.preferred)
  const preferred = Number.isInteger(raw) && raw >= 1024 && raw <= 65535 ? raw : 3000
  return { port: await findFreePort(preferred) }
})

app.get('/api/settings', () => publicSettings())

app.put(
  '/api/settings',
  safe(async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    if (typeof body.baseUrl === 'string') {
      const baseUrl = body.baseUrl.trim().replace(/\/+$/, '')
      if (!/^https?:\/\//.test(baseUrl)) {
        reply.code(400)
        return { error: 'The API base URL must start with http:// or https://' }
      }
      settings.baseUrl = baseUrl
    }
    if (typeof body.model === 'string') {
      const model = body.model.trim()
      if (!model) {
        reply.code(400)
        return { error: 'Model name is required.' }
      }
      settings.model = model
    }
    if (body.clearKey === true) {
      settings.apiKey = ''
    } else if (typeof body.apiKey === 'string' && body.apiKey.trim().length > 0) {
      settings.apiKey = body.apiKey.trim()
    }
    saveSettings({})
    return publicSettings()
  }),
)

app.get('/api/projects', () => ({
  projects: listProjects(),
  dockerAvailable: null,
}))

app.post(
  '/api/projects/stop-all',
  safe(async () => {
    const running = listProjects().filter(isProjectRunning)
    for (const project of running) {
      await stopProject(project)
    }
    return { stopped: running.length, projects: listProjects() }
  }),
)

app.post(
  '/api/projects/import',
  safe(async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const source = String(body.source ?? '')
    const branch = typeof body.branch === 'string' && body.branch.trim() ? body.branch.trim() : undefined
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined
    const project = await importProject({
      source,
      branch,
      name,
      onReady: (ready) => {
        if (!ready.stack.hasCompose) return
        // Warm the Docker image once the repo and host dependencies are ready,
        // so the first Run is fast.
        void detectDocker().then((available) => {
          if (available) void prebuildDocker(ready)
        })
      },
    })
    return { project }
  }),
)

app.post(
  '/api/projects/demo',
  safe(async () => {
    const project = await importDemo()
    return { project }
  }),
)

app.post(
  '/api/projects/snapshot',
  safe(async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>
    const project = await importSnapshot({
      url: String(body.url ?? ''),
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined,
    })
    return { project }
  }),
)

app.get(
  '/api/projects/:id',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    return { project: findProject(id) }
  }),
)

app.get(
  '/api/projects/:id/setup',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    return getSetupOptions(id)
  }),
)

app.post(
  '/api/projects/:id/configure',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const body = (req.body ?? {}) as RunConfigInput
    const project = await configureProject(id, body)
    return { project }
  }),
)

app.get(
  '/api/projects/:id/snapshot',
  safe(async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    if (!project.snapshot) throw new Error('This project is not a website snapshot.')
    const file = path.join(project.dir, 'index.html')
    if (!fs.existsSync(file)) throw new Error('The snapshot file is missing from the workspace.')
    reply.header('content-disposition', `attachment; filename="${slugify(project.name) || 'snapshot'}.html"`)
    reply.type('text/html; charset=utf-8')
    return fs.readFileSync(file)
  }),
)

app.post(
  '/api/projects/:id/run',
  safe(async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = (req.body ?? {}) as Record<string, unknown>
    const docker = body.docker === true
    const port = typeof body.port === 'number' && Number.isFinite(body.port) ? body.port : undefined
    const alreadyRunning = listProjects().filter(
      (item) => item.id !== project.id && isProjectRunning(item),
    )
    if (alreadyRunning.length >= MAX_CONCURRENT_RUNS) {
      reply.code(409)
      const names = alreadyRunning.map((item) => item.name).join(', ')
      return {
        error:
          `${names} ${alreadyRunning.length === 1 ? 'is' : 'are'} already running. ` +
          `LiveGrid keeps at most ${MAX_CONCURRENT_RUNS} sites live at once so your CPU and RAM stay free. ` +
          `Stop one from the running menu in the top bar, then try again.`,
      }
    }
    if (port !== undefined) {
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        reply.code(400)
        return { error: 'Choose a port between 1024 and 65535.' }
      }
      if (!(await isPortFree(port))) {
        reply.code(409)
        return { error: `Port ${port} is already in use. Choose another port.` }
      }
    }
    void startProject(project, { docker, port }).catch((error) => {
      console.error('startProject failed', error)
    })
    return { project }
  }),
)

app.post(
  '/api/projects/:id/stop',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    await stopProject(project)
    return { project }
  }),
)

app.get(
  '/api/projects/:id/ping',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const target = getTarget(id)
    if (!target) {
      return { reachable: false, target: null, status: project.run.status }
    }
    const ok = await urlResponds(target, 1500)
    return { reachable: ok, target, status: project.run.status }
  }),
)

app.get(
  '/api/projects/:id/logs',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    findProject(id)
    return { logs: logs.get(id) ?? [] }
  }),
)

app.get(
  '/api/projects/:id/files',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    return { files: await listProjectFiles(project.dir) }
  }),
)

app.get(
  '/api/projects/:id/search',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const { q } = req.query as { q?: string }
    const project = findProject(id)
    return await searchCode(project.dir, String(q ?? ''))
  }),
)

app.get(
  '/api/projects/:id/file',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const query = req.query as { path?: string }
    const project = findProject(id)
    if (!query.path) throw new Error('A file path is required.')
    return {
      path: query.path,
      language: languageFor(query.path),
      content: readTextFile(project.dir, query.path),
    }
  }),
)

app.post(
  '/api/projects/:id/file/save',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = (req.body ?? {}) as { path?: string; content?: string }
    if (!body.path) throw new Error('A file path is required.')
    if (typeof body.content !== 'string') throw new Error('File content is required.')
    if (Buffer.byteLength(body.content, 'utf8') > 2 * 1024 * 1024) {
      throw new Error('File is too large to save (max 2 MB).')
    }
    const absolute = safeJoin(project.dir, body.path)
    if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) {
      throw new Error('That file no longer exists in this project.')
    }
    const current = fs.readFileSync(absolute, 'utf8')
    if (current.includes(String.fromCharCode(0))) throw new Error('Binary files cannot be edited here.')
    if (current === body.content) return { path: body.path, commit: null }
    fs.writeFileSync(absolute, body.content, 'utf8')
    const commit = await commitAll(project.dir, `livedit: edit ${body.path}`)
    return { path: body.path, commit }
  }),
)

app.post(
  '/api/projects/:id/locate',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = (req.body ?? {}) as {
      text?: string
      classes?: string[]
      tag?: string
      selector?: string
    }
    return { candidates: await locateSource(project.dir, body) }
  }),
)

app.post(
  '/api/projects/:id/quick/move',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = req.body as unknown as MovePayload
    return quickMove(project, body)
  }),
)

app.post(
  '/api/projects/:id/quick/resize',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = req.body as unknown as ResizePayload
    return quickResize(project, body)
  }),
)

app.post(
  '/api/projects/:id/quick/text',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = req.body as unknown as TextPayload
    return quickText(project, body)
  }),
)

app.post(
  '/api/projects/:id/quick/add',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = req.body as unknown as PlacePayload & {
      kind: AddElementInput['kind']
      label: string
      href?: string
    }
    return quickAdd(project, {
      target: body.target,
      position: body.position,
      kind: body.kind,
      label: body.label,
      href: body.href,
    })
  }),
)

app.post(
  '/api/projects/:id/ai',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const body = (req.body ?? {}) as { instruction?: string; selection?: ElementInfo | null }
    const result = await runAiEdit(project, String(body.instruction ?? ''), body.selection ?? null)
    return result
  }),
)

app.get(
  '/api/projects/:id/changes',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const commits = await listCommits(project.dir)
    const dirty = await hasChanges(project.dir)
    return { commits, dirty }
  }),
)

app.get(
  '/api/projects/:id/diff',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const query = req.query as { hash?: string }
    const hash = query.hash && /^[a-f0-9]{4,40}$/i.test(query.hash) ? query.hash : 'HEAD'
    return { diff: await showCommit(project.dir, hash) }
  }),
)

app.post(
  '/api/projects/:id/undo',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const message = await undoLastEdit(project.dir)
    return { message, diff: await showCommit(project.dir) }
  }),
)

app.post(
  '/api/projects/:id/pr',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const pr = await requestPullRequest(project)
    return { pr }
  }),
)

app.delete(
  '/api/projects/:id',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    const workspaceRoot = path.resolve(WORKSPACES_DIR)
    const projectDir = path.resolve(project.dir)
    if (!projectDir.startsWith(workspaceRoot + path.sep)) {
      throw new Error('Refusing to delete a folder outside the LiveGrid workspaces directory.')
    }
    await cancelSetup(id)
    await stopProject(project)
    disposeRuntime(id)
    fs.rmSync(projectDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    // Python projects keep their virtual environment next to the workspaces.
    fs.rmSync(path.join(workspaceRoot, '.venvs', path.basename(projectDir)), {
      recursive: true,
      force: true,
      maxRetries: 3,
      retryDelay: 200,
    })
    removeProject(id)
    logs.delete(id)
    return { ok: true }
  }),
)

app.post(
  '/api/projects/:id/checkpoint',
  safe(async (req) => {
    const { id } = req.params as { id: string }
    const project = findProject(id)
    await checkpointIfDirty(project.dir, 'manual checkpoint')
    const commit = await commitAll(project.dir, 'checkpoint: manual snapshot')
    return { commit }
  }),
)

const distDir = path.join(ROOT, 'dist')
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  await app.register(fastifyStatic, { root: distDir, prefix: '/' })
  app.setNotFoundHandler((req, reply) => {
    if (req.raw.url?.startsWith('/api')) {
      reply.code(404).send({ error: 'Not found' })
      return
    }
    return (reply as unknown as { sendFile: (file: string) => unknown }).sendFile('index.html')
  })
}

// A previous bridge (often a `tsx watch` reload) can leave project dev servers
// running with no runtime attached. Stop them before serving requests — but
// only when no other bridge instance owns the port.
const staleProcesses = (await isPortFree(BRIDGE_PORT))
  ? await cleanupOrphanedProjects(listProjects())
  : 0

await detectDocker()

try {
  await app.listen({ port: BRIDGE_PORT, host: process.env.HOST ?? '127.0.0.1' })
  console.log('')
  console.log('  LiveGrid bridge   http://127.0.0.1:' + BRIDGE_PORT)
  console.log('  LiveGrid editor   http://127.0.0.1:5173  (npm run dev)')
  console.log('  Preview proxy     http://127.0.0.1:' + PREVIEW_PORT)
  if (staleProcesses > 0) {
    console.log(`  Stopped ${staleProcesses} stale project process${staleProcesses === 1 ? '' : 'es'}`)
  }
  startPreviewProxy()
} catch (error) {
  console.error('Failed to start the LiveGrid bridge:', error)
  process.exit(1)
}

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  console.log('\n  Shutting down LiveGrid…')
  try {
    await cleanupAll()
    await app.close()
  } catch {
    // ignore
  }
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection:', reason)
})

