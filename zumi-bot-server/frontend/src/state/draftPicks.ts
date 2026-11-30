import { PICKS_PER_MESSAGE_MAX, type PickChip, type PickMark, type PickRole } from '@zumibot/shared/picks'

export const TOO_MANY_PICKS = `Up to ${PICKS_PER_MESSAGE_MAX} picked elements a message`

/** Adds a chip (a Target, as the server made it). Past the cap, or for an id already held, the draft is returned as it was. */
export function addPick(d: PickChip[], chip: PickChip): { draft: PickChip[]; error: string | null } {
  if (d.some((c) => c.id === chip.id)) return { draft: d, error: null }
  if (d.length >= PICKS_PER_MESSAGE_MAX) return { draft: d, error: TOO_MANY_PICKS }
  return { draft: [...d, chip], error: null }
}

export const setRole = (d: PickChip[], id: string, role: PickRole): PickChip[] => d.map((c) => (c.id === id ? { ...c, role } : c))

export const removePick = (d: PickChip[], id: string): PickChip[] => d.filter((c) => c.id !== id)

/** The `picks` argument of `chats:send`. */
export const pickRefs = (d: PickChip[]): { id: string; role: PickRole }[] => d.map((c) => ({ id: c.id, role: c.role }))

/** A sent pick's crop is stored as one of the message's attachments; its chip shows it, so the file row skips it. */
export function withoutCrops<A extends { id: string }>(attachments: A[], picks: PickMark[] | undefined): A[] {
  const crops = new Set((picks ?? []).flatMap((p) => (p.attachmentId ? [p.attachmentId] : [])))
  return crops.size === 0 ? attachments : attachments.filter((a) => !crops.has(a.id))
}
