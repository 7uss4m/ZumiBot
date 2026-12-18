import { userInfo } from 'node:os'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { mem0Fetch } from './mem0Fetch'

const SERVER_NAME = 'mem0'
const USER_AGENT = 'ZumiBot-Mem0-MCP/1.0'
const TIMEOUT_MS = 20_000
// Every request goes through the retry rule (mem0Fetch.ts): reads retry dropped connections, writes only unopened ones.
const request = mem0Fetch({ fetch: (url, init) => fetch(url, init) })

const MEM0_TOOLS = [
  {
    name: 'mem0_search',
    description:
      'Semantically search long-term Mem0 memories. Defaults to combining this agent’s private memories with shared user facts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language query to search for.' },
        scope: {
          type: 'string',
          enum: ['both', 'agent', 'shared'],
          description: 'Which memories to search: "both" (agent + shared, default), "agent" (this agent only), or "shared" (user-wide facts only).'
        },
        agent_id: { type: 'string', description: 'Optional override for agent namespace (defaults to the active agent).' },
        limit: { type: 'integer', minimum: 1, maximum: 25, description: 'Maximum memories to return (default 8).' }
      },
      required: ['query']
    }
  },
  {
    name: 'mem0_add',
    description:
      'Save a durable fact, preference, environment detail, or agent-specific rule into Mem0. Defaults to this agent’s private memory; pass scope="shared" for user-wide facts.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Clear, standalone fact or preference to remember.' },
        scope: {
          type: 'string',
          enum: ['agent', 'shared'],
          description: '"agent" stores privately for this agent (default); "shared" stores in the user-wide profile.'
        },
        agent_id: { type: 'string', description: 'Optional override for agent namespace when scope is "agent".' },
        kind: { type: 'string', description: 'Optional category tag such as fact, preference, rule, or project.' }
      },
      required: ['text']
    }
  },
  {
    name: 'mem0_list',
    description: 'List stored Mem0 facts for this agent, shared user profile, or both (includes fact IDs for deletion).',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['both', 'agent', 'shared'],
          description: '"both" (default), "agent" (this agent only), or "shared" (user-wide profile only).'
        },
        agent_id: { type: 'string', description: 'Optional override for agent namespace.' }
      }
    }
  },
  {
    name: 'mem0_delete',
    description: 'Delete an outdated or incorrect Mem0 memory by its fact ID (from mem0_search or mem0_list).',
    inputSchema: {
      type: 'object',
      properties: {
        fact_id: { type: 'string', description: 'The ID of the memory fact to delete.' }
      },
      required: ['fact_id']
    }
  }
]

interface BridgeConfig {
  baseUrl: string
  token: string
  cfClientId: string
  cfClientSecret: string
  userId: string
  defaultAgent: string
  defaultIncludeShared: boolean
}

function resolveUserId(): string {
  const envUser = process.env['ZUMIBOT_MEMORY_USER_ID']?.trim()
  if (envUser) return envUser
  try {
    return userInfo().username || 'default'
  } catch {
    return 'default'
  }
}

function authHeaders(cfg: BridgeConfig, json = false): Record<string, string> {
  const h: Record<string, string> = { 'User-Agent': USER_AGENT }
  if (json) h['Content-Type'] = 'application/json'
  if (cfg.token) {
    if (cfg.token.startsWith('eyJ')) h['Authorization'] = `Bearer ${cfg.token}`
    else h['X-API-Key'] = cfg.token
  }
  if (cfg.cfClientId && cfg.cfClientSecret) {
    h['CF-Access-Client-Id'] = cfg.cfClientId
    h['CF-Access-Client-Secret'] = cfg.cfClientSecret
  }
  return h
}

function extractRows(raw: unknown): Record<string, unknown>[] {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.['results'])
      ? (obj['results'] as unknown[])
      : Array.isArray(obj?.['facts'])
        ? (obj['facts'] as unknown[])
        : []
  return list.filter((i): i is Record<string, unknown> => Boolean(i && typeof i === 'object'))
}

function agentOf(row: Record<string, unknown>): string {
  const meta = row['metadata'] && typeof row['metadata'] === 'object' ? (row['metadata'] as Record<string, unknown>) : null
  const raw = row['agent_id'] ?? meta?.['agent_id']
  return typeof raw === 'string' ? raw.trim() : ''
}

function formatRows(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return 'No matching memories found.'
  const lines: string[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    const text = String(r['memory'] ?? r['text'] ?? r['content'] ?? '').trim()
    if (!text) continue
    const id = typeof r['id'] === 'string' && r['id'] ? r['id'] : ''
    const key = id || text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const aid = agentOf(r)
    const tag = aid ? `[agent:${aid}]` : '[shared]'
    lines.push(`- ${tag} ${text}${id ? ` [id: ${id}]` : ''}`)
  }
  return lines.length > 0 ? lines.join('\n') : 'No matching memories found.'
}

async function runTool(cfg: BridgeConfig, name: string, rawArgs: Record<string, unknown>): Promise<string> {
  const base = cfg.baseUrl.replace(/\/+$/, '')
  const explicitAgent = typeof rawArgs['agent_id'] === 'string' ? rawArgs['agent_id'].trim() : ''
  const activeAgent = explicitAgent || cfg.defaultAgent

  if (name === 'mem0_search') {
    const query = typeof rawArgs['query'] === 'string' ? rawArgs['query'].trim() : ''
    if (!query) throw new Error('query is required')
    const scope = typeof rawArgs['scope'] === 'string' ? rawArgs['scope'] : cfg.defaultIncludeShared ? 'both' : 'agent'
    const limit = typeof rawArgs['limit'] === 'number' && Number.isFinite(rawArgs['limit']) ? Math.max(1, Math.min(25, Math.round(rawArgs['limit']))) : 8
    const agentId = scope === 'shared' ? undefined : activeAgent || undefined
    const includeShared = scope !== 'agent'
    const searchUrl = base.endsWith('/search') ? base : `${base}/search`
    const signal = AbortSignal.timeout(TIMEOUT_MS)

    if (agentId && includeShared) {
      const [agentRes, sharedRes] = await Promise.all([
        request(searchUrl, {
          method: 'POST',
          idempotent: true,
          headers: authHeaders(cfg, true),
          signal,
          body: JSON.stringify({ query, filters: { user_id: cfg.userId, agent_id: agentId }, top_k: limit, limit })
        }),
        request(searchUrl, {
          method: 'POST',
          idempotent: true,
          headers: authHeaders(cfg, true),
          signal,
          body: JSON.stringify({ query, filters: { user_id: cfg.userId }, top_k: Math.max(limit * 2, 16), limit: Math.max(limit * 2, 16) })
        })
      ])
      if (agentRes.ok || sharedRes.ok) {
        const agentRows = agentRes.ok ? extractRows(await agentRes.json()) : []
        const sharedRows = sharedRes.ok ? extractRows(await sharedRes.json()).filter((r) => !agentOf(r)) : []
        return formatRows([...agentRows, ...sharedRows].slice(0, limit))
      }
      if (agentRes.status !== 405 && sharedRes.status !== 405) {
        throw new Error(`Mem0 search failed (HTTP ${agentRes.status})`)
      }
    } else {
      const filters: Record<string, string> = { user_id: cfg.userId }
      if (agentId) filters['agent_id'] = agentId
      const res = await request(searchUrl, {
        method: 'POST',
        idempotent: true,
        headers: authHeaders(cfg, true),
        signal,
        body: JSON.stringify({ query, filters, top_k: agentId ? limit : Math.max(limit * 2, 16), limit })
      })
      if (res.ok) {
        const rows = extractRows(await res.json())
        return formatRows((agentId ? rows : rows.filter((r) => !agentOf(r))).slice(0, limit))
      }
      if (res.status !== 405) throw new Error(`Mem0 search failed (HTTP ${res.status})`)
    }

    const params = new URLSearchParams({
      query,
      user_id: cfg.userId,
      limit: String(limit),
      include_shared: includeShared ? 'true' : 'false'
    })
    if (agentId) params.set('agent_id', agentId)
    const getRes = await request(`${searchUrl}?${params.toString()}`, { method: 'GET', headers: authHeaders(cfg), signal })
    if (!getRes.ok) throw new Error(`Mem0 search failed (HTTP ${getRes.status})`)
    return formatRows(extractRows(await getRes.json()))
  }

  if (name === 'mem0_add') {
    const text = typeof rawArgs['text'] === 'string' ? rawArgs['text'].trim() : ''
    if (!text) throw new Error('text is required')
    const scope = rawArgs['scope'] === 'shared' ? 'shared' : 'agent'
    const kind = typeof rawArgs['kind'] === 'string' && rawArgs['kind'].trim() ? rawArgs['kind'].trim() : 'fact'
    const agentId = scope === 'shared' ? undefined : activeAgent || undefined
    const signal = AbortSignal.timeout(45_000)

    // 1. Official mem0/server: POST /memories
    let res = await request(`${base}/memories`, {
      method: 'POST',
      headers: authHeaders(cfg, true),
      signal,
      body: JSON.stringify({
        messages: [{ role: 'user', content: kind !== 'fact' ? `[${kind}] ${text}` : text }],
        user_id: cfg.userId,
        ...(agentId ? { agent_id: agentId } : {}),
        metadata: { kind, scope: agentId ? 'agent' : 'shared', source: agentId ? `zumibot:${agentId}` : 'zumibot' }
      })
    })
    // 2. Fallback for local Mem0 hubs (/ingest or /learn)
    if (res.status === 404 || res.status === 405) {
      res = await request(`${base}/ingest`, {
        method: 'POST',
        headers: authHeaders(cfg, true),
        signal,
        body: JSON.stringify({
          messages: kind !== 'fact' ? `[${kind}] ${text}` : text,
          user_id: cfg.userId,
          ...(agentId ? { agent_id: agentId } : {}),
          source: agentId ? `zumibot:${agentId}` : 'zumibot',
          metadata: { kind }
        })
      })
    }
    if (res.status === 404 || res.status === 405) {
      res = await request(`${base}/learn`, {
        method: 'POST',
        headers: authHeaders(cfg, true),
        signal,
        body: JSON.stringify({ text, kind, user_id: cfg.userId, ...(agentId ? { agent_id: agentId } : {}) })
      })
    }
    if (!res.ok) throw new Error(`Mem0 save failed (HTTP ${res.status})`)
    return `Saved to Mem0 (${agentId ? `agent:${agentId}` : 'shared'}).`
  }

  if (name === 'mem0_list') {
    const scope = typeof rawArgs['scope'] === 'string' ? rawArgs['scope'] : cfg.defaultIncludeShared ? 'both' : 'agent'
    const agentId = scope === 'shared' ? undefined : activeAgent || undefined
    const includeShared = scope === 'both'
    const signal = AbortSignal.timeout(TIMEOUT_MS)

    // 1. Official mem0/server: GET /memories
    if (agentId && includeShared) {
      const [aRes, sRes] = await Promise.all([
        request(`${base}/memories?${new URLSearchParams({ user_id: cfg.userId, agent_id: agentId }).toString()}`, {
          method: 'GET',
          headers: authHeaders(cfg),
          signal
        }),
        request(`${base}/memories?${new URLSearchParams({ user_id: cfg.userId }).toString()}`, {
          method: 'GET',
          headers: authHeaders(cfg),
          signal
        })
      ])
      if (aRes.ok || sRes.ok) {
        const aRows = aRes.ok ? extractRows(await aRes.json()) : []
        const sRows = sRes.ok ? extractRows(await sRes.json()).filter((r) => !agentOf(r)) : []
        return formatRows([...aRows, ...sRows])
      }
      if (aRes.status !== 404 && sRes.status !== 404) throw new Error(`Mem0 list failed (HTTP ${aRes.status})`)
    } else {
      const p = new URLSearchParams({ user_id: cfg.userId })
      if (agentId) p.set('agent_id', agentId)
      const res = await request(`${base}/memories?${p.toString()}`, { method: 'GET', headers: authHeaders(cfg), signal })
      if (res.ok) {
        const rows = extractRows(await res.json())
        return formatRows(agentId ? rows : rows.filter((r) => !agentOf(r)))
      }
      if (res.status !== 404) throw new Error(`Mem0 list failed (HTTP ${res.status})`)
    }

    // 2. Fallback for local Mem0 hub: GET /facts
    const params = new URLSearchParams({ user_id: cfg.userId, include_shared: includeShared ? 'true' : 'false' })
    if (agentId) params.set('agent_id', agentId)
    const fallback = await request(`${base}/facts?${params.toString()}`, { method: 'GET', headers: authHeaders(cfg), signal })
    if (!fallback.ok) throw new Error(`Mem0 list failed (HTTP ${fallback.status})`)
    return formatRows(extractRows(await fallback.json()))
  }

  if (name === 'mem0_delete') {
    const factId = typeof rawArgs['fact_id'] === 'string' ? rawArgs['fact_id'].trim() : ''
    if (!factId) throw new Error('fact_id is required')
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    let res = await request(`${base}/memories/${encodeURIComponent(factId)}`, {
      method: 'DELETE',
      headers: authHeaders(cfg),
      signal
    })
    if (res.status === 404 || res.status === 405) {
      res = await request(`${base}/facts/${encodeURIComponent(factId)}`, {
        method: 'DELETE',
        headers: authHeaders(cfg),
        signal
      })
    }
    if (!res.ok) throw new Error(`Mem0 delete failed (HTTP ${res.status})`)
    return `Deleted memory ${factId}.`
  }

  throw new Error(`Unknown tool: ${name}`)
}

async function main(): Promise<void> {
  const cfg: BridgeConfig = {
    baseUrl: (process.env['ZUMIBOT_MEMORY_URL'] ?? 'http://127.0.0.1:8888').trim(),
    token: (process.env['ZUMIBOT_MEMORY_TOKEN'] ?? '').trim(),
    cfClientId: (process.env['ZUMIBOT_MEMORY_CF_CLIENT_ID'] ?? '').trim(),
    cfClientSecret: (process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET'] ?? '').trim(),
    userId: resolveUserId(),
    defaultAgent: (process.env['ZUMIBOT_AGENT_NAME'] ?? '').trim(),
    defaultIncludeShared: process.env['ZUMIBOT_MEMORY_INCLUDE_SHARED'] !== '0'
  }
  delete process.env['ZUMIBOT_MEMORY_TOKEN']
  delete process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET']
  delete process.env['ELECTRON_RUN_AS_NODE']

  const server = new Server({ name: SERVER_NAME, version: '1.0.0' }, { capabilities: { tools: {} } })
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    void server.close()
    process.stdin.pause()
  }
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: MEM0_TOOLS }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const args = (request.params.arguments ?? {}) as Record<string, unknown>
      const text = await runTool(cfg, request.params.name, args)
      return { content: [{ type: 'text' as const, text }] }
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Mem0 request failed' }]
      }
    }
  })

  await server.connect(new StdioServerTransport())
}

void main().catch(() => {
  process.stderr.write('Mem0 MCP server unavailable\n')
  process.exitCode = 1
})
