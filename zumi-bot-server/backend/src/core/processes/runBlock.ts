import { isLocked, TELEPORT_TEXT } from '@zumibot/shared/teleport'
import { isAsked } from '@zumibot/shared/agentAsk'
import { engineCaps, type Engine } from '@zumibot/shared/engine'
import { messageHasRunBlock, RUN_REFUSALS } from '@zumibot/shared/runBlocks'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'

export interface RunBlockDeps<T> {
  meta(chatId: string): Promise<ChatMeta | null>
  items(chatId: string): Promise<ChatItem[]>
  engineOf(agent: string): Promise<Engine>
  /** Starts it: a background process, or a terminal tab. */
  run(chatId: string, agent: string, messageId: string, command: string): Promise<T>
}

/**
 * The user's Run of a block (`processes:run`, `terminal:run`). The server finds the message itself and checks the command is a block of that
 * stored assistant message, so a client cannot run what the agent never wrote; the author is the one the process belongs to.
 */
export async function runBlock<T>(d: RunBlockDeps<T>, chatId: string, messageId: string, command: string): Promise<T> {
  const meta = await d.meta(chatId)
  if (!meta) throw new Error(RUN_REFUSALS.gone)
  if (isLocked(meta)) throw new Error(TELEPORT_TEXT.locked)
  // An asked chat is read-only for the user (the UI shows no Run there): it answers the agent that asked.
  if (isAsked(meta)) throw new Error(RUN_REFUSALS.asked)
  const item = (await d.items(chatId)).find((i) => i.id === messageId)
  if (item?.type !== 'assistant') throw new Error(RUN_REFUSALS.gone)
  if (!messageHasRunBlock(item.text, command)) throw new Error(RUN_REFUSALS.notBlock)
  const agent = item.agent ?? meta.agentName
  // A remote agent's reply is text from another machine: its commands never run here.
  if (engineCaps(await d.engineOf(agent)).remote) throw new Error(RUN_REFUSALS.remote)
  return d.run(chatId, agent, messageId, command)
}
