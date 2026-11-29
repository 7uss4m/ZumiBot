import type { ChatItem } from '@zumibot/shared/types'
import type { UserItem } from '../chat/versions'

// A message that opens with a refusal; the rest of the message may say anything.
const STARTS = /^[\s"'(]*(?:no|nope|wrong|not that)\b/i
// Anywhere in the message. Word-bounded so "notice" and "knot" never hit.
const ANYWHERE = new RegExp(
  [
    String.raw`\bdon['’]?t\b`,
    String.raw`\bdo not\b`,
    String.raw`\bstop\b`,
    String.raw`\bnever\b`,
    String.raw`\balways\b`,
    String.raw`\binstead\b`,
    String.raw`\brather than\b`,
    String.raw`\bi said\b`,
    String.raw`\bi told you\b`,
    String.raw`\bagain,`,
    String.raw`\bplease use\b`,
    String.raw`\buse\s+[^.!?\n]{1,40}?\bnot\b`,
    String.raw`\bshould be\b`,
    String.raw`\bwhy did you\b`,
    String.raw`\bremember to\b`,
    String.raw`\bfrom now on\b`
  ].join('|'),
  'i'
)
// Arabic has no \b in JS, so these are plain substrings; "لا" must end its word (not "لابتوب"). Diacritics are removed first.
const AR_STARTS = /^[\s"'(]*لا(?![\p{L}])/u
const AR_ANYWHERE = /توقف|دائما|أبدا|ابدا|بدلا من|قلت لك|من الآن/
const MARKS = /[ً-ٟ]/g

/** A cheap guess that a typed message corrects the agent; the model call only runs when one passes. */
export function correctionGate(text: string): boolean {
  const t = text.replace(MARKS, '')
  return STARTS.test(t) || ANYWHERE.test(t) || AR_STARTS.test(t) || AR_ANYWHERE.test(t)
}

/** A user item the user wrote: not another agent's ask, a workflow's, a hidden Run result, or a routine's. */
export function typedByUser(item: ChatItem): item is UserItem {
  return item.type === 'user' && item.from === undefined && !item.workflowSent && !item.run && !item.auto
}
