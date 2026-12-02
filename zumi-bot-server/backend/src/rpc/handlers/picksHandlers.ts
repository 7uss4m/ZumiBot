import { PICK_ID_RE } from '@zumibot/shared/picks'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type PicksHandlerDeps = Pick<HandlerDeps, 'chats' | 'picks'>

/** The picks:* RPC methods: the Changes panel's picked elements. */
export function createPicksHandlers(d: PicksHandlerDeps): AreaHandlers {
  const { chats } = d
  const knownChat = async (v: unknown): Promise<string> => {
    const id = str(v, 'chatId')
    if (!(await chats.get(id))) throw new Error(`Chat not found: ${id}`)
    return id
  }
  // Server-made ids only (12 lowercase alphanumerics), so an argument can never name a file or another chat's pick.
  const pickIdArg = (v: unknown, what: string): string => {
    const id = str(v, what)
    if (!PICK_ID_RE.test(id)) throw new TypeError(`${what} must be a pick id`)
    return id
  }
  return {
    // The chat must exist: the cards and shots of a chat that is gone are never answered or made again.
    'picks:list': async (chatId) => d.picks.list(await knownChat(chatId)),
    'picks:reshoot': async (chatId, pickId) => d.picks.reshoot(await knownChat(chatId), pickIdArg(pickId, 'pickId')),
    'picks:replace': async (chatId, pickId, newPickId) =>
      d.picks.replace(await knownChat(chatId), pickIdArg(pickId, 'pickId'), pickIdArg(newPickId, 'newPickId'))
  }
}
