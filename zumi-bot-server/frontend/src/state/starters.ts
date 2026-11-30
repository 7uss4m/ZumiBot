import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { NewChatDraft } from './newChat'
import { chatUsed } from './sidebarTree'

/** The headline over the new-chat box: a question anyone can answer, coding or not. */
export const HOME_TITLE = 'What should we work on?'

/**
 * The line under the headline on a first run: what sets ZumiBot apart, said once, before the first answer card shows up.
 * "Your own machine" holds for both places it runs: the user's computer, or a server they host.
 */
export const HOME_NOTE = 'Your agents work on your own machine and ask before anything risky.'

/** Where "New here?" and Settings › About lead: the user guide's first page. */
export const GUIDE_URL = 'https://docs.zumibot.run/get-started/what-is-zumibot/'

/**
 * Things to try with Zumi Bot, as tappable chips under the box: two for someone new to agents, two that show what Zumi
 * Bot sets up (an agent, a routine). A tap writes the text into the box with Zumi Bot picked; nothing is sent until the
 * user sends it.
 */
export const STARTERS: readonly { label: string; text: string }[] = [
  { label: 'What can you do?', text: 'What can you do for me? Give me a few examples.' },
  { label: 'Plan my week', text: 'Help me plan my week. Ask me what I have on first.' },
  { label: 'Make me an agent', text: 'Make me an agent that helps me write clear, friendly emails.' },
  {
    label: 'Morning check-in',
    text: 'Set up a routine that asks me every weekday morning what I want to get done, and keeps the list for me.'
  }
]

// Lives with the sidebar, which hides unused chats too; re-exported for the home screen's starters.
export { chatUsed }

/**
 * Whether the new-chat screen shows the starters: a first run (no used chats yet), a single chat with nothing typed, and
 * Zumi Bot there to answer. They go once the user has used a chat, so they never crowd a power user's screen.
 */
export function showStarters(
  draft: Pick<NewChatDraft, 'mode' | 'text'>,
  chats: readonly ChatMeta[],
  agents: readonly AgentSummary[]
): boolean {
  if (draft.mode !== 'single' || draft.text.trim() !== '' || chats.some(chatUsed)) return false
  return agents.some((a) => a.builtIn && a.name === ZUMI_BOT_NAME && a.error === null)
}

/** A starter's tap: its text in the box, with Zumi Bot picked to answer it. */
export const pickStarter = (draft: NewChatDraft, text: string): NewChatDraft => ({ ...draft, agentName: ZUMI_BOT_NAME, text })

/**
 * The user's own agents for the first-run "Your agents" row, at most `limit`: someone who already keeps agents in
 * `~/.claude/agents` sees they were found and can start with one in a tap. Built-in and broken ones are left out.
 */
export const ownAgents = (agents: readonly AgentSummary[], limit = 3): AgentSummary[] =>
  agents.filter((a) => !a.builtIn && a.error === null).slice(0, limit)
