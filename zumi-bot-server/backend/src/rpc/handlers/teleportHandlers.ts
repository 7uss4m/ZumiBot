import { safeRelative, TELEPORT_CAPS, type TeleportTarget } from '@zumibot/shared/teleport'
import { str, strMax, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type TeleportHandlerDeps = Pick<HandlerDeps, 'teleport'>

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function target(v: unknown): Pick<TeleportTarget, 'id' | 'dir'> {
  if (!isRec(v) || (v.dir !== 'out' && v.dir !== 'in')) throw new TypeError('to must name a paired server')
  return { id: strMax(v.id, 'id', 64), dir: v.dir }
}

function options(v: unknown): { folder?: string; ignored: string[] } {
  if (!isRec(v) || Object.keys(v).some((k) => k !== 'folder' && k !== 'ignored')) throw new TypeError('options must be an object')
  const ignored = strings(v.ignored, 'ignored')
  if (ignored.length > TELEPORT_CAPS.ignoredFiles || !ignored.every(safeRelative)) throw new TypeError('ignored holds a bad path')
  return { ignored, ...folderOf(v.folder) }
}

function folderOf(v: unknown): { folder?: string } {
  if (v === undefined || v === null || v === '') return {}
  return { folder: strMax(v, 'folder', 4096) }
}

/** The teleport:* RPC methods (docs/architecture/teleport.md): move a chat to a paired server, bring it back. */
export function createTeleportHandlers(d: TeleportHandlerDeps): AreaHandlers {
  const t = () => {
    if (!d.teleport) throw new Error('Moving chats is not available on this server')
    return d.teleport
  }
  return {
    'teleport:options': (chatId) => t().options(str(chatId, 'chatId')),
    'teleport:check': (chatId, to, folder) => t().check(str(chatId, 'chatId'), target(to), folderOf(folder).folder),
    'teleport:move': (chatId, to, o) => t().move(str(chatId, 'chatId'), target(to), options(o)),
    'teleport:bringBack': (chatId, o) => t().bringBack(str(chatId, 'chatId'), options(o)),
    'teleport:cancel': (chatId) => t().cancel(str(chatId, 'chatId')),
    'teleport:unlock': (chatId) => t().unlock(str(chatId, 'chatId'))
  }
}
