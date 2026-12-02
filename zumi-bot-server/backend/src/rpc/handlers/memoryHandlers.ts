import { checkMemoryInput, effectiveLimit, isMemoryFileName } from '@zumibot/shared/memory'
import { finite, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type MemoryHandlerDeps = Pick<HandlerDeps, 'agents' | 'memory' | 'memoryChanged'>

/** The memory:* RPC methods: an agent's memory files. */
export function createMemoryHandlers(d: MemoryHandlerDeps): AreaHandlers {
  const { agents } = d
  // The agent's own summary decides scope and limit, never the client.
  const listMemory = async (name: string) => {
    const summary = (await agents.list()).find((a) => a.name === name && a.error === null)
    if (!summary) throw new Error('Unknown agent')
    const list = await d.memory.store.list(name, {
      scope: summary.memory ?? null,
      limit: effectiveLimit(summary.memoryLimit),
      autoMemoryOff: await d.memory.autoMemoryOff()
    })
    return { summary, list }
  }
  const memoryFile = (v: unknown): string => {
    if (typeof v !== 'string' || !isMemoryFileName(v)) throw new TypeError('file is not a memory file name')
    return v
  }
  return {
    'memory:list': async (agent) => listMemory(str(agent, 'agent')).then((x) => x.list),
    'memory:save': async (agent, file, input, modified) => {
      const name = str(agent, 'agent')
      const f = file === null ? null : memoryFile(file)
      const m = modified === null ? null : finite(modified, 'modified')
      const clean = checkMemoryInput(input)
      const { summary } = await listMemory(name)
      await d.memory.store.save(name, f, clean, m, effectiveLimit(summary.memoryLimit))
      d.memoryChanged(name)
      return (await listMemory(name)).list
    },
    'memory:remove': async (agent, file, modified) => {
      const name = str(agent, 'agent')
      const f = memoryFile(file)
      const m = finite(modified, 'modified')
      await listMemory(name)
      await d.memory.store.remove(name, f, m)
      d.memoryChanged(name)
      return (await listMemory(name)).list
    }
  }
}
