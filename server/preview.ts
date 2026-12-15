import http from 'node:http'
import type { Socket } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import httpProxy from 'http-proxy'
import { PREVIEW_PORT, ROOT } from './util.js'
import { getTarget } from './runner.js'
import { listProjects } from './store.js'

const proxy = httpProxy.createProxyServer({
  selfHandleResponse: true,
  changeOrigin: true,
  ws: true,
  xfwd: false,
})

const COOKIE = 'lg_pid'

function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx === -1) continue
    const raw = part.slice(idx + 1).trim()
    try {
      result[part.slice(0, idx).trim()] = decodeURIComponent(raw)
    } catch {
      result[part.slice(0, idx).trim()] = raw
    }
  }
  return result
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function readBody(stream: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}

function decodeBody(buffer: Buffer, encoding: string | undefined): Buffer {
  try {
    if (encoding === 'gzip') return zlib.gunzipSync(buffer)
    if (encoding === 'deflate') return zlib.inflateSync(buffer)
    if (encoding === 'br') return zlib.brotliDecompressSync(buffer)
  } catch {
    return buffer
  }
  return buffer
}

function injectOverlay(html: string, projectId: string, origin: string): string {
  const script = [
    '\n<!-- LiveGrid preview overlay -->',
    `<script>window.__LIVEGRID_PROJECT_ID__=${JSON.stringify(projectId)};</script>`,
    `<script src="${origin}/overlay.js"></script>\n`,
  ].join('\n')
  const lower = html.toLowerCase()
  const bodyClose = lower.lastIndexOf('</body>')
  if (bodyClose !== -1) return html.slice(0, bodyClose) + script + html.slice(bodyClose)
  const htmlClose = lower.lastIndexOf('</html>')
  if (htmlClose !== -1) return html.slice(0, htmlClose) + script + html.slice(htmlClose)
  return html + script
}

function stripSecurityHeaders(headers: http.OutgoingHttpHeaders) {
  delete headers['x-frame-options']
  delete headers['content-security-policy']
  delete headers['content-security-policy-report-only']
  delete headers['cross-origin-opener-policy']
  delete headers['cross-origin-resource-policy']
}

function errorPage(title: string, detail: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;height:100vh;display:grid;place-items:center;background:#0a0c09;color:#e8f0e0;
      font:14px/1.6 ui-sans-serif,system-ui,sans-serif}
    .card{max-width:520px;padding:36px;border:1px solid #2a3320;border-radius:16px;background:#10150d;text-align:center}
    h1{margin:0 0 8px;font-size:20px;color:#c6ff5e}
    code{background:#1b2116;border:1px solid #2c3524;padding:2px 6px;border-radius:6px;color:#d9ffa2}
    p{color:#a8b59c}
  </style></head><body><div class="card"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>
  <p>Open the preview from the LiveGrid editor.</p></div></body></html>`
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url ?? '/', `http://127.0.0.1:${PREVIEW_PORT}`)
  const origin = `http://${req.headers.host ?? `127.0.0.1:${PREVIEW_PORT}`}`

  if (parsed.pathname === '/overlay.js') {
    const file = path.join(ROOT, 'public', 'overlay.js')
    if (!fs.existsSync(file)) {
      res.writeHead(404).end('overlay missing')
      return
    }
    res.writeHead(200, {
      'content-type': 'application/javascript; charset=utf-8',
      'cache-control': 'no-store',
    })
    fs.createReadStream(file).pipe(res)
    return
  }
  if (parsed.pathname === '/favicon.ico') {
    res.writeHead(204).end()
    return
  }

  const cookies = parseCookies(req.headers.cookie)
  const pathMatch = parsed.pathname.match(/^\/p\/([^/]+)(\/.*)?$/)
  let projectId: string | undefined
  let targetPath = parsed.pathname + parsed.search

  if (pathMatch) {
    projectId = decodeURIComponent(pathMatch[1])
    if (!pathMatch[2]) {
      res.writeHead(302, { location: `/p/${encodeURIComponent(projectId)}/${parsed.search}` })
      res.end()
      return
    }
    targetPath = (pathMatch[2] || '/') + parsed.search
  } else {
    projectId = cookies[COOKIE]
  }

  if (!projectId) {
    res.writeHead(404, { 'content-type': 'text/html' })
    res.end(errorPage('Preview not linked', 'This URL is not attached to a LiveGrid project iframe.'))
    return
  }

  const project = listProjects().find((item) => item.id === projectId)
  if (!project) {
    res.writeHead(404, { 'content-type': 'text/html' })
    res.end(errorPage('Project not found', 'This project is no longer in your LiveGrid workspace.'))
    return
  }

  const target = getTarget(projectId)
  if (!target) {
    res.writeHead(503, { 'content-type': 'text/html', 'cache-control': 'no-store' })
    res.end(
      errorPage(
        `${project.name} is not running`,
        'Start the project from the toolbar, then this preview will load automatically.',
      ),
    )
    return
  }

  req.url = targetPath
  req.headers['x-lg-project'] = projectId
  req.headers['x-lg-target'] = target

  proxy.web(req, res, { target }, (error) => {
    if (!res.headersSent) {
      const live = listProjects().find((item) => item.id === projectId)
      // The project was stopped or deleted while this request was on its way:
      // show the normal "not running" page instead of a scary proxy error.
      if (!live || live.run.status !== 'running' || !getTarget(projectId)) {
        res.writeHead(503, { 'content-type': 'text/html', 'cache-control': 'no-store' })
        res.end(
          errorPage(
            `${live?.name ?? project.name} is not running`,
            'Start the project from the toolbar, then this preview will load automatically.',
          ),
        )
        return
      }
      res.writeHead(502, { 'content-type': 'text/html' })
      res.end(
        errorPage(
          'Preview connection failed',
          `Could not reach ${project.name}'s server (${error.message}). It may still be starting, or it stopped — try Run again.`,
        ),
      )
    } else {
      res.end()
    }
  })
})

proxy.on('proxyReq', (proxyReq) => {
  proxyReq.setHeader('accept-encoding', 'identity')
  proxyReq.removeHeader('x-lg-project')
  proxyReq.removeHeader('x-lg-target')
})

proxy.on('proxyRes', async (proxyRes, req, res) => {
  const response = res as http.ServerResponse
  const headers = { ...proxyRes.headers }
  stripSecurityHeaders(headers)
  headers['cache-control'] = 'no-store, max-age=0'

  const cookies = parseCookies(req.headers.cookie)
  const requestProject = req.headers['x-lg-project']
  const projectId = typeof requestProject === 'string' && requestProject ? requestProject : cookies[COOKIE]
  const requestTarget = req.headers['x-lg-target']
  const liveTarget = typeof requestTarget === 'string' ? requestTarget : ''

  const contentType = String(headers['content-type'] ?? '')
  const isHtml = contentType.includes('text/html')

  if (isHtml) {
    let raw: Buffer
    try {
      raw = await readBody(proxyRes)
    } catch {
      if (!response.headersSent) {
        response.writeHead(502, { 'content-type': 'text/html' })
        response.end(errorPage('Preview connection failed', 'The project server closed the connection.'))
      } else {
        response.end()
      }
      return
    }
    const decoded = decodeBody(raw, headers['content-encoding'] as string | undefined)
    let html = decoded.toString('utf8')
    if (projectId) {
      const host = req.headers.host ?? `127.0.0.1:${PREVIEW_PORT}`
      html = injectOverlay(html, projectId, `http://${host}`)
    }
    delete headers['content-encoding']
    delete headers['content-length']
    delete headers['transfer-encoding']
    headers['content-type'] = 'text/html; charset=utf-8'
    if (projectId) {
      const existing = headers['set-cookie']
      const list = Array.isArray(existing) ? existing : existing ? [String(existing)] : []
      list.push(`${COOKIE}=${encodeURIComponent(projectId)}; Path=/; SameSite=Lax`)
      headers['set-cookie'] = list
    }
    const body = Buffer.from(html, 'utf8')
    response.writeHead(proxyRes.statusCode ?? 200, headers)
    response.end(body)
    return
  }

  const location = headers.location
  if (location && projectId && liveTarget) {
    try {
      const absolute = new URL(String(location), `${liveTarget}/`)
      if (absolute.href.startsWith(liveTarget)) {
        headers.location = `/p/${encodeURIComponent(projectId)}${absolute.href.slice(liveTarget.length) || '/'}`
      }
    } catch {
      // keep original
    }
  }

  response.writeHead(proxyRes.statusCode ?? 200, headers)
  // If the browser aborts (reload, iframe unmount), destroy the upstream
  // response too so no half-consumed request keeps the project server busy.
  response.on('close', () => {
    if (!response.writableEnded) proxyRes.destroy()
  })
  proxyRes.on('error', () => response.destroy())
  proxyRes.pipe(response)
})

proxy.on('error', (error, req, res) => {
  if ('writeHead' in res && !(res as http.ServerResponse).headersSent) {
    const response = res as http.ServerResponse
    response.writeHead(502, { 'content-type': 'text/html' })
    response.end(errorPage('Preview connection failed', error.message))
  } else if ('destroy' in res) {
    ;(res as Socket).destroy()
  }
})

server.on('upgrade', (req, socket, head) => {
  const parsed = new URL(req.url ?? '/', `http://127.0.0.1:${PREVIEW_PORT}`)
  const cookies = parseCookies(req.headers.cookie)
  const pathMatch = parsed.pathname.match(/^\/p\/([^/]+)(\/.*)?$/)
  const projectId = pathMatch ? decodeURIComponent(pathMatch[1]) : cookies[COOKIE]
  if (!projectId) {
    socket.destroy()
    return
  }
  const target = getTarget(projectId)
  if (!target) {
    socket.destroy()
    return
  }
  if (pathMatch) {
    req.url = (pathMatch[2] || '/') + parsed.search
  }
  proxy.ws(req, socket, head, { target }, () => {
    socket.destroy()
  })
})

export function startPreviewProxy() {
  server.listen(PREVIEW_PORT, process.env.HOST ?? '127.0.0.1', () => {
    console.log(`  preview proxy  http://127.0.0.1:${PREVIEW_PORT}`)
  })
}

export { PREVIEW_PORT }
