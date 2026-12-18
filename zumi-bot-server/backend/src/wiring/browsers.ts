import { join } from 'node:path'
import type { AgentStore } from '../core/agents/agentStore'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import { createBrowserApplication } from '../core/browser/browserApplication'
import type { BrowserShots } from '../core/browser/browserShots'
import { RecordingStore, recordingHooks } from '../core/browser/recordingStore'
import type { PickService } from '../core/picks/pickService'
import type { ChatStore } from '../core/store/chatStore'
import { browserVaultOf } from '../core/vault/browserVault'
import type { VaultApprovals } from '../core/vault/vaultApprovals'
import type { VaultStore } from '../core/vault/vaultStore'
import { createBrowserHub } from '../http/browserSocket'
import type { ItemsFeed } from '../rpc/itemsFeed'
import { GOING_AWAY, type WiringContext } from './context'

export interface BrowsersNeeds {
  agents: AgentStore
  chats: ChatStore
  feed: ItemsFeed
  files: AttachmentStore
  browserShots: BrowserShots
  picks: PickService
  vault: VaultStore
  vaultApprovals: VaultApprovals
}

/** Agents' browsers, their recordings ("teach by demo") and the viewer's socket (docs/architecture/browser.md). */
export async function wireBrowsers(
  ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'sessionValid' | 'cleanupFailed' | 'undo' | 'bridgeHttp'>,
  needs: BrowsersNeeds
) {
  const { dataDir } = ctx
  // "Teach by demo": drafts the browser manager hands over. Read once so a sync's start-up sweep knows which agents have some.
  const recordings = new RecordingStore(join(dataDir, 'browser-recordings.json'))
  await recordings.list().catch(() => console.error('reading browser recordings failed'))
  const recordingsChanged = (): void => ctx.broadcast({ event: 'recordings:changed', payload: {} })
  const recordingFollows = recordingHooks(recordings, recordingsChanged)
  const browsers = await createBrowserApplication({
    dataDir,
    http: ctx.bridgeHttp,
    agents: needs.agents,
    chats: needs.chats,
    feed: needs.feed,
    attachments: needs.files,
    shots: needs.browserShots,
    picks: needs.picks,
    vault: browserVaultOf(needs.vault, needs.vaultApprovals),
    // Never awaited by the manager (control is not held back); an empty draft is not worth a recording. Resolves to the stored id.
    onRecordingEnded: recordingFollows.ended
  })
  // Run once: both the undo cleanup and close()'s stopRuns end it, and a second close() must not run again.
  let closing: Promise<void> | undefined
  const closeBrowsers = (): Promise<void> =>
    (closing ??= browsers.close().catch((err: unknown) => {
      ctx.cleanupFailed.browser()
      throw err
    }))
  ctx.undo.push('browsers', closeBrowsers)
  const browserHub = createBrowserHub({ manager: browsers.manager, isValid: (k) => ctx.sessionValid(k) })
  ctx.undo.push('browserHub', async () => {
    browserHub.drain()
    browserHub.closeAll(GOING_AWAY)
    browserHub.dispose()
  })
  return { recordings, recordingsChanged, recordingFollows, browsers, closeBrowsers, browserHub }
}
