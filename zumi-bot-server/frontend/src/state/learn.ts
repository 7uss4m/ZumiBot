import { learnIssue, learnText } from '@zumibot/shared/learn'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { pathFor } from './route'

/**
 * What `/learn` sends to Zumi Bot, checked against the chat as it is now (like `repeatableRequest`), or null to send
 * nothing: the chat is gone, or `learnIssue` says it cannot run (a room, Zumi Bot's own chat, no reply yet, a bad agent).
 */
export function learnRequest(chatId: string, chats: readonly ChatMeta[], agents: readonly AgentSummary[], focus: string): string | null {
  const chat = chats.find((c) => c.id === chatId)
  if (!chat) return null
  if (
    learnIssue(
      chat,
      agents.find((a) => a.name === chat.agentName)
    ) !== null
  )
    return null
  return learnText(chat.agentName, pathFor(chat.id), focus)
}
