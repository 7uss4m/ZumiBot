import { INPUT_ID_MAX, inputValueError } from '@zumibot/shared/terminalInput'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type CardAnswersHandlerDeps = Pick<HandlerDeps, 'inputRequests' | 'screenRequests'>

const SCREEN_ID_MAX = 128

/** screen:answer and input:answer: a screen look's or a terminal input request's answer from its chat card. */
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
