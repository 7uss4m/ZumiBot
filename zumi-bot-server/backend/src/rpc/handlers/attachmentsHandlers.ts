import { chatSource, isPrivateChat, PRIVATE_ATTACHMENT_REFUSAL } from '@zumibot/shared/privateChat'
import { REF_TEXT, refFileName, type RefTarget } from '@zumibot/shared/refs'
import { cardRefText, chatRefText } from '../../core/refs/refText'
import { str, todoId } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'
import { isEmbedChat } from '../../core/embeds/embedChats'

export type AttachmentsHandlerDeps = Pick<HandlerDeps, 'attachments' | 'chats' | 'todos'>

const CHAT_ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/

/** A `#` pick: exactly `kind` and `id`. The id is checked per kind, since a chat id also becomes a path under the data dir. */
function refTarget(v: unknown): RefTarget {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('ref must be an object')
  const o = v as Record<string, unknown>
  if (Object.keys(o).some((k) => k !== 'kind' && k !== 'id')) throw new TypeError('ref has an unknown key')
  if (o.kind === 'chat') {
    const id = str(o.id, 'id')
    if (!CHAT_ID_PATTERN.test(id)) throw new TypeError('id is not a chat id')
    return { kind: 'chat', id }
  }
  if (o.kind === 'card') return { kind: 'card', id: todoId(o.id) }
  throw new TypeError("kind must be 'chat' or 'card'")
}

/** The attachments:* RPC methods: staged files and # references. */
export function createAttachmentsHandlers(d: AttachmentsHandlerDeps): AreaHandlers {
  const { chats, attachments } = d
  return {
    'attachments:stageBytes': (name, bytes) => {
      if (!(bytes instanceof Uint8Array)) throw new TypeError('bytes must be a Uint8Array')
      return attachments.stageBytes(str(name, 'name'), bytes)
    },
    // A chat or card picked with `#`: its snapshot staged as an ordinary .md attachment, so sending, storing and size limits are the file path's.
    'attachments:stageRef': async (ref) => {
      const r = refTarget(ref)
      if (r.kind === 'chat') {
        const meta = await chats.get(r.id)
        // A visitor's chat is not an agent's to read: it answers as a gone one.
        if (!meta || isEmbedChat(meta)) return { ok: false, name: refFileName('chat', ''), error: REF_TEXT.chatGone }
        if (isPrivateChat(meta)) return { ok: false, name: refFileName('chat', ''), error: PRIVATE_ATTACHMENT_REFUSAL }
        const items = await chats.loadItems(r.id)
        if (chatSource(await chats.get(r.id)) === 'private')
          return { ok: false, name: refFileName('chat', ''), error: PRIVATE_ATTACHMENT_REFUSAL }
        const text = chatRefText(meta, items, Date.now())
        return attachments.stageBytes(refFileName('chat', meta.title), Buffer.from(text, 'utf8'))
      }
      // card() throws for a missing or removed card; nothing else it throws is worth a different answer here.
      const item = await d.todos.card(r.id).catch(() => null)
      if (!item) return { ok: false, name: refFileName('card', ''), error: REF_TEXT.cardGone }
      return attachments.stageBytes(
        refFileName('card', item.text),
        Buffer.from(
          cardRefText(item, Date.now(), (id) => d.todos.cardUrl(id)),
          'utf8'
        )
      )
    },
    'attachments:discard': (id) => attachments.discard(str(id, 'id'))
  }
}
