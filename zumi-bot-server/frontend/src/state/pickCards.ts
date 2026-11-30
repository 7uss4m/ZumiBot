import { PICK_ID_RE, pickShotName, shotUrl, type PickCard, type PickNote } from '@zumibot/shared/picks'

/** Messages shown open; the rest fold under "Earlier". */
export const RECENT_MESSAGES = 3

/** One group per message (a message can carry several targets), newest message first. */
export function groupCards(cards: PickCard[]): { recent: PickCard[][]; earlier: PickCard[][] } {
  const byMessage = new Map<string, PickCard[]>()
  for (const c of [...cards].sort((a, b) => b.ts - a.ts)) {
    const group = byMessage.get(c.messageId)
    if (group) group.push(c)
    else byMessage.set(c.messageId, [c])
  }
  const groups = [...byMessage.values()]
  return { recent: groups.slice(0, RECENT_MESSAGES), earlier: groups.slice(RECENT_MESSAGES) }
}

export type CompareMode = 'before' | 'reference'

/**
 * The slider's two pictures. The after-shot keeps one URL across Re-shoots, so `?v=` (ignored by the route) makes the
 * <img> load the new file. A reference id the card does not list is not trusted: it never reaches a URL.
 */
export function compareImages(
  chatId: string,
  card: PickCard,
  mode: CompareMode,
  referenceId?: string
): { left: string; right: string | null } {
  const ref = card.references.find((r) => r.pickId === referenceId && PICK_ID_RE.test(r.pickId)) ?? card.references[0]
  const left = mode === 'reference' && ref ? shotUrl(chatId, pickShotName(ref.pickId, 'before')) : card.before
  return { left, right: card.after === null ? null : `${card.after}?v=${card.afterAt ?? card.ts}` }
}

const STEP = 0.05
const clamp = (n: number): number => Math.min(1, Math.max(0, n))

/** The divider's position (0..1) after a key; another key leaves it. Rounded so repeated steps do not drift. */
export function nudge(pos: number, key: string): number {
  if (key === 'Home') return 0
  if (key === 'End') return 1
  if (key === 'ArrowLeft') return clamp(Math.round((pos - STEP) * 100) / 100)
  if (key === 'ArrowRight') return clamp(Math.round((pos + STEP) * 100) / 100)
  return pos
}

/** The divider's position for a pointer at `clientX`, over a box starting at `left` that is `width` wide. */
export function slidePos(clientX: number, left: number, width: number): number {
  return width > 0 ? clamp((clientX - left) / width) : 0.5
}

/** The before-shot's width as a percent of the after-shot's drawn width: both share one scale, top-left aligned. */
export function beforeWidthPct(beforeNaturalWidth: number, afterNaturalWidth: number): number {
  return beforeNaturalWidth > 0 && afterNaturalWidth > 0 ? (beforeNaturalWidth / afterNaturalWidth) * 100 : 100
}

const NOTE_LINES: Record<PickNote, string> = {
  byBox: 'Matched by box',
  noReload: 'No reload seen: the dev server may not serve this folder, or the build failed',
  noWrites: 'No file changes in this turn',
  laterTurn: 'Taken after a later message started',
  reopened: 'Page reopened'
}

export function statusLine(card: PickCard): string {
  if (card.state === 'waiting') return 'Waiting for the rebuild…'
  if (card.state === 'shooting') return 'Taking the shot…'
  if (card.state === 'failed') return card.error ?? 'The shot failed'
  return card.notes.map((n) => NOTE_LINES[n]).join(' · ')
}
