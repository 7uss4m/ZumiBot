import { describe, expect, it } from 'vitest'
import { createMem0Turn, MEM0_SERVER } from '../src/core/memory/mem0Turn'
import { querySemanticMemory, SemanticRecallService, type SemanticMemoryConfig } from '../src/core/memory/semanticRecall'

const baseCfg: SemanticMemoryConfig = {
  enabled: true,
  chatRecall: true,
  mcp: true,
  includeShared: true,
  provider: 'mem0',
  url: 'http://127.0.0.1:8787'
}

describe('querySemanticMemory', () => {
  it('sends agent_id and include_shared via POST /search and extracts agent + shared hits', async () => {
    let seenUrl = ''
    let seenBody: Record<string, unknown> = {}
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(input)
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(
        JSON.stringify({
          results: [
            { id: '1', memory: 'Staging server is 10.0.0.5', agent_id: 'devops', scope: 'agent' },
            { id: '2', memory: 'User runs Fedora KDE Plasma', agent_id: null, scope: 'shared' }
          ]
        }),
        { status: 200 }
      )
    }) as typeof fetch

    const hits = await querySemanticMemory(baseCfg, 'staging server', { agentId: 'devops', fetchFn: fakeFetch })
    expect(seenUrl).toBe('http://127.0.0.1:8787/search')
    expect(seenBody).toEqual({ query: 'staging server', limit: 5, agent_id: 'devops', include_shared: true })
    expect(hits).toEqual([
      { text: 'Staging server is 10.0.0.5', scope: 'agent' },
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

    const hits = await querySemanticMemory(baseCfg, 'style', { agentId: 'coding', fetchFn: fakeFetch })
    expect(methods).toEqual(['POST', 'GET'])
    expect(getUrl).toContain('agent_id=coding')
    expect(getUrl).toContain('include_shared=true')
    expect(hits).toEqual([{ text: 'Prefers concise replies', scope: 'shared' }])
  })
})

describe('SemanticRecallService', () => {
  it('returns null when disabled (default off) and deduplicates facts per chat session when enabled', async () => {
    let cfg: SemanticMemoryConfig = { ...baseCfg, enabled: false, chatRecall: false }
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          results: [
            { memory: 'Uses Fedora 44', scope: 'shared' },
            { memory: 'Deploy with systemd user units', agent_id: 'devops', scope: 'agent' }
          ]
        }),
        { status: 200 }
      )) as typeof fetch

    const svc = new SemanticRecallService(() => cfg, fakeFetch)
    expect(await svc.recallNote('c1', 'devops', 'deploy app')).toBeNull()

    cfg = { ...baseCfg, enabled: true, chatRecall: true }
    const first = await svc.recallNote('c1', 'devops', 'deploy app')
    expect(first).toContain('Uses Fedora 44')
    expect(first).toContain('[devops] Deploy with systemd user units')

    // Same facts are deduplicated on follow-up turns in the same chat
    expect(await svc.recallNote('c1', 'devops', 'deploy again')).toBeNull()
    // Different chat gets them fresh
    expect(await svc.recallNote('c2', 'devops', 'deploy app')).not.toBeNull()
    // Slash commands skip recall
    expect(await svc.recallNote('c3', 'devops', '/help')).toBeNull()
  })
})

describe('createMem0Turn', () => {
  const runtime = { node: '/usr/bin/node', mem0BridgeEntry: '/app/dist/mem0Bridge.mjs', electronNode: false }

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
      ZUMIBOT_MEMORY_URL: 'http://127.0.0.1:8787',
      ZUMIBOT_AGENT_NAME: 'devops',
      ZUMIBOT_MEMORY_INCLUDE_SHARED: '1',
      ZUMIBOT_MEMORY_TOKEN: 'secret-tok'
    })
    expect(turn!.args.join(' ')).not.toContain('secret-tok')
    expect(turn!.prompt).toContain('agent: devops')
  })
})
