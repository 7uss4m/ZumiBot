import { join } from 'node:path'
import { boundDesktopStatus } from '@zumibot/shared/desktop'
import type { AgentStore } from '../core/agents/agentStore'
import { createDesktopApplication } from '../core/desktop/desktopApplication'
import { recoverDesktops } from '../core/desktop/desktopProcess'
import { combineDesktopTurns } from '../core/desktop/desktopTurns'
import type { HostCursor } from '../core/desktop/desktopManager'
import type { ChatStore } from '../core/store/chatStore'
import { createDesktopHub } from '../http/desktopSocket'
import type { ItemsFeed } from '../rpc/itemsFeed'
import { GOING_AWAY, type WiringContext } from './context'

/** Computer use (docs/architecture/computer-use.md): agents' desktops and the viewer's socket. */
export async function wireDesktops(
  ctx: Pick<WiringContext, 'dataDir' | 'sessionValid' | 'cleanupFailed' | 'undo' | 'broadcast' | 'bridgeHttp'>,
  needs: { agents: AgentStore; chats: ChatStore; feed: ItemsFeed }
) {
  const { dataDir } = ctx
  // A crashed server's desktops, before any new one can take their display numbers. The same root the adapter keys on.
  try {
    await recoverDesktops(join(dataDir, 'desktops'))
  } catch (err) {
    console.error('recovering desktops failed:', err instanceof Error ? err.message : err)
  }
  const own = await createDesktopApplication({ dataDir, agents: needs.agents, chats: needs.chats, feed: needs.feed, http: ctx.bridgeHttp })
  // "My computer": the user's own screen, only usable in Local mode; the shell draws each agent's name tag from these events.
  // In order, one at a time: a color lookup must not let a hide overtake the move before it.
  let cursors = Promise.resolve()
  const onCursor = (c: HostCursor) => {
    cursors = cursors
      .then(async () => {
        const color = (await needs.agents.list().catch(() => [])).find((a) => a.name === c.agent)?.color ?? null
        ctx.broadcast({ event: 'desktops:cursor', payload: { ...c, color: color && /^#[0-9a-fA-F]{6}$/.test(color) ? color : null } })
      })
      .catch(() => undefined)
  }
  let host: Awaited<ReturnType<typeof createDesktopApplication>>
  try {
    host = await createDesktopApplication({
      dataDir,
      agents: needs.agents,
      chats: needs.chats,
      feed: needs.feed,
      surface: 'host',
      onCursor,
      http: ctx.bridgeHttp
    })
  } catch (error) {
    await own.close()
    throw error
  }
  // The viewer and clear use the agent's own desktop; turns, renames and removals use both.
  const desktops: typeof own = {
    ...own,
    async status(agent) {
      const status = await own.status(agent)
      if (process.platform !== 'linux' || process.env.ZUMIBOT_MODE !== 'local') return status
      // Studio reads setup on request. The viewer's status pushes stay on the own manager.
      return boundDesktopStatus({ ...status, myComputer: { missing: [...(await host.missing())] } })
    },
    turns: combineDesktopTurns(own.turns, host.turns, host.missing),
    agents: () => [...new Set([...own.agents(), ...host.agents()])],
    async renameAgent(from, to) {
      await Promise.all([own.renameAgent(from, to), host.renameAgent(from, to)])
    },
    async removeAgents(names) {
      await Promise.all([own.removeAgents(names), host.removeAgents(names)])
    },
    async close() {
      const results = await Promise.allSettled([own.close(), host.close()])
      for (const r of results) if (r.status === 'rejected') throw r.reason
    }
  }
  // Run once: both the undo cleanup and close()'s stopRuns end it, and a second close() must not run again.
  let closing: Promise<void> | undefined
  const closeDesktops = (): Promise<void> =>
    (closing ??= desktops.close().catch((err: unknown) => {
      ctx.cleanupFailed.desktop()
      throw err
    }))
  ctx.undo.push('desktops', closeDesktops)
  const desktopHub = createDesktopHub({ manager: own.manager, isValid: (k) => ctx.sessionValid(k) })
  ctx.undo.push('desktopHub', async () => {
    desktopHub.drain()
    desktopHub.closeAll(GOING_AWAY)
    desktopHub.dispose()
  })
  return { desktops, closeDesktops, desktopHub }
}
