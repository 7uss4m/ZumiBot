import { engineOfAgent } from './engine'
import type { AgentSummary, ChatMeta } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'

export const LEARN_NAME = 'learn'
export const LEARN_DESCRIPTION = "Teach this agent what you told it here: Zumi Bot adds it to the agent's instructions"
/** Zumi Bot's own command that does the work; the user never types it. */
export const ZUMI_LEARN_COMMAND = 'learn-from-chat'
export const NO_CHAT_LEARN = 'Start the chat first, then use /learn in it'
/** The island's open chat has no way to open Zumi Bot's chat, so it points at the main window. */
export const ISLAND_LEARN = 'Open the chat in the main window to use /learn'
export const LEARN_FILES = "Files and picks can't go with /learn"

// Same boundary rule as /later: `/learning` is another command's name.
const LEAD = new RegExp(`^/${LEARN_NAME}(?=\\s|$)`)

/** What follows a leading `/learn` (trimmed). Null when the text is not that command. */
export function learnRest(text: string): string | null {
  const m = LEAD.exec(text)
  return m ? text.slice(m[0].length).trim() : null
}

/** The message that goes to Zumi Bot: the agent, the chat's path and what the user asked to focus on. */
export const learnText = (agent: string, chatPath: string, focus: string): string =>
  `/${ZUMI_LEARN_COMMAND} ${agent} ${chatPath}${focus === '' ? '' : ` ${focus}`}`

/** Why `/learn` cannot run in this chat, or null. The order is the order the user should fix things in. */
export function learnIssue(
  chat: Pick<ChatMeta, 'agentName' | 'replyAt' | 'inFlight'> & { group?: unknown },
  agent: AgentSummary | undefined
): string | null {
  if (chat.group !== undefined) return 'Use /learn in a chat with one agent'
  if (chat.agentName === ZUMI_BOT_NAME) return "Zumi Bot can't learn from its own chat"
  if (!agent || agent.error !== null) return 'This agent is missing or broken'
  // A remote agent's instructions live on its own server, not in a file here.
  if (engineOfAgent(agent) === 'ag-ui') return "A remote agent's instructions live on its server"
  if (chat.replyAt === undefined) return 'Chat with the agent first, then use /learn'
  // A running reply would still be writing the chat Zumi Bot is about to read.
  if (chat.inFlight) return 'Wait for the reply to finish, then use /learn'
  return null
}
