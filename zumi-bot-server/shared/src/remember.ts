import { displayName } from './agentName'
import { engineCaps, engineOfAgent, withChatEngine } from './engine'
import type { AgentSummary, ChatMeta } from './types'
import { ZUMI_BOT_NAME } from './zumiBot'

export const REMEMBER_NAME = 'remember'
export const REMEMBER_DESCRIPTION = 'Save what you told this agent here to its memory'
export const NO_CHAT_REMEMBER = 'Start the chat first, then use /remember in it'

/** The prompt `/remember` sends the agent itself: it saves through its own memory tools, so nothing here is a file path. */
export function rememberPrompt(args: string): string {
  const what =
    args.trim() === ''
      ? 'Save to your memory what I told you in this conversation that will matter later.'
      : `Save this to your memory: ${args.trim()}`
  return [
    what,
    'Update an existing memory rather than duplicate it.',
    "Don't save one-off task details, and never save secrets.",
    'Then list what you saved, one line each.',
    'Do not continue the earlier task.'
  ].join(' ')
}

/** Why `/remember` cannot run in this chat, or null. Same order as `learnIssue`, with no reply check: it can save a first message. */
export function rememberIssue(
  chat: Pick<ChatMeta, 'agentName' | 'replyAt' | 'engine'> & { group?: unknown },
  agent: AgentSummary | undefined
): string | null {
  if (chat.group !== undefined) return 'Use /remember in a chat with one agent'
  if (chat.agentName === ZUMI_BOT_NAME) return 'Zumi Bot has no memory'
  if (!agent || agent.error !== null) return 'This agent is missing or broken'
  const engine = withChatEngine({ engine: chat.engine }, engineOfAgent(agent))
  if (!engineCaps(engine).memory) return "This agent can't keep memories"
  // The per-folder scopes are the Claude CLI's own; ZumiBot's memory tools know only the one kept for all projects.
  const scopes = engine === 'claude' ? ['user', 'project', 'local'] : ['user']
  if (!scopes.includes(agent.memory ?? '')) return `${displayName(agent.name)} has no memory. Turn it on in Agent Studio, under Memory`
  return null
}
