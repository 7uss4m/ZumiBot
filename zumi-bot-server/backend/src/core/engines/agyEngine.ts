import { ACP_TEXT } from '@zumibot/shared/acp'
import { modelFits } from '@zumibot/shared/chatModel'
import type { Effort, RunMode } from '@zumibot/shared/chatRun'
import { AGY_REFUSALS, type EngineCaps } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'
import type { AcpRunOptions, AcpStart } from '../acp/acpRunner'
import { compactSummaryPrompt } from '../chat/seedPrompt'
import type { McpServerSpec } from '../ipc/mcpSpec'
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

/** A `RunMode` as Antigravity runs it. `reviewed` is its own `auto` session mode: safe commands run, risky ones still get a card. */
export type AgyRunMode = RunMode | 'reviewed'

/** An Antigravity (`agy`) run's own configuration: optional model, effort, permission mode, extra workspace dirs, instructions, and request tag. */
export interface AgyTurnConfig {
  model?: string
  costBaseline?: AcpRunOptions['costBaseline']
  effort?: Effort
  permissionMode?: AgyRunMode
  addDirs?: string[]
  systemPrompt: string
  mcpServers?: McpServerSpec[]
  remoteMcpServers?: AcpRunOptions['remoteMcpServers']
  requestTag: string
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
 * asks, card runs). A Claude agent's chat Continue on… moved here (`engine`) had Claude's Auto, with a classifier, and the button
 * never chose Turbo: it runs `reviewed`, Antigravity's own equivalent. A meta that could not be read (null) keeps Ask too. Other
 * modes pass through.
 */
export function agyTurnMode(
  mode: RunMode,
  meta: Pick<
    ChatMeta,
    'engine' | 'group' | 'workflow' | 'workflowTest' | 'autopilot' | 'asked' | 'task' | 'attempt' | 'cardComments'
  > | null
): AgyRunMode {
  if (mode !== 'auto') return mode
  const attended =
    meta !== null &&
    !meta.group &&
    !meta.workflow &&
    !meta.workflowTest &&
    !meta.autopilot &&
    !meta.asked &&
    !meta.task &&
    !meta.attempt &&
    !meta.cardComments
  if (!attended) return 'manual'
  return meta.engine === undefined ? 'auto' : 'reviewed'
}

/** Build `agy acp` argv with optional `--dangerously-skip-permissions` (Turbo) and `--add-dir` flags. */
export function agyArgs(addDirs?: readonly string[], permissionMode?: AgyRunMode): string[] {
  const args = ['acp']
  if (permissionMode === 'auto') args.push('--dangerously-skip-permissions')
  for (const dir of addDirs ?? []) {
    if (dir) args.push('--add-dir', dir)
  }
  return args
}

/**
 * Map a run's mode to the `agy acp` session mode id. Turbo (`auto`) uses `--dangerously-skip-permissions` + `default`; `reviewed` is
 * the CLI's `auto`. A CLI too old to offer `auto` is left in the mode its session starts in.
 */
export function agyAcpMode(permissionMode?: AgyRunMode): string {
  if (permissionMode === 'reviewed') return 'auto'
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
      // A summary turn has `/btw`'s guard: a confirmed plan or read-only mode, no bridges, every permission rejected.
      const compact = turn.action.kind === 'compact'
      return d.run({
        engine: 'agy',
        bin: turn.bin,
        args: agyArgs(compact ? undefined : config.addDirs, compact ? 'plan' : config.permissionMode),
        cwd: turn.cwd,
        env: turn.env ?? process.env,
        start: agyStartOf(turn.start),
        prompt: compact ? compactSummaryPrompt(turn.action.prompt) : turn.action.prompt,
        systemPrompt: config.systemPrompt,
        ...(!compact && config.mcpServers ? { mcpServers: config.mcpServers } : {}),
        ...(!compact && config.remoteMcpServers?.length ? { remoteMcpServers: config.remoteMcpServers } : {}),
        requestTag: config.requestTag,
        ...(config.model ? { model: config.model } : {}),
        ...(config.effort !== undefined ? { effort: config.effort } : {}),
        ...(compact
          ? { readOnly: true, requireNonWritingMode: true, autoWriteModeText: ACP_TEXT.compactAutoMode }
          : { mode: agyAcpMode(config.permissionMode) }),
        signedOutText: AGY_REFUSALS.signedOut,
        modelFailedText: AGY_REFUSALS.modelFailed,
        ...(config.costBaseline ? { costBaseline: config.costBaseline } : {}),
        onEvent: turn.onEvent
      })
    }
  }
}
