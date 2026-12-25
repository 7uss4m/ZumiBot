import type { ChatMeta } from './types'
import type { Engine } from './engine'

export const PRIVATE_REFUSAL = 'This chat is private to your local model. Start a new chat to use another engine.'
export const PRIVATE_ATTACHMENT_REFUSAL = "Private chats can't be attached to another chat."
export const PRIVATE_REMINDER_BODY = 'Open ZumiBot to read it'
export const PRIVATE_PR_REFUSAL = "ZumiBot can't open a pull request from a private chat. Push the branch and open it yourself."
export const isPrivateChat = (m: Pick<ChatMeta, 'private'> | null | undefined): boolean => m?.private === true

/** Whether a helper call may use this chat's text. A chat deleted while its text was being gathered counts as private. */
export const chatSource = (m: Pick<ChatMeta, 'private'> | null | undefined): 'private' | 'open' =>
  m && !isPrivateChat(m) ? 'open' : 'private'

/** Why a private chat can't run on this engine, or null. Every engine but Local is refused, so a new one is until it is decided here. */
export function privateRefusal(m: Pick<ChatMeta, 'private'>, engine: Engine): string | null {
  return isPrivateChat(m) && engine !== 'local' ? PRIVATE_REFUSAL : null
}

export function privateTitle(firstMessage: string): string {
  const line = firstMessage.trim().split(/\r?\n/, 1)[0].trim().replace(/\s+/g, ' ')
  // By character, not code unit, so a cut never splits an emoji.
  const chars = [...line]
  if (chars.length <= 60) return line
  const end = chars.lastIndexOf(' ', 60)
  return chars.slice(0, end > 0 ? end : 60).join('')
}
