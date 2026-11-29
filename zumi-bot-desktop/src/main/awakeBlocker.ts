// Holds the machine awake while the local server says Night Shift needs it (control `awake` line).

export interface AwakeDeps {
  /** Starts the OS block and returns its id. */
  start(): number
  stop(id: number): void
  isStarted(id: number): boolean
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(timer: unknown): void
  pollMs: number
}

export function createAwakeKeeper(d: AwakeDeps) {
  let timer: unknown = null
  let blocker: number | null = null
  let gen = 0

  const hold = (on: boolean): void => {
    if (on && blocker === null) blocker = d.start()
    else if (!on && blocker !== null) {
      if (d.isStarted(blocker)) d.stop(blocker)
      blocker = null
    }
  }
  const halt = (): void => {
    gen++ // answers still in flight belong to a poll that no longer counts
    if (timer !== null) d.clearInterval(timer)
    timer = null
    hold(false)
  }

  return {
    /** Polls `query` now and every `pollMs`: 1 holds, 0 or a rejection (an older server) releases. Replaces any earlier watch. */
    watch(query: () => Promise<number>): void {
      halt()
      const mine = gen
      const poll = (): void =>
        void query().then(
          (n) => mine === gen && hold(n === 1),
          () => mine === gen && hold(false)
        )
      timer = d.setInterval(poll, d.pollMs)
      poll()
    },
    /** Server switch, exit, quit: ends the watch and releases the block. */
    stop: halt,
    held: (): boolean => blocker !== null
  }
}
