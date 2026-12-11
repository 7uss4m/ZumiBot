import { isVisitorId } from '@zumibot/shared/embeds'

const KEY = 'zumibot-embed-visitor'

/**
 * The visitor's id: the one kept in this site's storage if it has the right shape, else a new one (kept, when storage lets us).
 * Where storage is refused (private mode, blocked cookies) the id lives for the page only.
 */
export function visitorIdFrom(storage: Pick<Storage, 'getItem' | 'setItem'>, random: () => string): string {
  try {
    const stored = storage.getItem(KEY)
    if (isVisitorId(stored)) return stored
  } catch {
    // fall through to a fresh id
  }
  const id = random()
  try {
    storage.setItem(KEY, id)
  } catch {
    // not kept: the chat starts over on the next page load
  }
  return id
}
