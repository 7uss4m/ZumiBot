import { join } from 'node:path'
import type { Board } from '@zumibot/shared/whiteboard'
import type { ChatStore } from '../core/store/chatStore'
import { WhiteboardError, WhiteboardStore } from '../core/whiteboard/whiteboardStore'
import type { WiringContext } from './context'

export interface WhiteboardService {
  get(chatId: string): Promise<Board>
  save(chatId: string, board: unknown): Promise<Board>
  apply(chatId: string, board: unknown, by: string): Promise<Board>
  remove(chatId: string): Promise<void>
}

function wrap(err: unknown, op: 'reading' | 'saving'): WhiteboardError {
  if (err instanceof WhiteboardError) return err
  // An fs error names a path: log only its code and send a fixed sentence to the client.
  const code = (err as NodeJS.ErrnoException | null)?.code
  console.error(`${op} a whiteboard failed:`, code ?? 'error')
  return new WhiteboardError(op === 'reading' ? 'Could not load the whiteboard.' : 'Could not save the whiteboard.')
}

/** Whiteboard mode (docs/architecture/whiteboard.md): per-chat boards stored under `<dataDir>/whiteboards/`. */
export function wireWhiteboard(
  ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>,
  needs: { chats: Pick<ChatStore, 'get'> }
): { whiteboardStore: WhiteboardStore; whiteboard: WhiteboardService } {
  const whiteboardStore = new WhiteboardStore(join(ctx.dataDir, 'whiteboards'))
  // Only the chat id: board shapes and labels never ride a broadcast event.
  const changed = (chatId: string): void => ctx.broadcast({ event: 'whiteboard:changed', payload: { chatId } })

  const requireChat = async (chatId: string): Promise<void> => {
    const meta = await needs.chats.get(chatId)
    if (!meta) throw new WhiteboardError('That chat is gone.')
  }

  const whiteboard: WhiteboardService = {
    get: async (chatId) => {
      try {
        await requireChat(chatId)
        return await whiteboardStore.get(chatId)
      } catch (err) {
        throw wrap(err, 'reading')
      }
    },
    save: async (chatId, board) => {
      try {
        await requireChat(chatId)
        const saved = await whiteboardStore.save(chatId, board, 'user')
        changed(chatId)
        return saved
      } catch (err) {
        throw wrap(err, 'saving')
      }
    },
    apply: async (chatId, board, by) => {
      try {
        await requireChat(chatId)
        const merged = await whiteboardStore.apply(chatId, board, by)
        changed(chatId)
        return merged
      } catch (err) {
        throw wrap(err, 'saving')
      }
    },
    remove: (chatId) => whiteboardStore.remove(chatId)
  }

  return { whiteboardStore, whiteboard }
}
