import { str, strMax } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type WhiteboardHandlerDeps = Pick<HandlerDeps, 'whiteboard'>

const chatIdArg = (v: unknown): string => {
  const id = str(v, 'chatId')
  if (id.length === 0) throw new TypeError('chatId must not be empty')
  return id
}

const boardArg = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('board must be an object')
  return v as Record<string, unknown>
}

const byArg = (v: unknown): string => {
  const s = strMax(v, 'by', 100).trim()
  if (s.length === 0) throw new TypeError('by must be 1 to 100 characters')
  return s
}

export function createWhiteboardHandlers(d: WhiteboardHandlerDeps): AreaHandlers {
  return {
    'whiteboard:get': (chatId) => d.whiteboard.get(chatIdArg(chatId)),
    'whiteboard:save': (chatId, board) => d.whiteboard.save(chatIdArg(chatId), boardArg(board)),
    'whiteboard:apply': (chatId, board, by) => d.whiteboard.apply(chatIdArg(chatId), boardArg(board), byArg(by))
  }
}
