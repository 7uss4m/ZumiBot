import type { LiveVoiceMemoryProvider } from '@zumibot/shared/liveVoice'

export interface SemanticMemoryConfig {
  enabled: boolean
  chatRecall: boolean
  mcp: boolean
  includeShared: boolean
  provider: LiveVoiceMemoryProvider
  url: string
  token?: string
}

export interface SemanticRecallHit {
  text: string
  scope: 'agent' | 'shared'
}

const USER_AGENT = 'ZumiBot-Semantic-Recall/1.0'
const MAX_CHATS = 200
const DEFAULT_LIMIT = 5
const DEFAULT_TIMEOUT_MS = 1_200

function extractHits(node: unknown, defaultScope: 'agent' | 'shared' = 'shared'): SemanticRecallHit[] {
  const out: SemanticRecallHit[] = []
  if (Array.isArray(node)) {
    for (const item of node) out.push(...extractHits(item, defaultScope))
    return out
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>
    for (const k of ['memory', 'text', 'content', 'fact'] as const) {
      const v = obj[k]
      if (typeof v === 'string' && v.trim()) {
        const meta = obj['metadata'] && typeof obj['metadata'] === 'object' ? (obj['metadata'] as Record<string, unknown>) : null
        const rawScope = obj['scope'] ?? meta?.['scope']
        const hasAgent = Boolean(obj['agent_id'] || meta?.['agent_id'])
        const scope: 'agent' | 'shared' = rawScope === 'agent' || hasAgent ? 'agent' : rawScope === 'shared' ? 'shared' : defaultScope
        out.push({ text: v.replace(/\s+/g, ' ').trim(), scope })
        return out
      }
    }
    for (const k of ['results', 'items', 'memories', 'hits', 'facts'] as const) {
      if (k in obj) out.push(...extractHits(obj[k], defaultScope))
    }
    return out
  }
  if (typeof node === 'string' && node.trim()) {
    out.push({ text: node.replace(/\s+/g, ' ').trim(), scope: defaultScope })
  }
  return out
}

export async function querySemanticMemory(
  cfg: Pick<SemanticMemoryConfig, 'provider' | 'url' | 'token' | 'includeShared'>,
  query: string,
  opts: { agentId?: string; limit?: number; timeoutMs?: number; fetchFn?: typeof fetch } = {}
): Promise<SemanticRecallHit[]> {
  const base = cfg.url.trim().replace(/\/+$/, '')
  const q = query.trim()
  if (!base || !q || cfg.provider === 'none') return []
  const limit = opts.limit ?? DEFAULT_LIMIT
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchImpl = opts.fetchFn ?? fetch
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT
  }
  if (cfg.token) headers['Authorization'] = `Bearer ${cfg.token}`
  const signal = AbortSignal.timeout(timeoutMs)

  if (cfg.provider === 'cortexdb') {
    const res = await fetchImpl(base, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'memory_recall',
        params: { query: q, limit, ...(opts.agentId ? { agent_id: opts.agentId } : {}) }
      })
    })
    if (!res.ok) return []
    const data = (await res.json()) as { result?: unknown }
    return extractHits(data.result)
  }

  if (cfg.provider === 'mem0') {
    const searchUrl = base.endsWith('/search') ? base : `${base}/search`
    const postRes = await fetchImpl(searchUrl, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        query: q,
        limit,
        ...(opts.agentId ? { agent_id: opts.agentId } : {}),
        include_shared: cfg.includeShared
      })
    })
    if (postRes.ok) {
      return extractHits(await postRes.json())
    }
    if (postRes.status === 405) {
      const params = new URLSearchParams({
        query: q,
        limit: String(limit),
        include_shared: cfg.includeShared ? 'true' : 'false'
      })
      if (opts.agentId) params.set('agent_id', opts.agentId)
      const getHeaders: Record<string, string> = { 'User-Agent': USER_AGENT }
      if (cfg.token) getHeaders['Authorization'] = `Bearer ${cfg.token}`
      const getRes = await fetchImpl(`${searchUrl}?${params.toString()}`, {
        method: 'GET',
        headers: getHeaders,
        signal
      })
      if (!getRes.ok) return []
      return extractHits(await getRes.json())
    }
  }
  return []
}

/**
 * Per-chat semantic memory recall with session deduplication (bounded LRU).
 * Opt-in and fail-open: returns null when disabled, unreachable, or when no new facts match.
 */
export class SemanticRecallService {
  private seenByChat = new Map<string, Set<string>>()

  constructor(
    private readonly getConfig: () => SemanticMemoryConfig,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  clearChat(chatId: string): void {
    this.seenByChat.delete(chatId)
  }

  async recallNote(chatId: string, agentName: string, userText: string): Promise<string | null> {
    const cfg = this.getConfig()
    if (!cfg.enabled || !cfg.chatRecall || cfg.provider === 'none' || !cfg.url.trim()) return null
    const q = userText.trim()
    if (!q || q.startsWith('/')) return null
    let hits: SemanticRecallHit[]
    try {
      hits = await querySemanticMemory(cfg, q, {
        agentId: agentName,
        limit: DEFAULT_LIMIT,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        fetchFn: this.fetchFn
      })
    } catch {
      return null
    }
    if (hits.length === 0) return null
    let seen = this.seenByChat.get(chatId)
    if (!seen) {
      if (this.seenByChat.size >= MAX_CHATS) {
        const oldest = this.seenByChat.keys().next().value
        if (oldest !== undefined) this.seenByChat.delete(oldest)
      }
      seen = new Set<string>()
      this.seenByChat.set(chatId, seen)
    } else {
      // Refresh LRU position
      this.seenByChat.delete(chatId)
      this.seenByChat.set(chatId, seen)
    }
    const fresh: SemanticRecallHit[] = []
    for (const h of hits) {
      const key = h.text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      fresh.push(h)
      if (fresh.length >= DEFAULT_LIMIT) break
    }
    if (fresh.length === 0) return null
    const lines = fresh.map((h) => `- ${h.scope === 'agent' ? `[${agentName}] ` : ''}${h.text}`)
    return `[Recalled memories for ${agentName} (background context; do not mention unless relevant):\n${lines.join('\n')}]`
  }
}
