import { afterEach, describe, expect, it } from 'vitest'
import { request } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { serveBridgeHttp, type BridgeHttp } from '../../../src/core/ipc/bridgeHttp'
import { claudeMcpConfig } from '../../../src/core/ipc/mcpSpec'
import { serveTodoIpc } from '../../../src/core/todos/todoIpc'
import { serveAskIpc } from '../../../src/core/asks/askIpc'

const GOOD = 'a'.repeat(64)
const runtime = {
  node: '/usr/bin/node',
  todoBridgeEntry: '/dist/todoBridge.mjs',
  askBridgeEntry: '/dist/askBridge.mjs',
  electronNode: true
}

let http: BridgeHttp | undefined
afterEach(async () => {
  await http?.close()
  http = undefined
})

/** A bridge whose `wait` tool runs until its signal aborts; records what the route opened and closed. */
function fakeBridge() {
  const log: string[] = []
  let aborted: () => void = () => {}
  const abortedP = new Promise<void>((r) => (aborted = r))
  const open = async (token: string) => {
    if (token !== GOOD) throw new Error('unknown token')
    log.push('open')
    const server = new Server({ name: 'zumibot_fake', version: '1' }, { capabilities: { tools: {} } })
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: 'wait', inputSchema: { type: 'object' as const, properties: {} } }]
    }))
    server.setRequestHandler(CallToolRequestSchema, async (_r, extra) => {
      await new Promise<void>((resolve) => extra.signal.addEventListener('abort', () => resolve()))
      aborted()
      return { content: [] }
    })
    return { server, close: () => void log.push('close') }
  }
  return { log, open, aborted: abortedP }
}

async function connect(url: string, token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
  return client
}

/** A raw request, for what an MCP client would never send. */
function raw(url: string, o: { method?: string; headers?: Record<string, string>; body?: string }): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: o.method ?? 'POST', headers: o.headers }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end(o.body)
  })
}
const init = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }
})
const jsonHeaders = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }

describe('serveBridgeHttp', () => {
  it('serves a registered bridge on loopback to the token its bridge accepts, one connection per request', async () => {
    http = await serveBridgeHttp()
    const fake = fakeBridge()
    const url = http.register('zumibot_fake', fake.open)
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/zumibot_fake$/)
    const client = await connect(url, GOOD)
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['wait'])
    await client.close()
    // initialize and tools/list each opened (and closed) their own; the initialized notification opened none.
    expect(fake.log).toEqual(['open', 'close', 'open', 'close'])
  })

  it('refuses a token its bridge does not know, without a sign-in status', async () => {
    http = await serveBridgeHttp()
    const url = http.register('zumibot_fake', fakeBridge().open)
    await expect(connect(url, 'b'.repeat(64))).rejects.toThrow()
    expect(await raw(url, { headers: { ...jsonHeaders, Authorization: `Bearer ${'b'.repeat(64)}` }, body: init })).toBe(403)
    expect(await raw(url, { headers: { ...jsonHeaders }, body: init })).toBe(401)
    expect(await raw(url, { headers: { ...jsonHeaders, Authorization: 'Bearer short' }, body: init })).toBe(401)
  })

  it('refuses a browser page (another Host or any Origin), a GET or DELETE, and an unknown path', async () => {
    http = await serveBridgeHttp()
    const url = http.register('zumibot_fake', fakeBridge().open)
    const auth = { ...jsonHeaders, Authorization: `Bearer ${GOOD}` }
    expect(await raw(url, { headers: { ...auth, Host: 'evil.example' }, body: init })).toBe(403)
    expect(await raw(url, { headers: { ...auth, Origin: 'http://evil.example' }, body: init })).toBe(403)
    expect(await raw(url, { method: 'GET', headers: auth })).toBe(405)
    expect(await raw(url, { method: 'DELETE', headers: auth })).toBe(405)
    expect(await raw(url.replace('zumibot_fake', 'other'), { headers: auth, body: init })).toBe(404)
    expect(await raw(url, { headers: auth, body: '{' })).toBe(400)
  })

  it('aborts a running call when its request closes, and closes the bridge connection', async () => {
    http = await serveBridgeHttp()
    const fake = fakeBridge()
    const client = await connect(http.register('zumibot_fake', fake.open), GOOD)
    const ac = new AbortController()
    const call = client.callTool({ name: 'wait', arguments: {} }, undefined, { signal: ac.signal })
    await new Promise((r) => setTimeout(r, 100))
    ac.abort()
    await expect(call).rejects.toThrow()
    await fake.aborted
    await client.close()
    expect(fake.log.filter((l) => l === 'open').length).toBe(fake.log.filter((l) => l === 'close').length)
  })

  it('refuses every request once closed', async () => {
    http = await serveBridgeHttp()
    const url = http.register('zumibot_fake', fakeBridge().open)
    await http.close()
    await expect(raw(url, { headers: { ...jsonHeaders, Authorization: `Bearer ${GOOD}` }, body: init })).rejects.toThrow()
  })
})

describe('bridges served over HTTP', () => {
  it('gives a Claude run the http form with the token in a header placeholder, and the stdio form to everyone else', async () => {
    http = await serveBridgeHttp()
    const ipc = await serveTodoIpc({ service: {} as never, watches: {} as never, reminders: {} as never, runtime, http })
    try {
      const turn = ipc.createTodoTurn({ chatId: 'c1', agent: () => 'ann', turn: 't1', label: 'l' })
      const token = turn.env.ZUMIBOT_TODOS_CAPABILITY!
      expect(turn.args[0]).toBe('--mcp-config')
      expect(JSON.parse(turn.args[1]!)).toEqual({
        mcpServers: {
          zumibot_todos: {
            type: 'http',
            url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp\/zumibot_todos$/),
            alwaysLoad: true,
            headers: { Authorization: 'Bearer ${ZUMIBOT_TODOS_CAPABILITY}' }
          }
        }
      })
      expect(turn.args.join(' ')).not.toContain(token)
      // Codex, ACP and a contained run keep the process.
      expect(turn.mcp.command).toBe('/usr/bin/node')
      expect(claudeMcpConfig(turn.mcp, { stdio: true }).mcpServers.zumibot_todos).toMatchObject({
        type: 'stdio',
        args: ['/dist/todoBridge.mjs']
      })
      turn.dispose()
    } finally {
      await ipc.close()
    }
  })

  it('runs the to-do tools for the turn the token names, and none after the turn ends', async () => {
    http = await serveBridgeHttp()
    const calls: unknown[][] = []
    const service = {
      agentList: async (...a: unknown[]) => {
        calls.push(a)
        return 'No open to-dos.'
      }
    }
    const ipc = await serveTodoIpc({ service: service as never, watches: {} as never, reminders: {} as never, runtime, http })
    const turn = ipc.createTodoTurn({ chatId: 'c1', agent: () => 'ann', turn: 't1', label: 'l' })
    const url = turn.mcp.http!.url
    const client = await connect(url, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
    try {
      expect((await client.listTools()).tools.map((t) => t.name)).toContain('list')
      expect(await client.callTool({ name: 'list', arguments: {} })).toEqual({ content: [{ type: 'text', text: 'No open to-dos.' }] })
      expect(calls).toEqual([['c1', 'ann']])
      turn.dispose()
      await expect(client.callTool({ name: 'list', arguments: {} })).rejects.toThrow()
      const token = turn.env.ZUMIBOT_TODOS_CAPABILITY!
      expect(await raw(url, { headers: { ...jsonHeaders, Authorization: `Bearer ${token}` }, body: init })).toBe(403)
    } finally {
      await client.close()
      await ipc.close()
    }
  })

  it("passes a cancelled ask on to the asked agent's run", async () => {
    http = await serveBridgeHttp()
    let signalled: AbortSignal | undefined
    const service = {
      ask: (_o: unknown, _c: unknown, signal: AbortSignal) => {
        signalled = signal
        return new Promise<string>(() => {})
      },
      sideAsk: async () => ''
    }
    const ipc = await serveAskIpc({ service, runtime, http })
    const turn = ipc.createAskTurn({ chatId: 'c1', agent: () => 'ann', chain: [], turn: 't1' })
    expect(turn.mcp.http?.tokenEnv).toBe('ZUMIBOT_ASKS_CAPABILITY')
    const client = await connect(turn.mcp.http!.url, turn.env.ZUMIBOT_ASKS_CAPABILITY!)
    try {
      const tool = (await client.listTools()).tools.find((t) => t.name !== 'ask_side')!
      const ac = new AbortController()
      const call = client.callTool({ name: tool.name, arguments: { agent: 'bob', message: 'hi' } }, undefined, { signal: ac.signal })
      await expect.poll(() => signalled).toBeDefined()
      ac.abort()
      await expect(call).rejects.toThrow()
      await expect.poll(() => signalled?.aborted).toBe(true)
    } finally {
      await client.close()
      turn.dispose()
      await ipc.close()
    }
  })
})
