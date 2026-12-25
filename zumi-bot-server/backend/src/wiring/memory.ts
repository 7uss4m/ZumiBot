import { capNote, effectiveLimit } from '@zumibot/shared/memory'
import type { AgentStore } from '../core/agents/agentStore'
import { serveMemoryIpc } from '../core/memory/memoryIpc'
import { memorySystem } from '../core/memory/memoryPrompt'
import { MemoryStore, isAutoMemoryOff, memoryRoot } from '../core/memory/memoryStore'
import { MemoryToolService } from '../core/memory/memoryToolService'
import { MemoryTurns } from '../core/memory/memoryTurns'
import { trashPath } from '../core/trash'
import type { WiringContext } from './context'

/** Agents' memory (docs/architecture/agents.md): the store, which turns are writing it, the note a run gets and the tools' socket. */
export async function wireMemory(
  ctx: Pick<WiringContext, 'home' | 'claudeDir' | 'broadcast' | 'undo' | 'bridgeHttp'>,
  needs: { agents: Pick<AgentStore, 'list'> }
) {
  const memoryStore = new MemoryStore({
    root: memoryRoot(),
    trash: (p) => trashPath(p, ctx.home, () => new Date()),
    log: (l) => console.error(l)
  })
  const memoryTurns = new MemoryTurns({ store: memoryStore, log: (l) => console.error(l) })
  const memoryChanged = (agent: string): void => ctx.broadcast({ event: 'memory:changed', payload: { agent } })
  const autoMemoryOff = (): Promise<boolean> => isAutoMemoryOff(process.env, ctx.claudeDir)
  // The agent's limit while its memory is on; null while it is off. Read fresh, so turning it off stops a running turn's next call.
  const limitOf = async (agent: string): Promise<number | null> => {
    const summary = (await needs.agents.list()).find((a) => a.name === agent)
    return summary?.memory !== 'user' || (await autoMemoryOff()) ? null : effectiveLimit(summary.memoryLimit)
  }
  // The memory note a side run adds, as a main run's begin() builds it.
  const memoryNote = async (agent: string): Promise<string> => {
    const limit = await limitOf(agent)
    return limit === null ? '' : capNote(await memoryStore.count(agent), limit)
  }
  // What a side run of an engine with no memory of its own reads: the index, with no tools.
  const memorySideSystem = async (agent: string): Promise<string> =>
    (await limitOf(agent)) === null ? '' : memorySystem(await memoryStore.index(agent), '', false)
  const memoryIpc = await serveMemoryIpc({ service: new MemoryToolService({ store: memoryStore, limitOf }), http: ctx.bridgeHttp })
  ctx.undo.push('memoryIpc', () => memoryIpc.close())
  return { memoryStore, memoryTurns, memoryChanged, autoMemoryOff, memoryNote, memorySideSystem, memoryIpc }
}
