import { COMMAND_PROMPT_MAX } from '@zumibot/shared/commands'
import { str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type BtwHandlerDeps = Pick<HandlerDeps, 'side'>

/** The btw:* RPC methods: `/btw` side questions beside a chat. */
export function createBtwHandlers(d: BtwHandlerDeps, ctx: Pick<HandlerContext, 'refuseWithout'>): AreaHandlers {
  const { refuseWithout } = ctx
  return {
    'btw:ask': async (chatId, question, id) => {
      const chat = str(chatId, 'chatId'),
        body = str(question, 'question'),
        entry = str(id, 'id')
      if (body.length > COMMAND_PROMPT_MAX) throw new Error(`Question is longer than ${COMMAND_PROMPT_MAX} characters`)
      // No writable(): a side answer never touches the chat or either agent's session, so an A→B chat takes it.
      await refuseWithout(chat, 'btw')
      return d.side.ask(chat, body, entry)
    },
    'btw:follow': async (chatId, threadId, question, id) => {
      const chat = str(chatId, 'chatId'),
        thread = str(threadId, 'threadId'),
        body = str(question, 'question'),
        entry = str(id, 'id')
      if (body.length > COMMAND_PROMPT_MAX) throw new Error(`Question is longer than ${COMMAND_PROMPT_MAX} characters`)
      // No writable(), as for btw:ask.
      await refuseWithout(chat, 'btw')
      return d.side.follow(chat, thread, body, entry)
    },
    'btw:list': (chatId) => d.side.list(str(chatId, 'chatId')),
    'btw:stop': (chatId, id) => d.side.stop(str(chatId, 'chatId'), str(id, 'id')),
    'btw:again': (chatId, id) => d.side.again(str(chatId, 'chatId'), str(id, 'id'))
  }
}
