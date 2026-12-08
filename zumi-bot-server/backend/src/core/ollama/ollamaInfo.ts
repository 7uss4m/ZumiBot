import type { OllamaInfo } from '@zumibot/shared/engine'

const PROBE_TIMEOUT_MS = 3_000
export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434'

export function normalizeOllamaUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '')
  return trimmed || DEFAULT_OLLAMA_URL
}

export interface OllamaInfoDeps {
  url(): string
  fetch?: typeof fetch
  timeoutMs?: number
}

/** Query Ollama `/api/tags` for installed models. Never caches errors/empty so pulling a model is visible immediately. */
export async function listOllamaModels(
  url: string,
  o: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<{ found: boolean; models: string[] }> {
  const f = o.fetch ?? globalThis.fetch
  const base = normalizeOllamaUrl(url)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? PROBE_TIMEOUT_MS)
  try {
    const res = await f(`${base}/api/tags`, { signal: ac.signal })
    if (!res.ok) return { found: false, models: [] }
    const data = (await res.json()) as { models?: Array<{ name?: string }> }
    const names = (data.models ?? [])
      .map((m) => (typeof m?.name === 'string' ? m.name.trim() : ''))
      .filter(Boolean)
    return { found: true, models: Array.from(new Set(names)) }
  } catch {
    return { found: false, models: [] }
  } finally {
    clearTimeout(timer)
  }
}

/** What the local Ollama server reports on this machine: whether it is reachable and the models pulled. */
export function createOllamaInfo(d: OllamaInfoDeps): () => Promise<OllamaInfo> {
  return () => listOllamaModels(d.url(), { fetch: d.fetch, timeoutMs: d.timeoutMs })
}
