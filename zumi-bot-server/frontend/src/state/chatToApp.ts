import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'
import { canConfigureRefresh } from './miniAppView'

// Turn into app: one header button sends this chat's own agent a set prompt to pin a dashboard of the chat's data
// (miniapps_create) and schedule its refresh (miniapps_set_refresh). See docs/architecture/mini-apps.md.

/** The set prompt. Code and data apart, so a scheduled refresh rewrites only the feed. */
export const TURN_INTO_APP_PROMPT = [
  'Turn this chat into a Mini-App.',
  'Build a dashboard of the data in this chat (its tables, lists, numbers and tracked items) and pin it with `miniapps_create`.',
  'Put the data in the app’s feed and draw it from `zumi.data`, not hard-coded, so a refresh changes only the data.',
  'Then call `miniapps_set_refresh` with the schedule that suits how often this data changes, and in `how` say where to get the latest data.',
  'If the data cannot be gathered again, leave refresh off and say why.',
  'End with one line naming the app.'
].join(' ')

const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/m
const LIST_LINE = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S/
const NUMBER = /(?<![\w.])[-+]?\$?\d[\d,]*(?:\.\d+)?%?(?![\w.])/g
const LIST_MIN = 3
const NUMBERS_MIN = 5

/** Fenced code is code, not data: a listing full of numbers must not light the button. */
const prose = (text: string): string => text.replace(/^\s*(```|~~~)[^\n]*\n[\s\S]*?^\s*\1\s*$/gm, '')

/** One message holds data: a markdown table, a list of three or more lines, or five or more numbers. */
export function textHasData(text: string): boolean {
  const t = prose(text)
  if (TABLE_RULE.test(t)) return true
  if (t.split('\n').filter((l) => LIST_LINE.test(l)).length >= LIST_MIN) return true
  return (t.match(NUMBER)?.length ?? 0) >= NUMBERS_MIN
}

/** Some user or agent message in the loaded items holds data. */
export function chatHasData(items: readonly ChatItem[]): boolean {
  return items.some((i) => (i.type === 'assistant' || i.type === 'user') && textHasData(i.text))
}

/**
 * The button shows: the chat has replied, holds data, and its agent can pin an app and run its quiet refresh
 * (a single-agent Claude chat, not archived or asked; the same rule as the app's Refresh… picker).
 */
export function showTurnIntoApp(chat: ChatMeta, agents: readonly AgentSummary[], items: readonly ChatItem[]): boolean {
  return chat.replyAt !== undefined && canConfigureRefresh(chat.id, [chat], agents) && chatHasData(items)
}

/** The button works: no reply running, so the prompt never lands as a queued task or a steer. */
export const canTurnIntoApp = (chat: Pick<ChatMeta, 'inFlight'>): boolean => !chat.inFlight
