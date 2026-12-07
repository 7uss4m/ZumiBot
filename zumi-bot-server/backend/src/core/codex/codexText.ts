import { randomUUID } from 'node:crypto'
import { denyResponse, errorResponse, UNKNOWN_REQUEST_ERROR } from '../chat/controlProtocol'
import type { RunEvent } from '../chat/streamParser'
import type { RunHandle } from '../engines/engine'
import type { RunCost } from '../usage/runCost'
import { CODEX_SIDE_DENY_HOOK } from './codexHooks'
import type { CodexRunOptions } from './codexRunner'

export interface CodexTextOptions {
  bin: string
  cwd: string
  /** Sent as the thread's `baseInstructions`. */
  system: string
  prompt: string
  signal: AbortSignal
  run(o: CodexRunOptions): RunHandle
  onCost?(cost: RunCost, id: string | null): void
}

const NO_TOOLS = 'No tools while writing a summary'

/**
 * One bare Codex answer, as `claude -p --tools ''` gives one: a new ephemeral thread, read-only, untrusted, every tool call
 * blocked by the side runs' deny hook and declined here too, so the run never acts. Resolves with the reply's text, null on any
 * failure; rejects only on `signal`. Continue on Codex writes its handoff this way, since Claude may be at its usage limit.
 */
export function codexText(o: CodexTextOptions): Promise<string | null> {
  return new Promise((resolve, reject) => {
    let done = false
    let handle: RunHandle | null = null
    const end = (text: string | null, err?: Error): void => {
      if (done) return
      done = true
      o.signal.removeEventListener('abort', onAbort)
      if (err) reject(err)
      else resolve(text)
    }
    const onAbort = (): void => {
      handle?.stop()
      end(null, new Error('aborted'))
    }
    if (o.signal.aborted) return end(null, new Error('aborted'))
    o.signal.addEventListener('abort', onAbort)
    // Hooks codex did not trust end the run before any thread: once more with trust asked afresh, then without the hook, where
    // the read-only sandbox, `untrusted` and the declines below still stand (as a side answer does).
    const begin = (guard: 'cached' | 'fresh' | 'none'): void => {
      const texts: string[] = []
      let result: string | null = null
      const onEvent = (e: RunEvent): void => {
        switch (e.kind) {
          case 'assistantText':
            texts.push(e.text)
            break
          case 'permissionRequest':
            handle?.send(denyResponse(e.requestId, NO_TOOLS))
            break
          case 'controlUnknown':
            if (e.requestId !== null) handle?.send(errorResponse(e.requestId, UNKNOWN_REQUEST_ERROR))
            break
          case 'result':
            if (e.cost) o.onCost?.(e.cost, e.uuid)
            if (!e.isError) result = texts.join('\n\n').trim() || null
            break
        }
      }
      try {
        handle = o.run({
          bin: o.bin,
          cwd: o.cwd,
          start: { kind: 'new' },
          action: { kind: 'turn', prompt: o.prompt },
          thread: {
            cwd: o.cwd,
            permissionMode: 'manual',
            sandbox: 'read-only',
            baseInstructions: o.system,
            mcpServers: [],
            ...(guard !== 'none' ? { hooks: [CODEX_SIDE_DENY_HOOK] } : {})
          },
          ...(guard !== 'none' ? { hookTrustEnv: {} } : {}),
          ...(guard === 'fresh' ? { freshHookTrust: true } : {}),
          requestTag: randomUUID(),
          questions: false,
          onEvent
        })
      } catch {
        return end(null)
      }
      void handle.done.then(
        (outcome) => {
          if (done) return
          if (outcome.hooksUntrusted && !outcome.stopped && guard !== 'none') return begin(guard === 'cached' ? 'fresh' : 'none')
          end(outcome.stopped || outcome.spawnError ? null : result)
        },
        () => end(null)
      )
    }
    begin('cached')
  })
}
