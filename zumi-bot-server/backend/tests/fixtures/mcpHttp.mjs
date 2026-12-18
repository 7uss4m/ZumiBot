// A bridge served over HTTP (the server's bridgeHttp.ts), reached as the Claude CLI reaches it: one POST per JSON-RPC
// message, its ${VAR} headers expanded from this process's env, the reply as JSON or a server-sent event stream.
const expand = (s, env) => String(s).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, k, d) => env[k] ?? d ?? '')

/** `{request, notify, close}` like the fakes' stdio clients, initialized; `close` aborts every call still open. */
export async function connectHttpMcp(cfg, o = {}) {
  const env = o.env ?? process.env
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  for (const [k, v] of Object.entries(cfg.headers ?? {})) headers[k] = expand(v, env)
  const open = new Set()
  let next = 0
  const post = (message, signal) => fetch(cfg.url, { method: 'POST', headers, body: JSON.stringify(message), signal })
  const client = {
    async request(method, params) {
      const id = ++next
      const ac = new AbortController()
      open.add(ac)
      try {
        const res = await post({ jsonrpc: '2.0', id, method, params }, ac.signal)
        if (!res.ok) throw new Error(`MCP server answered HTTP ${res.status}`)
        const text = await res.text()
        const messages = (res.headers.get('content-type') ?? '').includes('text/event-stream')
          ? text
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => JSON.parse(l.slice(5)))
          : [JSON.parse(text)]
        const reply = messages.find((m) => m?.id === id)
        if (!reply) throw new Error('MCP server sent no reply')
        if (reply.error) throw new Error(`MCP error ${reply.error.code}: ${reply.error.message}`)
        return reply.result
      } finally {
        open.delete(ac)
      }
    },
    notify(method, params) {
      void post({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }).catch(() => {})
    },
    close() {
      for (const ac of open) ac.abort()
      open.clear()
    }
  }
  await client.request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: o.name ?? 'fake-claude', version: '0.0.0' }
  })
  client.notify('notifications/initialized')
  return client
}
