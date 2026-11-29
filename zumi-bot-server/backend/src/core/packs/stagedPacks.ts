import { randomBytes } from 'node:crypto'
import { PACK_LIMITS, type Pack } from '@zumibot/shared/agentPack'

/**
 * Packs read from an upload and waiting for Install, in memory only: nothing of them is on disk. At most `max` are kept (the
 * oldest goes first) and each is forgotten after `ttlMs`. A restart drops them all.
 */
export class StagedPacks {
  private readonly packs = new Map<string, { pack: Pack; at: number }>()
  private readonly max: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(o: { max?: number; ttlMs?: number; now?: () => number } = {}) {
    this.max = o.max ?? PACK_LIMITS.staged
    this.ttlMs = o.ttlMs ?? PACK_LIMITS.stagedMs
    this.now = o.now ?? Date.now
  }

  /** Keeps the pack under a new random token. */
  add(pack: Pack): string {
    this.sweep()
    const token = randomBytes(32).toString('base64url')
    this.packs.set(token, { pack, at: this.now() })
    // A Map iterates in insertion order, so the first key is the oldest.
    while (this.packs.size > this.max) this.packs.delete(this.packs.keys().next().value as string)
    return token
  }

  get(token: string): Pack | null {
    this.sweep()
    return this.packs.get(token)?.pack ?? null
  }

  discard(token: string): void {
    this.packs.delete(token)
  }

  private sweep(): void {
    const t = this.now()
    for (const [token, e] of this.packs) if (t - e.at >= this.ttlMs) this.packs.delete(token)
  }
}
