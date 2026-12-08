import { modelFits } from '@zumibot/shared/chatModel'
import type { EngineCaps } from '@zumibot/shared/engine'
import type { OllamaRunOptions } from '../ollama/ollamaRunner'
import type { EngineAdapter, RunHandle } from './engine'

/** Normalize an Ollama model pick: blank, `inherit`, or a non-fitting model becomes undefined. */
export function ollamaModel(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || !modelFits('ollama', trimmed)) return undefined
  return trimmed
}

export interface OllamaTurnConfig {
  model: string
  systemPrompt: string
}

export interface OllamaEngineDeps {
  caps(): EngineCaps
  url(): string
  dataDir: string
  locate(): Promise<string | null>
  run(o: OllamaRunOptions): RunHandle
}

export type OllamaEngine = EngineAdapter<OllamaTurnConfig>

/** Native local Ollama engine: streaming `/api/chat` with multi-step file & shell tool calling. */
export function ollamaEngine(d: OllamaEngineDeps): OllamaEngine {
  return {
    engine: 'ollama',
    caps: () => d.caps(),
    locate: () => d.locate(),
    start: (turn, config) => {
      if (turn.action.kind === 'compact') throw new Error('Ollama agents cannot compact a session')
      if (turn.start.kind === 'fork') throw new Error('Ollama agents cannot fork a session at a point')
      return d.run({
        url: d.url(),
        dataDir: d.dataDir,
        cwd: turn.cwd,
        env: turn.env ?? process.env,
        model: config.model,
        systemPrompt: config.systemPrompt,
        prompt: turn.action.prompt,
        sessionId: turn.start.kind === 'resume' ? turn.start.sessionId : null,
        onEvent: turn.onEvent
      })
    }
  }
}
