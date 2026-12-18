import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMem0Turn, MEM0_SERVER } from '../src/core/memory/mem0Turn'
import { mem0AuthHeaders, querySemanticMemory, SemanticRecallService, type SemanticMemoryConfig } from '../src/core/memory/semanticRecall'

const baseCfg: SemanticMemoryConfig = {
  enabled: true,
  chatRecall: true,
  mcp: true,
  includeShared: true,
  provider: 'mem0',
  url: 'http://127.0.0.1:8888',
  userId: 'alice',
  token: 'm0sk_testkey123'
}

describe('mem0AuthHeaders', () => {
  it('uses X-API-Key for API keys and Authorization Bearer only for JWTs', () => {
    expect(mem0AuthHeaders('m0sk_abc', true)).toMatchObject({ 'X-API-Key': 'm0sk_abc', 'Content-Type': 'application/json' })
    expect(mem0AuthHeaders('m0sk_abc', true)['Authorization']).toBeUndefined()
    expect(mem0AuthHeaders('eyJhbGciOiJIUzI1NiJ9.x.y', false)).toMatchObject({ Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.x.y' })
    expect(mem0AuthHeaders('eyJhbGciOiJIUzI1NiJ9.x.y', false)['X-API-Key']).toBeUndefined()
  })
})

describe('querySemanticMemory', () => {
  it('queries official mem0/server POST /search with filters for agent + shared and merges agent first', async () => {
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      const headers = (init?.headers ?? {}) as Record<string, string>
      calls.push({ url: String(input), headers, body })
      const filters = body['filters'] as Record<string, string>
      if (filters['agent_id']) {
        return new Response(
          JSON.stringify({ results: [{ id: '1', memory: 'Staging server is 10.0.0.5', agent_id: 'devops' }] }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          results: [
            { id: '1', memory: 'Staging server is 10.0.0.5', agent_id: 'devops' },
            { id: '3', memory: 'Other agent secret', agent_id: 'finance' },
            { id: '2', memory: 'User runs Fedora KDE Plasma', agent_id: null }
          ]
        }),
        { status: 200 }
      )
    }) as typeof fetch

    const hits = await querySemanticMemory(baseCfg, 'staging server', { agentId: 'devops', fetchFn: fakeFetch })
    expect(calls).toHaveLength(2)
    expect(calls[0]!.url).toBe('http://127.0.0.1:8888/search')
    expect(calls[0]!.headers['X-API-Key']).toBe('m0sk_testkey123')
    expect(calls[0]!.body['filters']).toEqual({ user_id: 'alice', agent_id: 'devops' })
    expect(calls[1]!.body['filters']).toEqual({ user_id: 'alice' })
    // Excludes other agent's private memories (`finance`) and deduplicates
    expect(hits).toEqual([
      { text: 'Staging server is 10.0.0.5', scope: 'agent', agentId: 'devops' },
      { text: 'User runs Fedora KDE Plasma', scope: 'shared' }
    ])
  })

  it('falls back to GET /search when server returns 405 Method Not Allowed', async () => {
    const methods: string[] = []
    let getUrl = ''
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET')
      if (init?.method === 'POST') return new Response('Method Not Allowed', { status: 405 })
      getUrl = String(input)
      return new Response(JSON.stringify({ results: [{ memory: 'Prefers concise replies' }] }), { status: 200 })
    }) as typeof fetch

    const hits = await querySemanticMemory({ ...baseCfg, includeShared: false }, 'style', { agentId: 'coding', fetchFn: fakeFetch })
    expect(methods).toEqual(['POST', 'GET'])
    expect(getUrl).toContain('agent_id=coding')
    expect(getUrl).toContain('include_shared=false')
    expect(hits).toEqual([{ text: 'Prefers concise replies', scope: 'shared' }])
  })
})

describe('SemanticRecallService', () => {
  it('returns null when disabled (default off) and deduplicates facts per chat session when enabled', async () => {
    let cfg: SemanticMemoryConfig = { ...baseCfg, enabled: false, chatRecall: false }
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { filters?: { agent_id?: string } }
      if (body.filters?.agent_id) {
        return new Response(
          JSON.stringify({ results: [{ memory: 'Deploy with systemd user units', agent_id: 'devops' }] }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ results: [{ memory: 'Uses Fedora 44', agent_id: null }] }), { status: 200 })
    }) as typeof fetch

    const svc = new SemanticRecallService(() => cfg, fakeFetch)
    expect(await svc.recallNote('c1', 'devops', 'deploy app')).toBeNull()

    cfg = { ...baseCfg, enabled: true, chatRecall: true }
    const first = await svc.recallNote('c1', 'devops', 'deploy app')
    expect(first).toContain('Uses Fedora 44')
    expect(first).toContain('[devops] Deploy with systemd user units')

    expect(await svc.recallNote('c1', 'devops', 'deploy again')).toBeNull()
    expect(await svc.recallNote('c2', 'devops', 'deploy app')).not.toBeNull()
    expect(await svc.recallNote('c3', 'devops', '/help')).toBeNull()
  })
})

describe('createMem0Turn', () => {
  const runtime = { node: '/usr/bin/node', mem0BridgeEntry: '/app/dist/mem0Bridge.mjs', electronNode: false }
  // The bridge also reads these from the server's env: blank them so a machine that sets them does not change the result.
  beforeEach(() => {
    for (const name of ['ZUMIBOT_MEMORY_USER_ID', 'ZUMIBOT_MEMORY_CF_CLIENT_ID', 'ZUMIBOT_MEMORY_CF_CLIENT_SECRET']) vi.stubEnv(name, '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns null when memoryMcp is disabled or provider is not mem0', () => {
    expect(createMem0Turn(runtime, { ...baseCfg, mcp: false }, 'devops')).toBeNull()
    expect(createMem0Turn(runtime, { ...baseCfg, provider: 'cortexdb' }, 'devops')).toBeNull()
    expect(createMem0Turn(runtime, { ...baseCfg, url: '' }, 'devops')).toBeNull()
  })

  it('builds a per-agent McpServerSpec with agent env and token kept out of argv', () => {
    const turn = createMem0Turn(runtime, { ...baseCfg, token: 'secret-tok' }, 'devops')
    expect(turn).not.toBeNull()
    expect(turn!.mcp.name).toBe(MEM0_SERVER)
    expect(turn!.env).toEqual({
      ZUMIBOT_MEMORY_URL: 'http://127.0.0.1:8888',
      ZUMIBOT_AGENT_NAME: 'devops',
      ZUMIBOT_MEMORY_INCLUDE_SHARED: '1',
      ZUMIBOT_MEMORY_TOKEN: 'secret-tok',
      ZUMIBOT_MEMORY_USER_ID: 'alice',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
    })
    expect(turn!.mcp.passEnv).not.toContain('CLAUDE_CODE_DISABLE_AUTO_MEMORY')
    expect(turn!.args.join(' ')).not.toContain('secret-tok')
    expect(turn!.prompt).toContain('agent: devops')
    expect(turn!.prompt).toContain('only long-term memory')
  })

  it('passes Cloudflare Access credentials from the server env to the bridge env only', () => {
    vi.stubEnv('ZUMIBOT_MEMORY_CF_CLIENT_ID', 'id.access')
    vi.stubEnv('ZUMIBOT_MEMORY_CF_CLIENT_SECRET', 'cf-secret')
    const turn = createMem0Turn(runtime, baseCfg, 'devops')!
    expect(turn.env['ZUMIBOT_MEMORY_CF_CLIENT_ID']).toBe('id.access')
    expect(turn.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET']).toBe('cf-secret')
    expect(turn.args.join(' ')).not.toContain('cf-secret')
  })
})
