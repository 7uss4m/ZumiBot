/**
 * The server's cleanups. Each started resource pushes its own; unwind runs them in reverse, on close() and when startup fails
 * halfway. A step's failure never stops the ones after it.
 */
export interface Undo {
  push(label: string, fn: () => Promise<void>): void
  unwind(): Promise<void>
}

// onStep is a test hook: it is told each label just before that cleanup runs, so a test can check the order.
export function createUndo(onStep?: (label: string) => void): Undo {
  const steps: { label: string; fn: () => Promise<void> }[] = []
  return {
    push: (label, fn) => {
      steps.push({ label, fn })
    },
    unwind: async () => {
      // Taken off as they run: a second unwind runs nothing twice.
      for (let s = steps.pop(); s; s = steps.pop()) {
        onStep?.(s.label)
        await s.fn().catch(() => {})
      }
    }
  }
}
