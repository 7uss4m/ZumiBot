import { ACP_TEXT } from '@zumibot/shared/acp'
import { modelFits } from '@zumibot/shared/chatModel'
import type { RunMode } from '@zumibot/shared/chatRun'
import { GROK_REFUSALS, type EngineCaps } from '@zumibot/shared/engine'
import type { AcpHookGuard, AcpRunOptions, AcpStart } from '../acp/acpRunner'
import { compactSummaryPrompt } from '../chat/seedPrompt'
import type { McpServerSpec } from '../ipc/mcpSpec'
import type { EngineAdapter, RunHandle, TurnStart } from './engine'

/** Normalize a Grok model pick: blank, `inherit`, or a non-fitting model becomes undefined (CLI default). */
export function grokModel(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || !modelFits('grok', trimmed)) return undefined
  return trimmed
}

/**
 * A Claude agent's file `model:` as Grok takes it, in a chat Continue on… moved here: as `grokModel`, and never a Claude name
 * (`claude-…`), which the picker labels Default model (listPicker). A native Grok agent's file model and a model picked by hand
 * from Grok's own list are `grokModel`'s alone.
 */
export function grokFileModel(raw: string | null | undefined): string | undefined {
  const m = grokModel(raw)
  return m !== undefined && m.toLowerCase().startsWith('claude') ? undefined : m
}

/** A Grok Build run's own configuration. No effort (ignored by `grok agent stdio`) and no extra dirs (no such flag). */
export interface GrokTurnConfig {
  model?: string
  costBaseline?: AcpRunOptions['costBaseline']
  permissionMode?: RunMode
  systemPrompt: string
  mcpServers?: McpServerSpec[]
  remoteMcpServers?: AcpRunOptions['remoteMcpServers']
  requestTag: string
  /** The run's guard hook (grokGuard.ts): the vault's on a turn, the one that blocks every tool on a Compact. */
  guard?: AcpHookGuard
}

/** A `TurnStart` as `grok agent stdio` takes it; a fork at a point is a caller bug, refused before anything runs. */
export function grokStartOf(start: TurnStart): AcpStart {
  if (start.kind === 'new') return { kind: 'new' }
  if (start.kind === 'resume') return { kind: 'resume', sessionId: start.sessionId }
  throw new Error('Grok agents cannot fork a session at a point')
}

/**
 * Fixed argv: never an always-approve flag, never `--no-auto-update` (`grok agent` rejects it). The top-level
 * `--permission-mode default` pins the session's start mode so `[ui] permission_mode = always-approve` in the user's
 * `~/.grok/config.toml` cannot skip approval cards; Plan is still set over ACP (the probe showed the flag does not block it).
 */
export function grokArgs(): string[] {
  return ['--permission-mode', 'default', 'agent', 'stdio']
}

/** Only `plan` has its own ACP mode; `auto`/`acceptEdits`/`manual` all run as `default` so nothing is auto-approved. */
export function grokAcpMode(permissionMode?: RunMode): 'default' | 'plan' {
  return permissionMode === 'plan' ? 'plan' : 'default'
}

export interface GrokEngineDeps {
  caps(): EngineCaps
  locate(): Promise<string | null>
  run(o: AcpRunOptions): RunHandle
}

export type GrokEngine = EngineAdapter<GrokTurnConfig>

/** The native Grok Build engine: one `grok agent stdio` process per attempt over ACP. */
export function grokEngine(d: GrokEngineDeps): GrokEngine {
  return {
    engine: 'grok',
    caps: () => d.caps(),
    locate: () => d.locate(),
    start: (turn, config) => {
      // A summary turn has `/btw`'s guard: a confirmed plan or read-only mode, no bridges, every permission rejected.
      const compact = turn.action.kind === 'compact'
      return d.run({
        engine: 'grok',
        bin: turn.bin,
        args: grokArgs(),
        cwd: turn.cwd,
        env: turn.env ?? process.env,
        start: grokStartOf(turn.start),
        prompt: compact ? compactSummaryPrompt(turn.action.prompt) : turn.action.prompt,
        systemPrompt: config.systemPrompt,
        ...(!compact && config.mcpServers ? { mcpServers: config.mcpServers } : {}),
        ...(!compact && config.remoteMcpServers?.length ? { remoteMcpServers: config.remoteMcpServers } : {}),
        requestTag: config.requestTag,
        ...(config.model ? { model: config.model } : {}),
        ...(compact
          ? { readOnly: true, requireNonWritingMode: true, autoWriteModeText: ACP_TEXT.compactAutoMode }
          : { mode: grokAcpMode(config.permissionMode), planRequests: true, ...(d.caps().dispatch ? { subagents: true as const } : {}) }),
        ...(config.guard ? { hookGuard: config.guard } : {}),
        signedOutText: GROK_REFUSALS.signedOut,
        modelFailedText: GROK_REFUSALS.modelFailed,
        ...(config.costBaseline ? { costBaseline: config.costBaseline } : {}),
        onEvent: turn.onEvent
      })
    }
  }
}
