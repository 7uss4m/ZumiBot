import { capNote, effectiveLimit } from '@zumibot/shared/memory'
import type { AgentStore } from '../core/agents/agentStore'
import { MemoryStore, isAutoMemoryOff, memoryRoot } from '../core/memory/memoryStore'
import { MemoryTurns } from '../core/memory/memoryTurns'
import { trashPath } from '../core/trash'
import type { WiringContext } from './context'

/** Agents' memory (docs/architecture/agents.md): the store, which turns are writing it, and the note a run gets. */
export function wireMemory(ctx: Pick<WiringContext, 'home' | 'claudeDir' | 'broadcast'>, needs: { agents: Pick<AgentStore, 'list'> }) {
  const memoryStore = new MemoryStore({
    root: memoryRoot(),
    trash: (p) => trashPath(p, ctx.home, () => new Date()),
    log: (l) => console.error(l)
  })
  const memoryTurns = new MemoryTurns({ store: memoryStore, log: (l) => console.error(l) })
  const memoryChanged = (agent: string): void => ctx.broadcast({ event: 'memory:changed', payload: { agent } })
  const autoMemoryOff = (): Promise<boolean> => isAutoMemoryOff(process.env, ctx.claudeDir)
  // The memory note a side run adds, as a main run's begin() builds it.
  const memoryNote = async (agent: string): Promise<string> => {
    const summary = (await needs.agents.list()).find((a) => a.name === agent)
    if (summary?.memory !== 'user' || (await autoMemoryOff())) return ''
    return capNote(await memoryStore.count(agent), effectiveLimit(summary.memoryLimit))
  }
  return { memoryStore, memoryTurns, memoryChanged, autoMemoryOff, memoryNote }
}
