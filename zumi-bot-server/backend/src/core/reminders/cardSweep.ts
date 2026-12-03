export interface CardSweepDeps {
  /** The board's open cards (not done, not removed). */
  openCardIds(): Promise<ReadonlySet<string>>
  /** ReminderService.closeCardsNotIn: it calls the reader inside its queue, so the set is never stale. */
  close(readOpen: () => Promise<ReadonlySet<string>>): Promise<number>
  log(line: string): void
}

export type CardSweep = (() => void) & {
  /** Runs a sweep now (joining the one running); resolves once it and any sweep asked for meanwhile are done. */
  run(): Promise<void>
}

/**
 * Closes the reminders of cards that are no longer open (docs/architecture/reminders.md). Calling it schedules a sweep; one asked
 * for while another runs is coalesced into a single more run afterwards, so a burst of board changes never overlaps sweeps
 * and the last one always reads the newest board. A failure is logged without text and never thrown.
 */
export function createCardSweep(d: CardSweepDeps): CardSweep {
  let running: Promise<void> | null = null
  let again = false
  const loop = async (): Promise<void> => {
    // After one tick: `running` is assigned before the first read, even when it throws at once.
    await Promise.resolve()
    try {
      do {
        again = false
        try {
          await d.close(d.openCardIds)
        } catch {
          // Never the error: it may carry a card's text or a path.
          try {
            d.log('reminders: card sweep failed')
          } catch {
            /* logging must never fail a sweep */
          }
        }
      } while (again)
    } finally {
      // No await between the last check of `again` and here, so a call can never be lost.
      running = null
    }
  }
  const run = (): Promise<void> => {
    if (running) {
      again = true
      return running
    }
    return (running = loop())
  }
  return Object.assign(() => void run(), { run })
}
