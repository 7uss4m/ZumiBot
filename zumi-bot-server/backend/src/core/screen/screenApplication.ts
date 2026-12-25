import { randomUUID } from 'node:crypto'
import type { BridgeHttp } from '../ipc/bridgeHttp'
import type { ScreenRequest } from '@zumibot/shared/screen'
import { loadScreenConfig } from './config'
import { serveScreenIpc, type ScreenTurn } from './screenIpc'
import { ScreenRequests, type ScreenOwner } from './screenRequests'

/** What ChatService gets: one screen bridge per run attempt, whose cards the attempt itself stores. */
export interface ScreenTurns {
  create(owner: ScreenOwner, onCard: (request: ScreenRequest) => Promise<void>): ScreenTurn
}

/** The pending looks, the IPC the agents' bridges call, and the per-attempt turns; nothing is read from the screen here. */
export async function createScreenApplication(d: { waitMs?: number; http?: BridgeHttp } = {}) {
  // Read here, so a bad ZUMIBOT_SCREEN_WAIT_MS stops the start-up (the error names the variable only).
  const waitMs = d.waitMs ?? loadScreenConfig(process.env).waitMs
  const requests = new ScreenRequests({ waitMs, now: () => Date.now(), newId: () => randomUUID() })
  const ipc = await serveScreenIpc({
    service: { look: (owner, reason, signal) => requests.request(owner, reason, signal) },
    waitMs,
    http: d.http
  })
  const turns: ScreenTurns = {
    create(owner, onCard) {
      const turn = ipc.createScreenTurn(owner)
      const unregister = requests.registerTurn(owner.turnId, onCard)
      return {
        ...turn,
        dispose() {
          // Cards first: a look the dispose below aborts must not write into a finished attempt; its own end closes the card.
          unregister()
          turn.dispose()
        }
      }
    }
  }
  return { requests, turns, close: () => ipc.close() }
}
