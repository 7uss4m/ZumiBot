import { engineOfAgent } from '@zumibot/shared/engine'
import { runBlock } from '../../core/processes/runBlock'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { isProcessId } from '@zumibot/shared/processes'
import { messageId, stepFrom, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ProcessesHandlerDeps = Pick<HandlerDeps, 'agents' | 'chats' | 'processes'>

// Where an open conversation's new steps start; absent (null or undefined) = the whole entry.
function processId(v: unknown): string {
  if (!isProcessId(v)) throw new TypeError('id must be a process id')
  return v
}

/** The processes:* RPC methods: background processes. */
export function createProcessesHandlers(d: ProcessesHandlerDeps): AreaHandlers {
  const { chats } = d
  const needProcesses = (): NonNullable<HandlerDeps['processes']> => {
    if (!d.processes) throw new Error('Processes unavailable')
    return d.processes
  }
  return {
    'processes:list': async (chatId) => needProcesses().list(str(chatId, 'chatId')),
    'processes:logs': (chatId, id, from) => needProcesses().read(str(chatId, 'chatId'), processId(id), stepFrom(from)),
    'processes:stop': (chatId, id) => needProcesses().stop(str(chatId, 'chatId'), processId(id), 'user'),
    'processes:restart': (chatId, id) => needProcesses().restart(str(chatId, 'chatId'), processId(id)),
    'processes:forget': (chatId, id) => needProcesses().forget(str(chatId, 'chatId'), processId(id)),
    // The user's Run of a block of an agent's reply. `messageId()` lets null through as "none", but here the id is required.
    'processes:run': async (chatId, messageIdArg, command) => {
      const id = str(chatId, 'chatId')
      const mid = messageId(str(messageIdArg, 'messageId'))!
      const cmd = str(command, 'command')
      const p = needProcesses()
      return runBlock(
        {
          meta: (c) => chats.get(c),
          items: (c) => chats.loadItems(c),
          engineOf: async (agent) =>
            agent === ZUMI_BOT_NAME ? 'claude' : engineOfAgent((await d.agents.list()).find((a) => a.name === agent)),
          run: (c, agent, m, command2) => p.run(c, agent, m, command2)
        },
        id,
        mid,
        cmd
      )
    },
    'processes:counts': async () => (d.processes ? d.processes.counts() : {})
  }
}
