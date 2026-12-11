import { modelFits } from '@zumibot/shared/chatModel'
import type { Effort, RunMode } from '@zumibot/shared/chatRun'
import { AGY_REFUSALS, type EngineCaps } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'
import type { AcpMcpServer, AcpRunOptions, AcpStart } from '../acp/acpRunner'
import type { EngineAdapter, RunHandle, TurnStart } from './engine'

/** Normalize an Antigravity model pick: blank, `inherit`, or a non-fitting model becomes undefined (CLI default). */
export function agyModel(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || !modelFits('agy', trimmed)) return undefined
  return trimmed
}

/**
 * A Claude agent's file `model:` as Antigravity takes it, in a chat Continue on… moved here: as `agyModel`, and never a Claude
 * name (`claude-…`), which the picker labels Default model (listPicker). A native Antigravity agent's file model, and a model
 * picked by hand from Antigravity's own list, are `agyModel`'s alone (Antigravity hosts some Claude models).
 */
export function agyFileModel(raw: string | null | undefined): string | undefined {
  const m = agyModel(raw)
  return m !== undefined && m.toLowerCase().startsWith('claude') ? undefined : m
}

/** An Antigravity (`agy`) run's own configuration: optional model, effort, permission mode, extra workspace dirs, instructions, and request tag. */
export interface AgyTurnConfig {
  model?: string
  effort?: Effort
  permissionMode?: RunMode
  addDirs?: string[]
  systemPrompt: string
  requestTag: string
  /** ZumiBot's bridges for the session (to-dos, vault list, ask, browser, …), as ACP stdio servers. */
  mcpServers?: AcpMcpServer[]
}

/**
 * A `TurnStart` as `agy acp` takes it. ACP v1 has no fork at a message point, so `rewind` is off and a fork never
 * reaches here; one that does is a caller bug, refused before anything runs (the caller reseeds instead).
 */
export function agyStartOf(start: TurnStart): AcpStart {
  if (start.kind === 'new') return { kind: 'new' }
  if (start.kind === 'resume') return { kind: 'resume', sessionId: start.sessionId }
  throw new Error('Antigravity agents cannot fork a session at a point')
}

/**
 * The mode an Antigravity turn runs in, given the run's mode and its chat's meta. Auto is Turbo (`--dangerously-skip-permissions`),
 * which has no classifier behind it, so it stays Ask (`manual`) for every turn no one watches (rooms, workflows, autopilot, agent
 * asks, card runs) and for a Claude agent's chat Continue on… moved here (`engine`): that chat's Auto was Claude's, with a
 * classifier, and the button never chose Turbo. A meta that could not be read (null) keeps Ask too. Other modes pass through.
 */
export function agyTurnMode(
  mode: RunMode,
  meta: Pick<
    ChatMeta,
    'engine' | 'group' | 'workflow' | 'workflowTest' | 'autopilot' | 'asked' | 'task' | 'attempt' | 'cardComments'
  > | null
): RunMode {
  if (mode !== 'auto') return mode
  const attendedNative =
    meta !== null &&
    meta.engine === undefined &&
    !meta.group &&
    !meta.workflow &&
    !meta.workflowTest &&
    !meta.autopilot &&
    !meta.asked &&
    !meta.task &&
    !meta.attempt &&
    !meta.cardComments
  return attendedNative ? 'auto' : 'manual'
}

/** Build `agy acp` argv with optional `--dangerously-skip-permissions` (Turbo) and `--add-dir` flags. */
export function agyArgs(addDirs?: readonly string[], permissionMode?: RunMode): string[] {
  const args = ['acp']
  if (permissionMode === 'auto') args.push('--dangerously-skip-permissions')
  for (const dir of addDirs ?? []) {
    if (dir) args.push('--add-dir', dir)
  }
  return args
}

/** Map ZumiBot's `RunMode` to the `agy acp` session mode id. Turbo (`auto`) uses `--dangerously-skip-permissions` + `default`. */
export function agyAcpMode(permissionMode?: RunMode): string {
  if (permissionMode === 'acceptEdits') return 'accept-edits'
  if (permissionMode === 'plan') return 'plan'
  return 'default'
}

export interface AgyEngineDeps {
  caps(): EngineCaps
  locate(): Promise<string | null>
  run(o: AcpRunOptions): RunHandle
}

export type AgyEngine = EngineAdapter<AgyTurnConfig>

/** The native Antigravity CLI engine: one `agy acp` process per attempt over stdio JSON-RPC. */
export function agyEngine(d: AgyEngineDeps): AgyEngine {
  return {
    engine: 'agy',
    caps: () => d.caps(),
    locate: () => d.locate(),
    start: (turn, config) => {
      if (turn.action.kind === 'compact') throw new Error('Antigravity agents cannot compact a session')
      return d.run({
        bin: turn.bin,
        args: agyArgs(config.addDirs, config.permissionMode),
        cwd: turn.cwd,
        env: turn.env ?? process.env,
        start: agyStartOf(turn.start),
        prompt: turn.action.prompt,
        systemPrompt: config.systemPrompt,
        requestTag: config.requestTag,
        ...(config.model ? { model: config.model } : {}),
        ...(config.effort !== undefined ? { effort: config.effort } : {}),
        ...(config.mcpServers?.length ? { mcpServers: config.mcpServers } : {}),
        mode: agyAcpMode(config.permissionMode),
        signedOutText: AGY_REFUSALS.signedOut,
        modelFailedText: AGY_REFUSALS.modelFailed,
        onEvent: turn.onEvent
      })
    }
  }
}
