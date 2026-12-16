// "My computer" has one mouse and keyboard, so one agent turn at a time may use them. The first input action takes
// the screen; it stays taken until that turn releases it, ends or is stopped, and every other turn's input action waits
// in line (first come, first served) meanwhile. Looking (screenshots, window lists) never waits.

export class ScreenBusy extends Error {
  constructor() {
    super('screen_busy')
  }
}

type Waiter = { key: string; go: () => void }

export class ScreenLock {
  private holder: string | null = null
  private readonly waiting: Waiter[] = []

  constructor(private readonly timers: Pick<typeof globalThis, 'setTimeout' | 'clearTimeout'> = globalThis) {}

  /** The key holding the screen, if any. */
  get current(): string | null {
    return this.holder
  }

  /** Resolves once `key` holds the screen; rejects with ScreenBusy after `waitMs`, or with the signal's abort. */
  take(key: string, signal: AbortSignal, waitMs: number): Promise<void> {
    if (signal.aborted) return Promise.reject(new Error('cancelled'))
    if (this.holder === null || this.holder === key) {
      this.holder = key
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      const leave = () => {
        const at = this.waiting.indexOf(waiter)
        if (at >= 0) this.waiting.splice(at, 1)
        this.timers.clearTimeout(timer)
        signal.removeEventListener('abort', aborted)
      }
      const waiter: Waiter = {
        key,
        go: () => {
          leave()
          resolve()
        }
      }
      const aborted = () => {
        leave()
        reject(new Error('cancelled'))
      }
      const timer = this.timers.setTimeout(() => {
        leave()
        reject(new ScreenBusy())
      }, waitMs)
      signal.addEventListener('abort', aborted, { once: true })
      this.waiting.push(waiter)
    })
  }

  /** Frees the screen when its holder matches, and hands it to the next waiter. */
  free(match: (key: string) => boolean): void {
    if (this.holder === null || !match(this.holder)) return
    this.holder = null
    const next = this.waiting[0]
    if (!next) return
    this.holder = next.key
    next.go()
  }
}
