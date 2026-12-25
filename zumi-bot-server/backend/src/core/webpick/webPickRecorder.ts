import { isArchived } from '@zumibot/shared/archive'
import { SHOT_BYTES_MAX, type BrowserResult } from '@zumibot/shared/browser'
import { isCouncil } from '@zumibot/shared/council'
import { PICK_ID_RE, PICKS_PER_MESSAGE_MAX, pageOf, type PickChip } from '@zumibot/shared/picks'
import { isLocked } from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import { WEB_PICK_CAPS, checkWebPickElement, type WebPickElement } from '@zumibot/shared/webPick'
import { cleanPick, type CleanPick } from '../browser/browserPick'
import { cleanPickResult } from '../browser/pickResult'
import type { PickService } from '../picks/pickService'

// Refusals the panel shows: fixed sentences, never page text or a path.
export const WEB_PICK_TEXT = {
  chat: 'This chat cannot take picked elements.',
  element: 'A picked element could not be read. Remove it and pick it again.'
}

export interface WebPickRecorderDeps {
  chats: { get(id: string): Promise<ChatMeta | null> }
  picks: Pick<PickService, 'record' | 'discard'>
  secrets(): { values: string[]; cards: string[] }
}

// A chat the owner can write in from the composer. A council reads no picks; a website visitor's and a guest's chats have other readers.
const open = (m: ChatMeta): boolean => !isArchived(m) && !m.asked && !m.embed && !m.invite && !isLocked(m) && !isCouncil({ group: m.group })

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** Keeps an element picked in the user's own Chrome. Called at Send, just before the message that carries it. */
export class WebPickRecorder {
  constructor(private readonly d: WebPickRecorderDeps) {}

  async record(chatId: string, raw: unknown): Promise<PickChip> {
    const element = checkWebPickElement(raw)
    if (!element) throw new Error(WEB_PICK_TEXT.element)
    const clean = this.clean(element)
    const meta = await this.d.chats.get(chatId)
    if (!meta || !open(meta)) throw new Error(WEB_PICK_TEXT.chat)
    return { ...(await this.d.picks.record(chatId, 'own', clean)), role: element.role }
  }

  /** The message was refused: nothing of the page stays. A pick that went with a message is left alone. */
  async discard(chatId: string, ids: unknown): Promise<void> {
    if (!Array.isArray(ids) || ids.length > PICKS_PER_MESSAGE_MAX || !ids.every((id) => typeof id === 'string' && PICK_ID_RE.test(id)))
      throw new TypeError('ids must be pick ids')
    await this.d.picks.discard(chatId, ids as string[])
  }

  /** The element rebuilt, cut and scrubbed of the vault's secrets by the code the agent's browser uses. */
  private clean(p: WebPickElement): Omit<CleanPick, 'base64'> & { base64: string | null } {
    const bad = (): never => {
      throw new Error(WEB_PICK_TEXT.element)
    }
    let image: Buffer | null = null
    if (p.image !== null) {
      image = Buffer.from(p.image, 'base64')
      if (image.length > Math.min(WEB_PICK_CAPS.imageBytes, SHOT_BYTES_MAX) || !image.subarray(0, 8).equals(PNG)) bad()
    }
    const page = pageOf(p.page)
    if (!page) bad()
    const { box } = p
    const raw = cleanPick({ ...p, url: page, title: '', width: box.width, height: box.height, base64: '-' })
    if (!raw) return bad()
    let out: BrowserResult
    try {
      out = cleanPickResult({ ok: true, data: raw }, false, this.d.secrets())
    } catch {
      return bad()
    }
    if (!out.ok) return bad()
    return { ...(out.data as CleanPick), base64: image && image.toString('base64') }
  }
}
