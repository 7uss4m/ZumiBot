import { engineOfAgent } from '@zumibot/shared/engine'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { CONNECTOR_TEXT, isConnectorId } from '@zumibot/shared/connectors'
import { bool } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ConnectorsHandlerDeps = Pick<HandlerDeps, 'agents' | 'connectors'>

/** The connectors:* RPC methods: the claude.ai connector switches. */
export function createConnectorsHandlers(d: ConnectorsHandlerDeps): AreaHandlers {
  const { agents } = d
  return {
    'connectors:list': async (refresh) => d.connectors.list(refresh === undefined || refresh === null ? false : bool(refresh, 'refresh')),
    'connectors:setAgent': async (id, agent, on) => {
      if (!isConnectorId(id)) throw new TypeError('id')
      if (typeof agent !== 'string') throw new TypeError('agent')
      // Zumi Bot never uses connectors and a Codex agent can't (it never sees claude.ai's).
      const found = (await agents.list()).find((a) => a.name === agent && a.error === null)
      if (!found || found.name === ZUMI_BOT_NAME || engineOfAgent(found) !== 'claude') throw new Error(CONNECTOR_TEXT.notSwitchable)
      return d.connectors.setAgent(id, agent, bool(on, 'on'))
    },
    'connectors:setRemember': async (id, on) => {
      if (!isConnectorId(id)) throw new TypeError('id')
      return d.connectors.setRemember(id, bool(on, 'on'))
    }
  }
}
