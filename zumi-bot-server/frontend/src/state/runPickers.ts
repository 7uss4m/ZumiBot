import {
  CHAT_MODES,
  DEFAULT_EFFORT,
  engineChatEffort,
  engineChatMode,
  engineEfforts,
  modeFits,
  type ChatMode,
  type Effort
} from '@zumibot/shared/chatRun'
import type { Engine } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'

export interface Choice {
  value: string | null
  label: string
  /** A plain line under the label in the menu: what the choice does, for someone who doesn't know the term. */
  hint?: string
}

/** A picker under the composer: the button's text and tooltip, the checked option (null = the default, where it is an option) and the menu. */
export interface ChoiceView {
  label: string
  title: string
  current: string | null
  options: Choice[]
}

const NEXT = ' Applies from the next message.'

const MODE_LABEL: Record<'auto' | ChatMode, string> = {
  auto: 'Auto',
  manual: 'Ask permissions',
  acceptEdits: 'Accept edits',
  plan: 'Plan mode'
}
const MODE_HINT: Record<Engine, Partial<Record<'auto' | ChatMode, string>>> = {
  local: { manual: 'Ask permissions: the agent asks before every edit and command.' },
  claude: {
    auto: 'Auto: Claude Code decides which steps need your approval.',
    manual: 'Ask permissions: the agent asks before every edit and command.',
    acceptEdits: 'Accept edits: file edits run without asking; commands still ask.',
    plan: 'Plan mode: the agent reads and plans, and changes nothing until you approve its plan. Approving the plan switches the chat back to Auto.'
  },
  codex: {
    auto: 'Auto: Codex runs what its reviewer finds safe and asks about the rest.',
    manual: 'Ask permissions: Codex asks before anything it does not know to be safe.',
    plan: 'Plan mode: Codex reads and plans in a read-only sandbox, and changes nothing until you approve its plan. Approving the plan switches the chat back to Auto.'
  },
  agy: {
    auto: 'Auto (Turbo): when the server runs Auto, Antigravity auto-approves edits and commands without asking, except explicit Antigravity deny rules.',
    manual: "Ask permissions: Antigravity asks before edits and commands according to Antigravity's own settings.",
    acceptEdits: 'Accept edits: file edits run without asking; commands still ask per Antigravity settings.',
    plan: 'Plan mode: Antigravity plans first before making changes.'
  },
  ollama: {
    manual: 'Local Ollama: runs locally with built-in file and shell tools in this workspace.'
  },
  grok: {
    manual: "Ask permissions: Grok asks before edits and commands according to Grok's own settings.",
    plan: 'Plan mode: Grok reads and plans, and waits for you to approve its plan before it starts. Approving the plan switches the chat back to Ask permissions.'
  },
  acp: {
    manual:
      'Ask permissions: the agent is put in its own ask-first mode (default) when it has one, and every call it asks about gets a card. Its own settings decide which calls ask.'
  },
  'ag-ui': {
    manual: 'Ask permissions: the remote server decides what runs. A card shows only for an interrupt the server describes.'
  }
}

// One plain line per mode, under its name in the menu: the names are Claude Code's own, kept for people who know them.
const MODE_LINE: Record<Engine, Partial<Record<'auto' | ChatMode, string>>> = {
  local: { manual: 'Ask permissions: the agent asks before every edit and command.' },
  claude: {
    auto: 'Asks before risky steps',
    manual: 'Asks before every edit and command',
    acceptEdits: 'Edits files freely, asks before commands',
    plan: 'Plans first, changes nothing until you approve'
  },
  codex: {
    auto: 'Runs what looks safe, asks about the rest',
    manual: 'Asks before anything not known to be safe',
    plan: 'Plans first, changes nothing until you approve'
  },
  agy: {
    auto: 'Turbo mode (when server runs Auto): auto-approves edits and commands',
    manual: "Asks before edits and commands per Antigravity's settings",
    acceptEdits: 'Edits files freely, asks before commands',
    plan: 'Plans first before making changes'
  },
  ollama: {},
  grok: { manual: "Asks before edits and commands per Grok's settings", plan: 'Plans first, then waits for you to approve' },
  acp: { manual: "Runs in ask-first mode; the agent's settings decide what asks" },
  'ag-ui': { manual: 'The remote server decides which steps ask' }
}

// A chat Continue on… moved to Antigravity runs its reviewed auto mode, never Turbo (agyTurnMode, backend).
const MOVED_AGY_AUTO = {
  hint: 'Auto: when the server runs Auto, Antigravity runs edits and the commands its reviewer finds safe, and asks about the rest.',
  line: 'Runs edits and safe commands, asks about the rest'
}

// Whether the picker offers Auto (the server's mode). ZumiBot has no classifier for an ACP agent and puts it in its own
// asking mode where it has one, so its turns all run as Ask permissions, and that is the one choice shown. A remote agent's
// server decides what runs; ZumiBot only shows the interrupts it describes, so Auto would promise a choice it can't make.
const AUTO_OFFERED: Record<Engine, boolean> = {
  local: false,
  claude: true,
  codex: true,
  agy: true,
  ollama: false,
  grok: false,
  acp: false,
  'ag-ui': false
}

/**
 * The permission mode picker of a single chat or the new-chat screen. A mode the engine can't run reads as Auto, as the server
 * runs it; on an engine without Auto it reads as Ask permissions, its only choice.
 */
export function modePicker(engine: Engine, chat: { permissionMode?: ChatMode; engine?: ChatMeta['engine'] }): ChoiceView {
  const auto = AUTO_OFFERED[engine]
  const current = engineChatMode(engine, chat) ?? (auto ? null : 'manual')
  const key = current ?? 'auto'
  const moved = engine === 'agy' && chat.engine !== undefined
  const line = moved ? { ...MODE_LINE.agy, auto: MOVED_AGY_AUTO.line } : MODE_LINE[engine]
  const title = moved && key === 'auto' ? MOVED_AGY_AUTO.hint : (MODE_HINT[engine][key] ?? '')
  const fitting = CHAT_MODES.filter((m) => modeFits(engine, m)).map((m) => ({ value: m, label: MODE_LABEL[m], hint: line[m] }))
  const options = auto ? [{ value: null, label: MODE_LABEL.auto, hint: line.auto }, ...fitting] : fitting
  return {
    label: MODE_LABEL[key],
    // A single choice has nothing to apply.
    title: title + (options.length > 1 ? NEXT : ''),
    current,
    options
  }
}

const EFFORT_LABEL: Record<Effort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
// One plain line per level, under its name in the menu: more thinking is slower and uses more of the plan.
const EFFORT_LINE: Record<Effort, string> = {
  low: 'Quick answers, the least thinking',
  medium: 'Balanced, the usual pick',
  high: 'Thinks more, a little slower',
  xhigh: 'Thinks a lot, slower, uses more of your plan',
  max: 'Thinks as long as it needs, slowest, uses the most'
}

/**
 * The effort picker of a single chat or the new-chat screen; null for engines with no effort control (chatRun.ts).
 * An ACP chat shows one only for the thought levels its last session advertised (`offered`).
 */
export function effortPicker(engine: Engine, chat: { effort?: Effort }, offered?: readonly string[]): ChoiceView | null {
  const all = engineEfforts(engine)
  const levels = engine === 'acp' ? all.filter((e) => (offered ?? []).includes(e)) : all
  if (levels.length === 0) return null
  const wanted = engineChatEffort(engine, chat) ?? DEFAULT_EFFORT
  const current = levels.includes(wanted) ? wanted : levels[0]
  return {
    label: `${EFFORT_LABEL[current]} effort`,
    title: `How much the agent thinks before it answers: more is slower and costs more. ${EFFORT_LABEL[DEFAULT_EFFORT]} by default.` + NEXT,
    current,
    options: levels.map((e) => ({ value: e, label: EFFORT_LABEL[e], hint: EFFORT_LINE[e] }))
  }
}

// The phone's chip has room for a word per setting; its menu names each in full under its own heading.
const MODE_SHORT: Record<string, string> = { manual: 'Ask', plan: 'Plan' }

/**
 * The phone's one chip for the model, mode and effort pickers, so the row under the composer stays on one line: the
 * model (an agent's default by the model's own name), the mode in a word, and the effort's level once it is not the default.
 */
export function runSummary(model: { label: string } | null, mode: ChoiceView | null, effort: ChoiceView | null): string {
  const level =
    effort?.current != null && effort.current !== DEFAULT_EFFORT ? effort.options.find((o) => o.value === effort.current)?.label : undefined
  const parts = [model?.label.replace(/^Default \((.+)\)$/, '$1'), mode && (MODE_SHORT[mode.current ?? ''] ?? mode.label), level]
  return parts.filter((p): p is string => typeof p === 'string' && p !== '').join(' · ')
}

/**
 * How the combined Options menu lays itself out: side-by-side columns only when a wide screen has 2+ groups, and the
 * search bar only when there is more than one option to filter.
 */
export function runMenuLayout(
  narrow: boolean,
  groupCount: number,
  optionCount: number
): { wide: boolean; cols: number; searchable: boolean } {
  const wide = !narrow && groupCount > 1
  return { wide, cols: wide ? groupCount : 1, searchable: optionCount > 1 }
}
