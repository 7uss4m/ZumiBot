import type { Engine } from './engine'

/**
 * A single chat's own permission mode (`--permission-mode`). Absent runs the server's (Auto). Never `auto` itself, so the
 * server's mode (the e2e's `manual`) stays the default, and never a mode that skips approvals (`bypassPermissions`, `dontAsk`).
 */
export const CHAT_MODES = ['manual', 'acceptEdits', 'plan'] as const
export type ChatMode = (typeof CHAT_MODES)[number]

/** The Claude CLI's `--effort` levels, lowest first. */
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]
/** Antigravity's supported reasoning effort levels (`low`..`xhigh`), lowest first. */
export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const
/** A chat with no effort of its own runs at this one on engines with effort. The chat never stores it, so absent and Medium read the same. */
export const DEFAULT_EFFORT: Effort = 'medium'

export const isChatMode = (v: unknown): v is ChatMode => typeof v === 'string' && (CHAT_MODES as readonly string[]).includes(v)
export const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v)

/** The server-wide mode every turn runs in unless its chat has its own. */
export type ServerMode = 'auto' | 'manual'
/** The mode one `claude` process starts in. */
export type RunMode = ServerMode | ChatMode

const EMPTY_EFFORTS: readonly Effort[] = []

/**
 * Effort levels supported by `engine`, lowest first; empty when the engine has no effort control.
 * ACP can store any of these, but the picker and the turn use them only when the session advertises a `thought_level` option.
 */
export function engineEfforts(engine: Engine): readonly Effort[] {
  if (engine === 'claude' || engine === 'acp') return EFFORTS
  if (engine === 'agy') return AGY_EFFORTS
  return EMPTY_EFFORTS
}

/** Claude and Antigravity run all chat modes; Codex and Grok run Ask and Plan (no accept-edits mode); others (ACP, AG-UI, Local) only Ask (`manual`). */
export const modeFits = (engine: Engine, mode: ChatMode): boolean =>
  engine === 'claude' || engine === 'agy' || mode === 'manual' || ((engine === 'codex' || engine === 'grok') && mode === 'plan')

/** Whether `engine` supports `effort`. */
export const effortFits = (engine: Engine, effort: Effort): boolean => engineEfforts(engine).includes(effort)

/** The chat's mode as a turn on this engine takes it; undefined runs the server's. One set while the agent ran on another engine is ignored. */
export function engineChatMode(engine: Engine, chat: { permissionMode?: ChatMode }): ChatMode | undefined {
  const m = chat.permissionMode
  return m !== undefined && modeFits(engine, m) ? m : undefined
}

/** The chat's effort as a turn on this engine takes it: its own if it fits, else Medium when supported; undefined when the engine has no effort. */
export function engineChatEffort(engine: Engine, chat: { effort?: Effort }): Effort | undefined {
  if (chat.effort !== undefined && effortFits(engine, chat.effort)) return chat.effort
  return effortFits(engine, DEFAULT_EFFORT) ? DEFAULT_EFFORT : undefined
}

/** The mode a turn's process starts in: the chat's own, else the server's. */
export const runMode = (server: ServerMode, chat: ChatMode | undefined): RunMode => chat ?? server
