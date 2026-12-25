import { promises as fs } from 'node:fs'
import { digestEmpty, isWelcomeDigest, WELCOME_AWAY_MS, type WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { writeFileAtomic } from '../fsutil'

export const WELCOME_FILE = 'welcome-back.json'
// lastActiveAt moves on every ping; the file needs it only to within a few minutes to tell a return after a restart.
export const WELCOME_SAVE_EVERY_MS = 5 * 60 * 1000

export interface WelcomeBackDeps {
  file: string
  now(): number
  enabled(): Promise<boolean>
  /** What happened between the two times, read from the stores now. */
  collect(since: number, until: number): Promise<WelcomeDigest>
  /** Every tab shows or drops the card at once. */
  changed(digest: WelcomeDigest | null): void
  log(line: string): void
}

interface State {
  lastActiveAt: number | null
  digest: WelcomeDigest | null
}

/**
 * The Welcome back card (docs/architecture/welcome-back.md). A tab in use pings `active`; a ping after `WELCOME_AWAY_MS`
 * with no other builds the card for the gap and keeps it until the user dismisses it, on every device. One per server.
 */
export class WelcomeBack {
  private state: State = { lastActiveAt: null, digest: null }
  private savedAt = 0
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: WelcomeBackDeps) {}

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  /** A missing or damaged file reads as never seen: the first ping makes no card. */
  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await fs.readFile(this.d.file, 'utf8')) as Partial<State>
      this.state = {
        lastActiveAt: typeof raw.lastActiveAt === 'number' ? raw.lastActiveAt : null,
        digest: isWelcomeDigest(raw.digest) ? raw.digest : null
      }
    } catch {
      this.state = { lastActiveAt: null, digest: null }
    }
  }

  async get(): Promise<WelcomeDigest | null> {
    return (await this.d.enabled()) ? this.state.digest : null
  }

  /** The user is using a tab now. Returns once any card it made is kept and told. */
  active(): Promise<void> {
    return this.run(async () => {
      const now = this.d.now()
      const prev = this.state.lastActiveAt
      // Stamped first: the build below takes a while, and a second tab's ping meanwhile is no return.
      this.state.lastActiveAt = now
      let made = false
      if (prev !== null && now - prev >= WELCOME_AWAY_MS && (await this.d.enabled())) {
        // A card still up from an earlier return grows to cover both gaps rather than losing the first.
        const since = this.state.digest ? Math.min(this.state.digest.since, prev) : prev
        try {
          const digest = await this.d.collect(since, now)
          if (!digestEmpty(digest)) {
            this.state.digest = digest
            made = true
          }
        } catch (err) {
          // The gap is not lost: the next ping tries again from the same start.
          this.state.lastActiveAt = prev
          this.d.log(`welcome back: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
      if (made || now - this.savedAt >= WELCOME_SAVE_EVERY_MS) await this.save()
      if (made) this.d.changed(this.state.digest)
    })
  }

  dismiss(): Promise<void> {
    return this.run(async () => {
      if (this.state.digest === null) return
      this.state.digest = null
      await this.save()
      this.d.changed(null)
    })
  }

  private async save(): Promise<void> {
    try {
      await writeFileAtomic(this.d.file, JSON.stringify(this.state), 0o600)
      this.savedAt = this.d.now()
    } catch (err) {
      this.d.log(`welcome back: could not save: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}
