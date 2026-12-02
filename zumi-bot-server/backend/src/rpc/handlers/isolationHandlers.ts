import { engineOfAgent, isolationRefusal } from '@zumibot/shared/engine'
import type { AgentSummary } from '@zumibot/shared/types'
import { parseIsolation, type AgentIsolationView } from '@zumibot/shared/isolation'
import { str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type IsolationHandlerDeps = Pick<HandlerDeps, 'agents' | 'isolation'>

const isolationOf = (d: Pick<HandlerDeps, 'isolation'>): NonNullable<HandlerDeps['isolation']> => {
  if (!d.isolation) throw new Error('Isolation unavailable')
  return d.isolation
}

/** The isolation:* RPC methods: only these UI calls change an agent's isolation; no agent tool or bridge reaches them. */
export function createIsolationHandlers(d: IsolationHandlerDeps, ctx: Pick<HandlerContext, 'caps'>): AreaHandlers {
  const { agents } = d
  const { caps } = ctx
  // Agent Studio's Isolation reason: an engine without the `isolation` cap is offered neither level (an unknown agent is Claude's).
  const isolationRefused = (a: AgentSummary | undefined): string | null => {
    const engine = engineOfAgent(a)
    return caps(engine).isolation ? null : isolationRefusal(engine, null)
  }
  return {
    'isolation:status': async (fresh) => isolationOf(d).status(fresh === true),
    'isolation:get': async (agent) => {
      const name = str(agent, 'agent')
      if (name.length > 200) throw new TypeError('agent is too long')
      const a = (await agents.list()).find((x) => x.name === name)
      return { isolation: isolationOf(d).get(name), refused: isolationRefused(a) } satisfies AgentIsolationView
    },
    'isolation:set': async (agent, value) => {
      const name = str(agent, 'agent')
      if (name.length > 200) throw new TypeError('agent is too long')
      const iso = parseIsolation(value)
      const a = (await agents.list()).find((x) => x.name === name)
      if (!a) throw new Error(`No agent named ${name}`)
      // Codex, ACP and remote agents (no `isolation` cap): only Off saves.
      const engine = engineOfAgent(a)
      if (iso.level !== 'off' && !caps(engine).isolation) throw new Error(isolationRefusal(engine, iso.level))
      const svc = isolationOf(d)
      await svc.set(name, iso)
      return { isolation: svc.get(name), refused: isolationRefused(a) } satisfies AgentIsolationView
    }
  }
}
