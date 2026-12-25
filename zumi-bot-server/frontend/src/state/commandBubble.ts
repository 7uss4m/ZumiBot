// Pure helpers for how a sent command message is drawn.
import type { AgentSummary } from '@zumibot/shared/types'
import { splitTodo, TODO_NAME } from '@zumibot/shared/todos'

/** The text still begins with `/name` as a whole word, so the chip can stand in for it. */
export function startsWithCommand(text: string, name: string): boolean {
  const lead = `/${name}`
  return text.startsWith(lead) && (text.length === lead.length || /\s/.test(text[lead.length]))
}

/**
 * The names of the chips that stand in for the text's leading `/todo` and then `/name`, in order. A chip stands in only
 * for what is really there: a flagged command sets `todo` without the user typing `/todo`, so it gets no `/todo` chip.
 */
export function leadChips(text: string, command: string | null, todo: boolean): string[] {
  const chips: string[] = []
  let rest = text
  if (todo && startsWithCommand(text, TODO_NAME)) {
    chips.push(TODO_NAME)
    rest = splitTodo(text).rest
  }
  if (command !== null && startsWithCommand(rest, command)) chips.push(command)
  return chips
}

/**
 * Where a command written mid-text sits (`Run /card for X`): the text before and after its first `/name`, at the start or
 * after whitespace and followed by whitespace or the end, as the server reads it. null when the text has none.
 */
export function splitAtCommand(text: string, name: string): [before: string, after: string] | null {
  const m = new RegExp(`(?<!\\S)/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\s|$)`).exec(text)
  return m ? [text.slice(0, m.index), text.slice(m.index + m[0].length)] : null
}

/**
 * The chip goes grey when the agent is gone or broken, or no longer offers the command; the stored prompt still opens.
 * An engine command (Claude command, Codex skill) is not in the agent's own list, so only the agent itself can break it;
 * a built-in (`/remember`) is not either, and a resend keeps its stored prompt even after the agent's memory was turned off.
 */
export function chipBroken(agent: AgentSummary | undefined, name: string, engine = false, builtin = false): boolean {
  if (!agent || agent.error !== null) return true
  return !engine && !builtin && !(agent.commands ?? []).some((c) => c.name === name)
}

/** `set` with `id` added, or taken out when it is there: which sent commands show their full prompt. */
export function toggled(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(set)
  if (!next.delete(id)) next.add(id)
  return next
}
