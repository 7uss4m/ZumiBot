import { isLocked, TELEPORT_TEXT } from '@zumibot/shared/teleport'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { archivePatch, isArchived } from '@zumibot/shared/archive'
import type { Engine } from '@zumibot/shared/engine'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { ChatPush } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { WorktreeService } from '../core/git/worktrees'
import type { ChatStore } from '../core/store/chatStore'
import { loadPty } from '../core/terminals/ptyLoader'
import { terminalEnv } from '../core/terminals/terminalEnv'
import { TerminalService, type PtySpawn } from '../core/terminals/terminalService'
import { TerminalSwitch } from '../core/terminals/terminalSwitch'
import { createTerminalConnHandlers } from '../rpc/handlers/terminalHandlers'
import type { Hub } from '../rpc/hub'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

export interface TerminalsNeeds {
  chats: ChatStore
  worktrees: Pick<WorktreeService, 'ensureChat'>
  runEnv: RunEnv
  push(p: ChatPush): void
  // Late: the hub is assigned last, and no shell opens before it serves a call.
  hub: () => Pick<Hub, 'sendTo' | 'buffered' | 'has'>
  /** A Run's author's engine (a remote agent's commands never run); late, the processes wiring makes it. */
  engineOf(agent: string): Promise<Engine>
  /** Test seam: a fake pty in place of node-pty. */
  spawn?: () => Promise<PtySpawn | { error: string }>
}

/** A client this far behind on its socket is sent a reattach instead of more output. */
const SLOW_CLIENT_BYTES = 4 * 1024 * 1024
const SWEEP_MS = 60_000

/** Interactive shells for chats and rooms (docs/architecture/terminals.md): in memory only, never in the data dir except the on/off switch. */
export async function wireTerminals(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'undo'>, needs: TerminalsNeeds) {
  const { chats, worktrees, runEnv } = needs
  const terminalSwitch = new TerminalSwitch(join(ctx.dataDir, 'terminals.json'))
  await terminalSwitch.load()
  const terminals = new TerminalService({
    spawn:
      needs.spawn ??
      (async () => {
        const r = await loadPty()
        return 'spawn' in r ? r.spawn : r
      }),
    chat: async (id) => {
      const m = await chats.get(id)
      if (!m) return null
      const refused = isLocked(m)
        ? TELEPORT_TEXT.locked
        : m.workflow
          ? 'No terminal in a workflow chat'
          : m.agentName === ZUMI_BOT_NAME
            ? "No terminal in Zumi Bot's chat"
            : null
      return { cwd: m.cwd, archived: isArchived(m), refused }
    },
    // Opening on an archived chat unarchives it, as a send does; the worktree is made without a turn's remake notice.
    prepare: async (id) => {
      const meta = await chats.patchInPlace(id, (cur) => (isArchived(cur) ? archivePatch(cur, false, Date.now()) : null))
      if (meta) needs.push({ chatId: id, kind: 'meta', meta }) // null: not archived, nothing written
      await worktrees.ensureChat(id)
    },
    env: async () => {
      await runEnv.ready()
      // The filter of a background process (no vault key, capability, temp folder or CLI switch), plus the shell fixes.
      return terminalEnv(runEnv.env())
    },
    shell: () => ({ file: process.env.SHELL || '/bin/bash', args: ['-l'] }),
    send: (connId, event, payload) => {
      const hub = needs.hub()
      // A client that cannot keep up gets a fresh snapshot (reattach) instead of an ever-growing socket queue.
      if (event === 'terminal:output' && hub.buffered(connId) > SLOW_CLIENT_BYTES) {
        hub.sendTo(connId, { event: 'terminal:reattach', payload: { id: (payload as { id: string }).id } })
        return false
      }
      // The service only names its own two per-connection events.
      return hub.sendTo(connId, { event, payload } as RpcEvent)
    },
    alive: (connId) => needs.hub().has(connId),
    // Never carries output: the sidebar mark and other tabs' strips only need state and title.
    changed: (chatId, info) => ctx.broadcast({ event: 'terminal:changed', payload: { chatId, info } }),
    enabled: () => terminalSwitch.enabled(),
    now: () => Date.now(),
    newId: () => `t_${randomBytes(5).toString('hex')}`
  })
  const sweep = setInterval(() => terminals.sweep(), SWEEP_MS)
  sweep.unref()
  // Shells end in the stop sequence too; this covers a start that fails before it is registered.
  ctx.undo.push('terminals', async () => {
    clearInterval(sweep)
    terminals.endAll('shutdown')
  })
  const terminalConnHandlers = createTerminalConnHandlers({ terminals, terminalSwitch, chats, engineOf: (a) => needs.engineOf(a) })
  return { terminals, terminalSwitch, terminalConnHandlers }
}
