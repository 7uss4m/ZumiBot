import { INPUT_ID_MAX, inputValueError } from '@zumibot/shared/terminalInput'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type CardAnswersHandlerDeps = Pick<HandlerDeps, 'inputRequests' | 'screenRequests' | 'tabRequests'>

const SCREEN_ID_MAX = 128

/** screen:answer, tab:answer and input:answer: the answers to a screen look, the use of a tab and a terminal prompt, from their chat cards. */
export function createCardAnswersHandlers(d: CardAnswersHandlerDeps): AreaHandlers {
  return {
    // Same rule as vault:answer: only a look pending for this very chat can be answered; false = nothing waiting (a stale click).
    'screen:answer': async (chatId, requestId, kind) => {
      const id = str(chatId, 'chatId'),
        request = str(requestId, 'requestId')
      if (id.length > SCREEN_ID_MAX || request.length > SCREEN_ID_MAX) throw new TypeError('id is too long')
      if (kind !== 'deny' && kind !== 'stop') throw new TypeError('kind must be deny or stop')
      return d.screenRequests?.answer(id, request, kind) ?? false
    },
    // Same rule. Allow holds for that turn and that tab only; nothing of it is remembered.
    'tab:answer': async (chatId, requestId, allow) => {
      const id = str(chatId, 'chatId'),
        request = str(requestId, 'requestId')
      if (id.length > SCREEN_ID_MAX || request.length > SCREEN_ID_MAX) throw new TypeError('id is too long')
      if (typeof allow !== 'boolean') throw new TypeError('allow must be true or false')
      return d.tabRequests?.answer(id, request, allow) ?? false
    },
    // Same rule: only a prompt pending for this very chat can be answered; false = nothing waiting. The value goes to the waiting
    // program and nowhere else: no error here may quote it.
    'input:answer': async (chatId, requestId, value) => {
      const id = str(chatId, 'chatId'),
        request = str(requestId, 'requestId')
      if (id.length > INPUT_ID_MAX || request.length > INPUT_ID_MAX) throw new TypeError('id is too long')
      if (value !== null && typeof value !== 'string') throw new TypeError('value must be a string or null')
      const bad = value === null ? null : inputValueError(value)
      if (bad) throw new TypeError(bad)
      return d.inputRequests?.answer(id, request, value) ?? false
    }
  }
}
