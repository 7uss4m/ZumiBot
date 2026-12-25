import type { TwinEntry, TwinMark, TwinOutcome } from '@zumibot/shared/twin'

/** 0.83 → "83%". */
export const twinPercent = (n: number): string => `${Math.round(n * 100)}%`

const OUTCOMES: Record<TwinOutcome, string> = {
  answered: 'Answered for you',
  passed: 'Passed to you',
  guarded: 'Kept for you',
  failed: 'Passed to you'
}

export const outcomeLabel = (o: TwinOutcome): string => OUTCOMES[o]

/** One line per question: the question, then what the twin answered (or nothing when it passed the card on). */
export function entryLines(e: TwinEntry): { question: string; answer: string | null }[] {
  return e.questions.map((q, n) => ({ question: q.text, answer: e.answers?.[n]?.join(', ') ?? null }))
}

/** The line a question card shows under its heading for the twin, or null for none. */
export function twinCardLine(mark: TwinMark | undefined, status?: string): string | null {
  if (!mark) return null
  // A card saved mid-thought and closed by a restart: nothing is thinking any more.
  if (mark.state === 'thinking') return status === undefined || status === 'pending' ? 'Your twin is thinking…' : null
  if (mark.state === 'answered') return `Answered by your twin (${twinPercent(mark.confidence)} sure). ${mark.why}`.trim()
  return `Your twin passed this to you. ${mark.why}`.trim()
}

/** The Twin page's summary line. */
export function twinSummary(s: { examples: number; answered: number; passed: number; right: number; wrong: number }): string {
  const reviewed = s.right + s.wrong
  const parts = [`Learned from ${s.examples} answer${s.examples === 1 ? '' : 's'}`, `answered ${s.answered}`, `passed ${s.passed} to you`]
  if (reviewed > 0) parts.push(`${twinPercent(s.right / reviewed)} right of the ${reviewed} you checked`)
  return parts.join(' · ') + '.'
}
