import { randomUUID } from 'node:crypto'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { TabRequest } from '@zumibot/shared/webTab'
import { loadScreenConfig } from '../screen/config'
import { serveTabIpc, type TabIpcTurn } from './tabIpc'
import { TabOffers } from './tabOffers'
import { tabSystem } from './tabPrompt'
import { TabRequests, type TabOwner } from './tabRequests'
import { tabAnswer, type TabSecrets } from './tabTools'

export interface TabTurn extends TabIpcTurn {
  prompt: string
}
/** What ChatService gets: a bridge for a turn whose message came with a tab, else null. */
export interface TabTurns {
  create(owner: TabOwner, onCard: (request: TabRequest) => Promise<void>): TabTurn | null
}

/** The open tab (docs/architecture/chrome-extension.md): the tabs sent with messages, the cards, and the IPC the bridges call. */
export async function createTabApplication(d: { send(connId: string, event: RpcEvent): boolean; secrets(): TabSecrets; waitMs?: number }) {
  // How long a card waits for a click is one setting for every card of this kind.
  const waitMs = d.waitMs ?? loadScreenConfig(process.env).waitMs
  const offers = new TabOffers()
  const requests = new TabRequests({ waitMs, now: () => Date.now(), newId: () => randomUUID(), send: d.send })
  const ipc = await serveTabIpc({ waitMs })
  const turns: TabTurns = {
    create(owner, onCard) {
      const offer = offers.take(owner.chatId, owner.messageId)
      if (!offer) return null
      const session = requests.create(owner, offer, onCard)
      try {
        const turn = ipc.createTabTurn(async (command) => tabAnswer(command, await session.run(command), d.secrets()))
        return {
          ...turn,
          prompt: tabSystem(offer.origin),
          dispose() {
            session.dispose()
            turn.dispose()
          }
        }
      } catch (error) {
        session.dispose()
        throw error
      }
    }
  }
  return {
    offers,
    requests,
    turns,
    dropConnection(connId: string): void {
      offers.dropConnection(connId)
      requests.dropConnection(connId)
    },
    close: () => ipc.close()
  }
}
