import { priceProtocolTurn } from '@zumibot/shared/pricing'
import type { TokenCounts } from '@zumibot/shared/usageReport'
import type { RunCost } from '../usage/runCost'

const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const count = (n: unknown): number | null => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null)

export function acpUsd(v: unknown): number | null {
  const cost = object(v)
  const n = cost?.amount
  return cost?.currency === 'USD' && typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

export function acpTokens(v: unknown): TokenCounts | null {
  const u = object(v)
  const input = count(u?.inputTokens)
  const output = count(u?.outputTokens)
  if (input === null || output === null) return null
  // ACP reports cache reads and writes separately.
  return { input, output, cacheRead: count(u?.cachedReadTokens) ?? 0, cacheWrite: count(u?.cachedWriteTokens) ?? 0 }
}

export function acpTurnCost(tokens: TokenCounts | null, model: string | null, before: number | null, after: number | null): RunCost | null {
  const exact = before !== null && after !== null && after >= before ? after - before : null
  const estimate = exact === null && tokens !== null && model !== null ? priceProtocolTurn(model, tokens) : null
  const usd = exact ?? estimate
  if (tokens === null && usd === null && before === null && after === null) return null
  // An empty record can advance or invalidate a baseline without inventing a cost or token count.
  const models =
    tokens !== null || usd !== null
      ? { [model ?? 'unknown']: { ...(tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), costUsd: usd } }
      : {}
  return { totalUsd: usd ?? 0, models, acpSessionUsd: after, ...(estimate !== null ? { estimated: true } : {}) }
}
