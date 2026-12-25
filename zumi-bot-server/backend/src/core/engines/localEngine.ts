import type { EngineCaps } from '@zumibot/shared/engine'
import { LOCAL_TEXT, contextRefusal, type LocalTools } from '@zumibot/shared/localModels'
import { buildArgs, type RunOptions } from '../chat/claudeRunner'
import type { UserContent } from '../chat/controlProtocol'
import type { ResultEvent, RunEvent } from '../chat/streamParser'
import { localArgs, localRunEnv, localSettings, writeRunFiles, type LocalLaunch } from '../local/localArgs'
import type { LocalRelay, startLocalRelay } from '../local/localRelay'
import type { LocalServer } from '../local/localServer'
import { claudeResume, type ClaudeTurnConfig } from './claudeEngine'
import type { EngineAdapter, RunHandle, RunOutcome } from './engine'

export interface LocalTurnConfig extends ClaudeTurnConfig {
  agent: LocalLaunch['agent']
  tools: LocalTools
  /** The agent file's `localContext:`, for a server that does not say what window a model has. */
  contextOverride: number | null
}

export interface LocalEngineDeps {
  caps(): EngineCaps
  locate(): Promise<string | null>
  ready: LocalServer['ready']
  relay: typeof startLocalRelay
  /** Whether this claude has the flags that keep the user's own setup out (localFlags.ts). */
  supports(bin: string): Promise<boolean>
  baseEnv(): NodeJS.ProcessEnv
  /** Must hand `env` to the CLI exactly as given: anything merged under it could bring a hosted provider back. */
  run(o: RunOptions): RunHandle
}

// The tokens stay for Usage. The price goes: the CLI has one for a model it doesn't know, as if it were one of Anthropic's.
const ownResult = (e: ResultEvent, model: string, context: number): ResultEvent => ({
  ...e,
  windows: { [model]: context },
  cost: e.cost && {
    totalUsd: 0,
    models: Object.fromEntries(Object.entries(e.cost.models).map(([name, m]) => [name, { ...m, costUsd: null }]))
  }
})

/** What the chat sees of the run: no price, and none of the CLI's own error text. */
function shown(e: RunEvent, model: string, context: number): RunEvent | null {
  if (e.kind === 'result') return ownResult(e, model, context)
  return e.kind === 'spend' || (e.kind === 'assistantText' && e.synthetic) ? null : e
}

/** The Claude CLI on a model of this machine (docs/architecture/local-models.md). It never falls back to a normal Claude run. */
export function localEngine(d: LocalEngineDeps): EngineAdapter<LocalTurnConfig> {
  return {
    engine: 'local',
    caps: () => d.caps(),
    locate: () => d.locate(),
    start: (turn, config) => {
      const { agent, tools, contextOverride, ...claude } = config
      const model = claude.model ?? ''
      const stopping = new AbortController()
      const waiting: { content: UserContent; uuid: string }[] = []
      let handle: RunHandle | null = null
      let over = false
      const ended = (o: Partial<RunOutcome>): RunOutcome => ({
        exitCode: null,
        signal: null,
        stderr: '',
        spawnError: null,
        result: null,
        stopped: stopping.signal.aborted,
        ...o
      })

      const run = async (): Promise<RunOutcome> => {
        if (model === '') return ended({ spawnError: LOCAL_TEXT.needsModel })
        if (!(await d.supports(turn.bin))) return ended({ spawnError: LOCAL_TEXT.oldCli })
        if (stopping.signal.aborted) return ended({})
        // Before each run, so a server restarted with a smaller window is noticed.
        const server = await d.ready(model, stopping.signal)
        if (stopping.signal.aborted) return ended({})
        if (!server.ok) return ended({ spawnError: server.error })
        const context = server.context ?? contextOverride
        const small = contextRefusal(context, tools)
        if (small !== null || context === null) return ended({ spawnError: small ?? LOCAL_TEXT.unknownContext })
        let relay: LocalRelay | null = null
        let files: Awaited<ReturnType<typeof writeRunFiles>> | null = null
        try {
          relay = await d.relay({ address: server.address, token: server.token })
          const launch: LocalLaunch = { address: relay.address, secret: relay.secret, model, context, tools, agent }
          const args = buildArgs({ ...claude, agentName: agent.name, ...claudeResume(turn.start) })
          files = await writeRunFiles(launch, localSettings(args, launch))
          if (stopping.signal.aborted) return ended({})
          handle = d.run({
            bin: turn.bin,
            args: localArgs(args, launch, files),
            cwd: turn.cwd,
            stdin: turn.action.prompt,
            ...(turn.action.promptUuid !== undefined ? { stdinUuid: turn.action.promptUuid } : {}),
            env: localRunEnv({ ...d.baseEnv(), ...turn.env }, launch),
            ...(turn.action.kind === 'turn' ? { thoughtNudges: 1 } : {}),
            privacy: 'private-local',
            onEvent: (e) => {
              const own = shown(e, model, context)
              if (own) turn.onEvent(own)
            }
          })
          for (const s of waiting.splice(0)) handle.steer?.(s.content, s.uuid)
          const outcome = await handle.done
          const result = outcome.result && ownResult(outcome.result, model, context)
          const failed = !outcome.stopped && outcome.spawnError === null && (result === null || result.isError)
          const why = failed ? relay.failure() : null
          return {
            ...outcome,
            result,
            ...(why === null ? {} : { spawnError: why === 'unreachable' ? LOCAL_TEXT.unreachable : LOCAL_TEXT.failed })
          }
        } finally {
          over = true
          await Promise.allSettled([relay?.close(), files?.remove()])
        }
      }

      const done = run()
        // The code only: a file error names a temp path, and a server error could quote the chat.
        .catch((err: unknown) => {
          const code = (err as { code?: unknown } | null)?.code
          console.error('local run failed:', typeof code === 'string' ? code : 'error')
          return ended({ spawnError: LOCAL_TEXT.failed })
        })
        .finally(() => {
          over = true
        })
      return {
        done,
        send: (message) => !over && handle !== null && handle.send(message),
        steer: (content, uuid) => {
          if (over || stopping.signal.aborted) return false
          if (handle) return handle.steer?.(content, uuid) ?? false
          waiting.push({ content, uuid })
          return true
        },
        stop: () => {
          if (over) return
          stopping.abort()
          handle?.stop()
        }
      }
    }
  }
}
