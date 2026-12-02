import { stepFrom, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type DispatchHandlerDeps = Pick<HandlerDeps, 'dispatch' | 'xray'>

/** The dispatch:* and xray:* RPC methods: a turn's dispatched agents and its X-ray timeline. */
export function createDispatchHandlers(d: DispatchHandlerDeps): AreaHandlers {
  return {
    'dispatch:list': (chatId) => d.dispatch.list(str(chatId, 'chatId')),
    'dispatch:get': (chatId, id, from) => d.dispatch.get(str(chatId, 'chatId'), str(id, 'id'), stepFrom(from)),
    'xray:get': async (chatId, itemId) => {
      const id = str(chatId, 'chatId')
      const item = str(itemId, 'itemId')
      if (!d.xray) throw new Error('Turn X-ray is not available.')
      return d.xray.get(id, item)
    }
  }
}
