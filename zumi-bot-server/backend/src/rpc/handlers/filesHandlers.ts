import { listMedia } from '../../core/media/mediaFiles'
import { listChatFiles } from '@zumibot/shared/chatFiles'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type FilesHandlerDeps = Pick<HandlerDeps, 'chats' | 'home' | 'restoreFile' | 'previewRevert' | 'revertFiles'>

/** The files:* and media:* RPC methods: a chat's files and reply media. */
export function createFilesHandlers(d: FilesHandlerDeps): AreaHandlers {
  const { chats } = d
  return {
    'files:list': async (chatId) => {
      const id = str(chatId, 'chatId')
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      return listChatFiles(await chats.loadItems(id), meta.cwd, d.home, process.env['CLAUDE_CONFIG_DIR'] || undefined)
    },
    'media:resolve': async (chatId, paths) => {
      const id = str(chatId, 'chatId')
      if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) throw new TypeError('paths must be a string array')
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      return listMedia(meta.cwd, d.home, paths as string[])
    },
    // Not caught: a refusal (running, changed since, not kept) is a fixed sentence the panel shows.
    'files:restore': (chatId, path, fromId, toId) =>
      d.restoreFile(str(chatId, 'chatId'), str(path, 'path'), str(fromId, 'fromId'), str(toId, 'toId')),
    'files:revertPreview': (chatId, fromItemId) => d.previewRevert(str(chatId, 'chatId'), str(fromItemId, 'fromItemId')),
    'files:revert': (chatId, fromItemId, paths) => {
      const id = str(chatId, 'chatId')
      const from = str(fromItemId, 'fromItemId')
      if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) throw new TypeError('paths must be a string array')
      return d.revertFiles(id, from, paths as string[])
    }
  }
}
