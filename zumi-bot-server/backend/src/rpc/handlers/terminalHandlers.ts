import type { Engine } from '@zumibot/shared/engine'
import { isTerminalId, terminalInput, terminalSize } from '@zumibot/shared/terminals'
import { runBlock } from '../../core/processes/runBlock'
import type { ChatStore } from '../../core/store/chatStore'
import type { TerminalService } from '../../core/terminals/terminalService'
import type { TerminalSwitch } from '../../core/terminals/terminalSwitch'
import { messageId, str } from '../args'
import type { ConnHandlers } from '../hub'
import type { AreaHandlers, HandlerDeps } from './deps'

function terminalId(v: unknown): string {
  if (!isTerminalId(v)) throw new TypeError('id must be a terminal id')
  return v
}

/** terminal:list, the one call that needs no connection. */
export function createTerminalHandlers(d: Pick<HandlerDeps, 'terminals'>): AreaHandlers {
  return {
    'terminal:list': async (chatId) => (d.terminals ? d.terminals.list(str(chatId, 'chatId')) : [])
  }
}

export interface TerminalConnDeps {
  terminals: Pick<
    TerminalService,
    'availability' | 'open' | 'attach' | 'detach' | 'input' | 'resize' | 'close' | 'endAll' | 'runningByChat'
  >
  terminalSwitch: Pick<TerminalSwitch, 'set'>
  chats: Pick<ChatStore, 'get' | 'loadItems'>
  engineOf(agent: string): Promise<Engine>
}

/** The other terminal:* RPC methods. All need the connection: output goes only to the sockets watching a terminal. */
export function createTerminalConnHandlers(d: TerminalConnDeps): ConnHandlers {
  const { terminals } = d
  return {
    'terminal:availability': async () => terminals.availability(),
    'terminal:setEnabled': async (_c, on) => {
      if (typeof on !== 'boolean') throw new TypeError('on must be a boolean')
      await d.terminalSwitch.set(on)
      // Off ends every shell: the switch is the user's "no shells on this server".
      if (!on) terminals.endAll('off')
      return terminals.availability()
    },
    'terminal:counts': async () => terminals.runningByChat(),
    'terminal:open': async (c, chatId, cols, rows) => {
      const id = str(chatId, 'chatId')
      const size = terminalSize(cols, rows)
      return terminals.open(c.id, id, size.cols, size.rows)
    },
    // The user's Run of a block, in a new tab: the same checks as processes:run, then the command runs in a shell left open after it.
    'terminal:run': async (c, chatId, messageIdArg, command, cols, rows) => {
      const id = str(chatId, 'chatId')
      const mid = messageId(str(messageIdArg, 'messageId'))!
      const cmd = str(command, 'command')
      const size = terminalSize(cols, rows)
      return runBlock(
        {
          meta: (x) => d.chats.get(x),
          items: (x) => d.chats.loadItems(x),
          engineOf: (agent) => d.engineOf(agent),
          run: (x, agent, m, command2) => terminals.open(c.id, x, size.cols, size.rows, { messageId: m, command: command2, agent })
        },
        id,
        mid,
        cmd
      )
    },
    'terminal:attach': async (c, id) => terminals.attach(c.id, terminalId(id)),
    'terminal:detach': async (c, id) => terminals.detach(c.id, terminalId(id)),
    'terminal:input': async (_c, id, data) => terminals.input(terminalId(id), terminalInput(data)),
    'terminal:resize': async (_c, id, cols, rows) => {
      const tid = terminalId(id)
      const size = terminalSize(cols, rows)
      terminals.resize(tid, size.cols, size.rows)
    },
    'terminal:close': async (_c, id) => terminals.close(terminalId(id))
  }
}
