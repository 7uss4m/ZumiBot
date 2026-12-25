import { PICKS_PER_MESSAGE_MAX, type PickChip, type PickMark, type PickRole } from '@zumibot/shared/picks'
import type { WebPickElement } from '@zumibot/shared/webPick'
import { toElement, type DraftPick } from './webPick'

/** An element clicked in the user's own Chrome: it stays in this page until its message is sent. */
export interface LocalPick extends PickChip {
  local: DraftPick
}
export const isLocal = (c: PickChip): c is LocalPick => 'local' in c

export function localPick(d: DraftPick): LocalPick {
  const { tag, className } = d.got.noText
  const first = className.split(' ')[0]
  return { id: `local-${d.key}`, role: d.role, label: first ? `${tag}.${first}` : tag, page: d.got.page, local: d }
}
export const changeLocal = (d: PickChip[], id: string, patch: Partial<Pick<DraftPick, 'picture' | 'text'>>): PickChip[] =>
  d.map((c) => (c.id === id && isLocal(c) ? { ...c, local: { ...c.local, ...patch } } : c))

export const TOO_MANY_PICKS = `Up to ${PICKS_PER_MESSAGE_MAX} picked elements a message`

/** Adds a chip (a Target, as the server made it). Past the cap, or for an id already held, the draft is returned as it was. */
export function addPick(d: PickChip[], chip: PickChip): { draft: PickChip[]; error: string | null } {
  if (d.some((c) => c.id === chip.id)) return { draft: d, error: null }
  if (d.length >= PICKS_PER_MESSAGE_MAX) return { draft: d, error: TOO_MANY_PICKS }
  return { draft: [...d, chip], error: null }
}

export const setRole = (d: PickChip[], id: string, role: PickRole): PickChip[] => d.map((c) => (c.id === id ? { ...c, role } : c))

export const removePick = (d: PickChip[], id: string): PickChip[] => d.filter((c) => c.id !== id)

/** A sent pick's crop is stored as one of the message's attachments; its chip shows it, so the file row skips it. */
export function withoutCrops<A extends { id: string }>(attachments: A[], picks: PickMark[] | undefined): A[] {
  const crops = new Set((picks ?? []).flatMap((p) => (p.attachmentId ? [p.attachmentId] : [])))
  return crops.size === 0 ? attachments : attachments.filter((a) => !crops.has(a.id))
}

/**
 * The `picks` argument once every element from the user's own Chrome is kept by the server: at Send and not before, so what was
 * never sent never left the browser. One that is refused takes the earlier ones back out.
 */
export async function keepPicks(
  d: PickChip[],
  io: { record(e: WebPickElement): Promise<PickChip>; discard(ids: string[]): Promise<void> }
): Promise<{ refs: { id: string; role: PickRole }[]; undo(): Promise<void> }> {
  const kept: string[] = []
  const undo = async (): Promise<void> => {
    if (kept.length > 0) await io.discard(kept).catch(() => undefined)
  }
  const refs: { id: string; role: PickRole }[] = []
  try {
    for (const c of d) {
      if (!isLocal(c)) refs.push({ id: c.id, role: c.role })
      else {
        const { id } = await io.record(toElement(c.local, c.role))
        kept.push(id)
        refs.push({ id, role: c.role })
      }
    }
  } catch (e) {
    await undo()
    throw e
  }
  return { refs, undo }
}
