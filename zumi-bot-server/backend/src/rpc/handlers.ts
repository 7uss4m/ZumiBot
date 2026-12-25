// The RPC methods, keyed 'area:verb'. Each area's handlers live in `handlers/<area>Handlers.ts`; this file only joins them.
import { createAgentsHandlers } from './handlers/agentsHandlers'
import { createAppHandlers } from './handlers/appHandlers'
import { createApprovalsHandlers } from './handlers/approvalsHandlers'
import { createAttachmentsHandlers } from './handlers/attachmentsHandlers'
import { createAuditHandlers } from './handlers/auditHandlers'
import { createBackupHandlers } from './handlers/backupHandlers'
import { createBrowsersHandlers } from './handlers/browsersHandlers'
import { createBtwHandlers } from './handlers/btwHandlers'
import { createCardAnswersHandlers } from './handlers/cardAnswersHandlers'
import { createChannelsHandlers } from './handlers/channelsHandlers'
import { createChatsHandlers } from './handlers/chatsHandlers'
import { createAutoskillHandlers } from './handlers/autoskillHandlers'
import { createCoachHandlers } from './handlers/coachHandlers'
import { createRemindersHandlers } from './handlers/remindersHandlers'
import { createRememberingHandlers } from './handlers/rememberingHandlers'
import { createAutopilotHandlers } from './handlers/autopilotHandlers'
import { createSharesHandlers } from './handlers/sharesHandlers'
import { createConnectorsHandlers } from './handlers/connectorsHandlers'
import { createDiagnosticsHandlers } from './handlers/diagnosticsHandlers'
import { createDispatchHandlers } from './handlers/dispatchHandlers'
import { createExtensionsHandlers } from './handlers/extensionsHandlers'
import { createLineageHandlers } from './handlers/lineageHandlers'
import { createFilesHandlers } from './handlers/filesHandlers'
import { createFsHandlers } from './handlers/fsHandlers'
import { createGithubHandlers } from './handlers/githubHandlers'
import { createInboxHandlers } from './handlers/inboxHandlers'
import { createInvitesHandlers } from './handlers/invitesHandlers'
import { createIsolationHandlers } from './handlers/isolationHandlers'
import { createJevHandlers } from './handlers/jevHandlers'
import { createLocalHandlers } from './handlers/localHandlers'
import { createMemoryHandlers } from './handlers/memoryHandlers'
import { createMiniAppsHandlers } from './handlers/miniAppsHandlers'
import { createNightShiftHandlers } from './handlers/nightShiftHandlers'
import { createPacksHandlers } from './handlers/packsHandlers'
import { createTeleportHandlers } from './handlers/teleportHandlers'
import { createPeersHandlers } from './handlers/peersHandlers'
import { createPicksHandlers } from './handlers/picksHandlers'
import { createProcessesHandlers } from './handlers/processesHandlers'
import { createEmbedsHandlers } from './handlers/embedsHandlers'
import { createRatingsHandlers } from './handlers/ratingsHandlers'
import { createTwinHandlers } from './handlers/twinHandlers'
import { createTerminalHandlers } from './handlers/terminalHandlers'
import { createRecordingsHandlers } from './handlers/recordingsHandlers'
import { createRoutinesHandlers } from './handlers/routinesHandlers'
import { createSectionsHandlers } from './handlers/sectionsHandlers'
import { createSidebarHandlers } from './handlers/sidebarHandlers'
import { createProofHandlers } from './handlers/proofHandlers'
import { createTodosHandlers } from './handlers/todosHandlers'
import { createUpdateHandlers } from './handlers/updateHandlers'
import { createUsageHandlers } from './handlers/usageHandlers'
import { createWrappedHandlers } from './handlers/wrappedHandlers'
import { createVaultHandlers } from './handlers/vaultHandlers'
import { createVoiceHandlers } from './handlers/voiceHandlers'
import { createLiveVoiceHandlers } from './handlers/liveVoiceHandlers'
import { createWebPickHandlers } from './handlers/webPickHandlers'
import { createWelcomeHandlers } from './handlers/welcomeHandlers'
import { createWhiteboardHandlers } from './handlers/whiteboardHandlers'
import { createWorkflowsHandlers } from './handlers/workflowsHandlers'
import { createHandlerContext } from './handlers/context'
import type { AreaHandlers, HandlerDeps, Handlers } from './handlers/deps'

export type { BoardWork, HandlerDeps, Handlers } from './handlers/deps'
export { VERSION_NOT_FOUND } from './handlers/context'

/** Spreads the area maps into one. Two areas defining one key is a bug, so it throws (at startup, where `createHandlers` runs). */
export function mergeHandlerAreas(areas: readonly AreaHandlers[]): Handlers {
  const out: Handlers = {}
  for (const area of areas) {
    for (const [name, fn] of Object.entries(area)) {
      if (Object.hasOwn(out, name)) throw new Error(`Two handler areas define ${name}`)
      // Each handler may throw synchronously on a bad argument; the wrapper turns that into a rejection.
      out[name] = async (...args) => fn(...args)
    }
  }
  return out
}

/**
 * Every RPC method. The context is built first and once: it holds what several areas share, the board's services among
 * them (it hands those to `boardWork`).
 */
export function createHandlers(d: HandlerDeps): Handlers {
  const ctx = createHandlerContext(d)
  return mergeHandlerAreas([
    createAgentsHandlers(d, ctx),
    createAppHandlers(d),
    createApprovalsHandlers(d),
    createAttachmentsHandlers(d),
    createAuditHandlers(d),
    createAutoskillHandlers(d),
    createBackupHandlers(d),
    createBrowsersHandlers(d),
    createBtwHandlers(d, ctx),
    createCardAnswersHandlers(d),
    createChannelsHandlers(d),
    createChatsHandlers(d, ctx),
    createCoachHandlers(d),
    createConnectorsHandlers(d),
    createDiagnosticsHandlers(d),
    createDispatchHandlers(d),
    createEmbedsHandlers(d),
    createExtensionsHandlers(d),
    createFilesHandlers(d),
    createLineageHandlers(d),
    createFsHandlers(d),
    createGithubHandlers(d),
    createInboxHandlers(d),
    createInvitesHandlers(d),
    createIsolationHandlers(d, ctx),
    createJevHandlers(d, ctx),
    createLocalHandlers(d),
    createMemoryHandlers(d),
    createMiniAppsHandlers(d),
    createNightShiftHandlers(d),
    createPacksHandlers(d),
    createPeersHandlers(d),
    createPicksHandlers(d),
    createProcessesHandlers(d),
    createRatingsHandlers(d),
    createTwinHandlers(d),
    createRecordingsHandlers(d),
    createRememberingHandlers(d),
    createRemindersHandlers(d),
    createAutopilotHandlers(d),
    createRoutinesHandlers(d, ctx),
    createSharesHandlers(d),
    createSectionsHandlers(d),
    createSidebarHandlers(d),
    createTeleportHandlers(d),
    createTerminalHandlers(d),
    createTodosHandlers(d, ctx),
    createProofHandlers(d, ctx),
    createUpdateHandlers(d),
    createUsageHandlers(d),
    createVaultHandlers(d),
    createVoiceHandlers(d),
    createLiveVoiceHandlers(d),
    createWebPickHandlers(d),
    createWelcomeHandlers(d),
    createWhiteboardHandlers(d),
    createWorkflowsHandlers(d, ctx),
    createWrappedHandlers(d)
  ])
}
