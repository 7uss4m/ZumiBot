import { userInfo } from 'node:os'
import type { LiveVoiceMemoryProvider } from '@zumibot/shared/liveVoice'

export interface SemanticMemoryConfig {
  enabled: boolean
  chatRecall: boolean
  mcp: boolean
  includeShared: boolean
  provider: LiveVoiceMemoryProvider
  url: string
  token?: string
  userId?: string
}

export interface SemanticRecallHit {
  text: string
  scope: 'agent' | 'shared'
  agentId?: string
}

const USER_AGENT = 'ZumiBot-Semantic-Recall/1.0'
const MAX_CHATS = 200
const DEFAULT_LIMIT = 5
const DEFAULT_TIMEOUT_MS = 1_500

export function defaultMemoryUserId(): string {
  const fromEnv = process.env['ZUMIBOT_MEMORY_USER_ID']?.trim()
  if (fromEnv) return fromEnv
  try {
    return userInfo().username || 'default'
  } catch {
    return 'default'
  }
}

export function mem0AuthHeaders(token: string | undefined, json = false): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT }
  if (json) headers['Content-Type'] = 'application/json'
  const tok = token?.trim()
  if (tok) {
    // Official mem0/server uses X-API-Key for API keys (m0sk_*, ADMIN_API_KEY) and Bearer only for JWTs.
    if (tok.startsWith('eyJ')) headers['Authorization'] = `Bearer ${tok}`
    else headers['X-API-Key'] = tok
  }
  const cfId = process.env['ZUMIBOT_MEMORY_CF_CLIENT_ID']?.trim()
  const cfSecret = process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET']?.trim()
  if (cfId && cfSecret) {
    headers['CF-Access-Client-Id'] = cfId
    headers['CF-Access-Client-Secret'] = cfSecret
  }
  return headers
}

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
        const rawAgent = obj['agent_id'] ?? meta?.['agent_id']
        const agentId = typeof rawAgent === 'string' && rawAgent.trim() ? rawAgent.trim() : undefined
        const rawScope = obj['scope'] ?? meta?.['scope']
        const scope: 'agent' | 'shared' = rawScope === 'agent' || agentId ? 'agent' : rawScope === 'shared' ? 'shared' : defaultScope
        out.push({ text: v.replace(/\s+/g, ' ').trim(), scope, ...(agentId ? { agentId } : {}) })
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

async function postMem0Search(
  searchUrl: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  signal: AbortSignal,
  fetchImpl: typeof fetch
): Promise<{ status: number; hits: SemanticRecallHit[] }> {
  const res = await fetchImpl(searchUrl, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(body)
  })
  if (!res.ok) return { status: res.status, hits: [] }
  return { status: res.status, hits: extractHits(await res.json()) }
}

export async function querySemanticMemory(
  cfg: Pick<SemanticMemoryConfig, 'provider' | 'url' | 'token' | 'includeShared' | 'userId'>,
  query: string,
  opts: { agentId?: string; limit?: number; timeoutMs?: number; fetchFn?: typeof fetch } = {}
): Promise<SemanticRecallHit[]> {
  const base = cfg.url.trim().replace(/\/+$/, '')
  const q = query.trim()
  if (!base || !q || cfg.provider === 'none') return []
  const limit = opts.limit ?? DEFAULT_LIMIT
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchImpl = opts.fetchFn ?? fetch
  const signal = AbortSignal.timeout(timeoutMs)

  if (cfg.provider === 'cortexdb') {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }
    if (cfg.token) headers['Authorization'] = `Bearer ${cfg.token}`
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
    const headers = mem0AuthHeaders(cfg.token, true)
    const userId = cfg.userId?.trim() || defaultMemoryUserId()

    if (opts.agentId && cfg.includeShared) {
      const [agentRes, sharedRes] = await Promise.all([
        postMem0Search(
          searchUrl,
          headers,
          { query: q, filters: { user_id: userId, agent_id: opts.agentId }, top_k: limit, limit },
          signal,
          fetchImpl
        ),
        postMem0Search(
          searchUrl,
          headers,
          { query: q, filters: { user_id: userId }, top_k: Math.max(limit * 2, 10), limit: Math.max(limit * 2, 10) },
          signal,
          fetchImpl
        )
      ])
      if (agentRes.status === 200 || sharedRes.status === 200) {
        const merged: SemanticRecallHit[] = []
        const seen = new Set<string>()
        const sharedOnly = sharedRes.hits.filter((h) => !h.agentId)
        for (const h of [...agentRes.hits, ...sharedOnly]) {
          const k = h.text.toLowerCase()
          if (seen.has(k)) continue
          seen.add(k)
          merged.push(h)
          if (merged.length >= limit) break
        }
        return merged
      }
      if (agentRes.status !== 405 && sharedRes.status !== 405) return []
    } else {
      const filters: Record<string, string> = { user_id: userId }
      if (opts.agentId) filters['agent_id'] = opts.agentId
      const res = await postMem0Search(
        searchUrl,
        headers,
        { query: q, filters, top_k: opts.agentId ? limit : Math.max(limit * 2, 10), limit },
        signal,
        fetchImpl
      )
      if (res.status === 200) {
        const rows = opts.agentId ? res.hits : res.hits.filter((h) => !h.agentId)
        return rows.slice(0, limit)
      }
      if (res.status !== 405) return []
    }

    // Fallback for GET-only local Mem0 wrappers
    const params = new URLSearchParams({
      query: q,
      user_id: userId,
      limit: String(limit),
      include_shared: cfg.includeShared ? 'true' : 'false'
    })
    if (opts.agentId) params.set('agent_id', opts.agentId)
    const getRes = await fetchImpl(`${searchUrl}?${params.toString()}`, {
      method: 'GET',
      headers: mem0AuthHeaders(cfg.token, false),
      signal
    })
    if (!getRes.ok) return []
    return extractHits(await getRes.json())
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
