type Socket = { readyState: number; send: (data: string) => void }

const clients = new Set<Socket>()
export const logs = new Map<string, string[]>()

export function addClient(ws: Socket) {
  clients.add(ws)
  ws.send(JSON.stringify({ type: 'hello', dockerAvailable: null }))
  ws.send(JSON.stringify({ type: 'log-history', logs: Object.fromEntries(logs) }))
}

export function removeClient(ws: Socket) {
  clients.delete(ws)
}

export function broadcast(event: unknown) {
  const payload = JSON.stringify(event)
  for (const client of clients) {
    try {
      if (client.readyState === 1) client.send(payload)
    } catch {
      // ignore broken sockets
    }
  }
}

export function pushLog(projectId: string, line: string) {
  const clean = line.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')
  const list = logs.get(projectId) ?? []
  list.push(clean)
  if (list.length > 600) list.splice(0, list.length - 600)
  logs.set(projectId, list)
  broadcast({ type: 'log', projectId, line: clean })
}

export function clearLogs(projectId: string) {
  logs.set(projectId, [])
}
