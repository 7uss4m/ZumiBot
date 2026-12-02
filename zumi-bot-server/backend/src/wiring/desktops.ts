import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import { createDesktopApplication } from '../core/desktop/desktopApplication'
import { recoverDesktops } from '../core/desktop/desktopProcess'
import type { ChatStore } from '../core/store/chatStore'
import { createDesktopHub } from '../http/desktopSocket'
import type { ItemsFeed } from '../rpc/itemsFeed'
import { GOING_AWAY, type WiringContext } from './context'

/** Computer use (docs/architecture/computer-use.md): agents' desktops and the viewer's socket. */
export async function wireDesktops(
  ctx: Pick<WiringContext, 'dataDir' | 'sessionValid' | 'cleanupFailed' | 'undo'>,
  needs: { agents: AgentStore; chats: ChatStore; feed: ItemsFeed }
) {
  const { dataDir } = ctx
  // A crashed server's desktops, before any new one can take their display numbers. The same root the adapter keys on.
  try {
    await recoverDesktops(join(dataDir, 'desktops'))
  } catch (err) {
    console.error('recovering desktops failed:', err instanceof Error ? err.message : err)
  }
  const desktops = await createDesktopApplication({ dataDir, agents: needs.agents, chats: needs.chats, feed: needs.feed })
  // Run once: both the undo cleanup and close()'s stopRuns end it, and a second close() must not run again.
  let closing: Promise<void> | undefined
  const closeDesktops = (): Promise<void> =>
    (closing ??= desktops.close().catch((err: unknown) => {
      ctx.cleanupFailed.desktop()
      throw err
    }))
  ctx.undo.push('desktops', closeDesktops)
  const desktopHub = createDesktopHub({ manager: desktops.manager, isValid: (k) => ctx.sessionValid(k) })
  ctx.undo.push('desktopHub', async () => {
    desktopHub.drain()
    desktopHub.closeAll(GOING_AWAY)
    desktopHub.dispose()
  })
  return { desktops, closeDesktops, desktopHub }
}
