import { execFile } from 'node:child_process'
import type { AgyUsage, AgyUsageBucket, ClaudeAccount } from '@zumibot/shared/types'

const CACHE_TTL_MS = 60_000
const CMD_TIMEOUT_MS = 8_000

interface RawBucket {
  id?: unknown
  name?: unknown
  window?: unknown
  remaining_fraction?: unknown
  reset_time?: unknown
}
interface RawGroup {
  name?: unknown
  buckets?: unknown
}

function shortGroup(raw: string): string {
  const s = raw.trim()
  if (/^gemini\b/i.test(s)) return 'Gemini'
  if (/claude/i.test(s) && /gpt/i.test(s)) return 'Claude & GPT'
  return s.replace(/\s+models$/i, '')
}

function shortWindow(w: string, fallback: string): { label: string; style: 'in' | 'at' } {
  const low = w.toLowerCase()
  if (low === '5h' || low.includes('five hour') || low.includes('session')) return { label: '5h limit', style: 'in' }
  if (low === 'weekly' || low.includes('week')) return { label: 'Weekly', style: 'at' }
  return { label: fallback || w, style: 'at' }
}

export function parseAgyUsageJson(raw: string, now: number): AgyUsage | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const root = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
  const cmd = root?.command && typeof root.command === 'object' ? (root.command as Record<string, unknown>) : null
  const data = cmd?.data && typeof cmd.data === 'object' ? (cmd.data as Record<string, unknown>) : null
  const groups = Array.isArray(data?.groups) ? (data.groups as RawGroup[]) : []
  if (!groups.length) return null

  const buckets: AgyUsageBucket[] = []
  for (const g of groups) {
    if (!g || typeof g !== 'object') continue
    const groupName = typeof g.name === 'string' && g.name.trim() ? shortGroup(g.name) : ''
    const list = Array.isArray(g.buckets) ? (g.buckets as RawBucket[]) : []
    // Order 5h session limit before weekly limit (matching Claude/Codex popover layout)
    const sorted = [...list].sort((a, b) => {
      const aw = String(a?.window ?? '').toLowerCase() === '5h' ? 0 : 1
      const bw = String(b?.window ?? '').toLowerCase() === '5h' ? 0 : 1
      return aw - bw
    })
    for (const b of sorted) {
      if (!b || typeof b !== 'object') continue
      const rem = b.remaining_fraction
      if (typeof rem !== 'number' || !Number.isFinite(rem)) continue
      const clampedRem = Math.max(0, Math.min(1, rem))
      const percent = Math.round((1 - clampedRem) * 100)
      const resetMs = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN
      const resetsAt = Number.isFinite(resetMs) && resetMs > 0 ? resetMs : null
      const winStr = typeof b.window === 'string' ? b.window : ''
      const nameStr = typeof b.name === 'string' ? b.name : ''
      const w = shortWindow(winStr || nameStr, nameStr)
      const id = typeof b.id === 'string' && b.id ? b.id : `${groupName}-${winStr || buckets.length}`
      const label = groupName ? `${groupName} · ${w.label}` : w.label
      buckets.push({ id, label, style: w.style, window: { percent, resetsAt } })
    }
  }
  return buckets.length > 0 ? { buckets, updatedAt: now } : null
}

/** Fetches and caches Antigravity CLI quota limits (`agy usage --json`) for the AccountMenu popover. */
export class AgyUsageTracker {
  private seen: AgyUsage | null = null
  private lastFetch = 0
  private inflight: Promise<AgyUsage | null> | null = null

  constructor(
    private readonly locate: () => Promise<string | null>,
    private readonly now: () => number = () => Date.now()
  ) {}

  latest(): AgyUsage | null {
    return this.seen
  }

  async get(): Promise<AgyUsage | null> {
    const t = this.now()
    if (this.seen && t - this.lastFetch < CACHE_TTL_MS) return this.seen
    if (this.inflight) return this.inflight
    this.inflight = this.fetchNow()
      .then((res) => {
        if (res) this.seen = res
        this.lastFetch = this.now()
        return this.seen
      })
      .catch(() => this.seen)
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }

  private async fetchNow(): Promise<AgyUsage | null> {
    const bin = await this.locate().catch(() => null)
    if (!bin) return null
    return new Promise((resolve) => {
      execFile(bin, ['usage', '--json'], { timeout: CMD_TIMEOUT_MS, maxBuffer: 512 * 1024 }, (err, stdout) => {
        if (err || !stdout) return resolve(null)
        resolve(parseAgyUsageJson(stdout, this.now()))
      })
    })
  }
}

export function withAgyUsage(account: ClaudeAccount, agy: AgyUsage | null): ClaudeAccount {
  return agy && agy.buckets.length > 0 ? { ...account, agy } : account
}
