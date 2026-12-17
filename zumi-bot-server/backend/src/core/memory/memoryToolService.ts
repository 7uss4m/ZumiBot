import { MEMORY_CHANGED, memoryFull, type MemoryEntry } from '@zumibot/shared/memory'
import type { MemoryStore } from './memoryStore'
import { isInvalidCall, type MemoryCall } from './memoryTools'

/** Who a bridge acts as. `planning` is read per call: approving the plan lets the same run save. */
export interface MemoryToolOwner {
  agent: string
  planning(): boolean
  /** A memory file was written, for the line under the reply. */
  touched(file: string, how: 'saved' | 'updated'): void
}

const READ_MAX = 32_000
export const MEMORY_TOOL_TEXT = {
  off: 'Your memory is turned off.',
  none: 'There is no memory file with that name. Read your memory index for the names.',
  empty: 'You have no memories yet.',
  planning: 'Plan mode is on: nothing is saved to memory until the user approves the plan.'
} as const
const OWN = new Set<string>([...Object.values(MEMORY_TOOL_TEXT), MEMORY_CHANGED])
const FULL = memoryFull(0).split('0')[0]
/** Only these sentences reach the agent; a failure that names a path or an errno does not. */
export const isMemoryToolText = (text: string): boolean => OWN.has(text) || isInvalidCall(text) || text.startsWith(FULL)

interface Deps {
  store: Pick<MemoryStore, 'list' | 'save' | 'remove' | 'index'>
  /** The agent's memory limit, read per call; null while its memory is off, which stops a running turn's next call. */
  limitOf(agent: string): Promise<number | null>
}

/** The memory tools of an agent on an engine with no memory of its own: its own folder, through the store Agent Studio uses. */
export class MemoryToolService {
  constructor(private readonly d: Deps) {}

  async run(owner: MemoryToolOwner, call: MemoryCall): Promise<string> {
    const { agent } = owner
    const limit = await this.d.limitOf(agent)
    if (limit === null) throw new Error(MEMORY_TOOL_TEXT.off)
    if (call.op === 'read' && call.file === undefined) return (await this.d.store.index(agent)) || MEMORY_TOOL_TEXT.empty
    if (call.op !== 'read' && owner.planning()) throw new Error(MEMORY_TOOL_TEXT.planning)
    if (call.op === 'save' && call.file === undefined) {
      const file = await this.d.store.save(agent, null, call.input, null, limit)
      owner.touched(file, 'saved')
      return `Saved as ${file}.`
    }
    const entry = await this.entry(agent, call.file!, limit)
    switch (call.op) {
      case 'read': {
        const text = [`# ${entry.title}`, entry.description, entry.body].filter(Boolean).join('\n\n')
        return text.length > READ_MAX ? `${text.slice(0, READ_MAX)}\n[cut: this memory is longer]` : text
      }
      case 'save':
        await this.d.store.save(agent, entry.file, call.input, entry.modified, limit)
        owner.touched(entry.file, 'updated')
        return `Updated ${entry.file}.`
      case 'delete':
        await this.d.store.remove(agent, entry.file, entry.modified)
        return `Deleted ${entry.file}.`
    }
  }

  private async entry(agent: string, file: string, limit: number): Promise<MemoryEntry> {
    const { entries } = await this.d.store.list(agent, { scope: 'user', limit, autoMemoryOff: false })
    const found = entries.find((e) => e.file === file)
    if (!found) throw new Error(MEMORY_TOOL_TEXT.none)
    return found
  }
}
