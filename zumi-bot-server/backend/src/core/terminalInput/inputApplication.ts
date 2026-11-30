import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { InputRequest } from '@zumibot/shared/terminalInput'
import { resolveBrowserRuntime } from '../browser/browserRuntime'
import { serveInputIpc, type InputRuntime, type InputTurn } from './inputIpc'
import { InputRequests, type InputOwner } from './inputRequests'

// sudo, ssh and git wait as long as the card does; Bash's own timeout usually ends the command first.
export const INPUT_WAIT_MS = 10 * 60_000

/** What ChatService gets: one set of helper env per run attempt, whose cards the attempt itself stores. */
export interface InputTurns {
  create(owner: InputOwner, onCard: (request: InputRequest) => Promise<void>): InputTurn
}

/** The pending prompts, the IPC the helpers call, and the per-attempt turns. Null where it cannot run (Windows, no helper). */
export async function createInputApplication(d: { waitMs?: number; runtime?: InputRuntime } = {}) {
  const resolved = resolveBrowserRuntime()
  const runtime = d.runtime ?? { node: resolved.node, entry: resolved.inputHelperEntry, electronNode: resolved.electronNode }
  if (process.platform === 'win32' || !isAbsolute(runtime.entry)) return null
  const requests = new InputRequests({ waitMs: d.waitMs ?? INPUT_WAIT_MS, now: () => Date.now(), newId: () => randomUUID() })
  const ipc = await serveInputIpc({
    service: { ask: (owner, o, signal) => requests.ask(owner, o, signal), link: (owner, url) => requests.link(owner, url) },
    runtime
  })
  const turns: InputTurns = {
    create(owner, onCard) {
      const turn = ipc.createInputTurn(owner)
      const unregister = requests.registerTurn(owner.turnId, onCard)
      return {
        ...turn,
        dispose() {
          // Cards first: a prompt the dispose below aborts must not write into a finished attempt; the attempt closes its cards.
          unregister()
          turn.dispose()
        }
      }
    }
  }
  return {
    requests,
    turns,
    close: async () => {
      requests.close()
      await ipc.close()
    }
  }
}
