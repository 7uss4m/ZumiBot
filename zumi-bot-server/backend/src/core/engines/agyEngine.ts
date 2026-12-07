import { modelFits } from '@zumibot/shared/chatModel'
import { AGY_REFUSALS, type EngineCaps } from '@zumibot/shared/engine'
import type { AcpRunOptions, AcpStart } from '../acp/acpRunner'
import type { EngineAdapter, RunHandle, TurnStart } from './engine'

/** Normalize an Antigravity model pick: blank, `inherit`, or a non-fitting model becomes undefined (CLI default). */
export function agyModel(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || !modelFits('agy', trimmed)) return undefined
  return trimmed
}

/** An Antigravity (`agy`) run's own configuration: optional model, extra workspace dirs, instructions, and request tag. */
export interface AgyTurnConfig {
  model?: string
  addDirs?: string[]
  systemPrompt: string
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

/** Build `agy acp` argv with optional `--add-dir` flags. */
export function agyArgs(addDirs?: readonly string[]): string[] {
  const args = ['acp']
  for (const dir of addDirs ?? []) {
    if (dir) args.push('--add-dir', dir)
  }
  return args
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
        args: agyArgs(config.addDirs),
        cwd: turn.cwd,
        env: turn.env ?? process.env,
        start: agyStartOf(turn.start),
        prompt: turn.action.prompt,
        systemPrompt: config.systemPrompt,
        requestTag: config.requestTag,
        ...(config.model ? { model: config.model } : {}),
        signedOutText: AGY_REFUSALS.signedOut,
        modelFailedText: AGY_REFUSALS.modelFailed,
        onEvent: turn.onEvent
      })
    }
  }
}
