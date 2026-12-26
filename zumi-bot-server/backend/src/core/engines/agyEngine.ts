import { ACP_TEXT } from '@zumibot/shared/acp'
import { modelFits } from '@zumibot/shared/chatModel'
import type { Effort, RunMode } from '@zumibot/shared/chatRun'
import { AGY_REFUSALS, type EngineCaps } from '@zumibot/shared/engine'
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

/** A `RunMode` as Antigravity runs it: every mode as is (Auto is ask-first, see `agyAcpMode`). */
export type AgyRunMode = RunMode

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

/** `agy acp` argv with `--add-dir` flags. Never `--dangerously-skip-permissions`: in Auto, ZumiBot judges each request (autoJudge.ts). */
export function agyArgs(addDirs?: readonly string[], _permissionMode?: AgyRunMode): string[] {
  const args = ['acp']
  for (const dir of addDirs ?? []) {
    if (dir) args.push('--add-dir', dir)
  }
  return args
}

/** A run's mode as the `agy acp` session mode id. Auto is the ask-first `default`: agy's own `auto` runs `rm` and `git push` unasked. */
export function agyAcpMode(permissionMode?: AgyRunMode): string {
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
