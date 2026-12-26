import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

type Decision = { decision: 'local-only' | 'own-chat'; reason: string } | { decision: 'skips-private'; test: string }
export const PRIVATE_READERS: Record<string, Decision> = {
  'app.ts': { decision: 'local-only', reason: 'Wires owner exports and disk restore; hosted helpers use chatSource.' },
  'core/automations/automationService.ts': {
    decision: 'skips-private',
    test: 'private automation transcripts read as missing and ordinary transcripts remain'
  },
  'core/autoskill/autoskillService.ts': { decision: 'skips-private', test: 'private requests are left out before mixed prompts are built' },
  'core/browser/browserApplication.ts': {
    decision: 'local-only',
    reason: 'Checks attachment ownership and handoff identity; no chat text is sent to a page.'
  },
  'core/btw/sideQuestions.ts': { decision: 'skips-private', test: 'private side questions omit private text and send ordinary text' },
  'core/channels/channelService.ts': {
    decision: 'skips-private',
    test: 'private channel choices omit private titles and retain ordinary titles'
  },
  'core/chat/catchUpService.ts': { decision: 'skips-private', test: 'private catchUp omits private text and sends ordinary text' },
  'core/chat/chatService.ts': {
    decision: 'own-chat',
    reason: 'Runs only the originating chat after privateRefusal; hosted helpers carry chatSource.'
  },
  'core/hub/hubWorkflowsLocal.ts': {
    decision: 'own-chat',
    reason: 'Reads only the outcome of the step chat this worker made for a hub workflow job.'
  },
  'core/chat/chatTitleService.ts': { decision: 'skips-private', test: 'private titles never send text while ordinary titles still do' },
  'core/chat/commandResolver.ts': { decision: 'own-chat', reason: 'Replays a user command in its own chat through the guarded send path.' },
  'core/chat/councilService.ts': { decision: 'skips-private', test: 'private councils omit private text and send ordinary text' },
  'core/chat/engineSwitch.ts': { decision: 'own-chat', reason: 'Continues only the same chat through the guarded ChatService path.' },
  'core/chat/fork.ts': { decision: 'local-only', reason: 'Copies on disk and preserves the permanent private mark.' },
  'core/chat/groupService.ts': { decision: 'skips-private', test: 'private groups omit private text and send ordinary text' },
  'core/chat/limitResumes.ts': { decision: 'own-chat', reason: 'Resumes only the same chat through the guarded task queue.' },
  'core/chat/replyOptionsService.ts': {
    decision: 'skips-private',
    test: 'private replyOptions omits private text and sends ordinary text'
  },
  'core/chat/rewriteService.ts': { decision: 'skips-private', test: 'private rewrite omits private text and sends ordinary text' },
  'core/chat/roomSummary.ts': { decision: 'skips-private', test: 'private summaries omit private text and send ordinary text' },
  'core/chat/taskQueue.ts': { decision: 'own-chat', reason: 'Queued and due messages reach ChatService privacy refusal before a run.' },
  'core/coach/agentCoach.ts': {
    decision: 'skips-private',
    test: 'private coach corrections never reach the model alongside ordinary chats'
  },
  'core/desktop/desktopApplication.ts': {
    decision: 'local-only',
    reason: 'Checks handoff identity for the owner; no chat text enters desktop commands.'
  },
  'core/dispatch/dispatchService.ts': {
    decision: 'local-only',
    reason: 'Reads tool ids to display stored dispatch records in the owner panel.'
  },
  'core/embeds/embedService.ts': {
    decision: 'skips-private',
    test: 'private embed history omits private replies and retains ordinary replies'
  },
  'core/extensions/extensionsService.ts': { decision: 'local-only', reason: 'Extension catalog peek contains no chat items.' },
  'core/git/conflictRadar.ts': { decision: 'local-only', reason: 'Computes overlapping file paths for the owner browser.' },
  'core/lineage/lineageService.ts': { decision: 'local-only', reason: 'File attribution and prompt excerpts end in the owner browser.' },
  'core/peers/peerReplies.ts': { decision: 'skips-private', test: 'private peer replies omit private text and retain ordinary replies' },
  'core/ratings/ratingService.ts': {
    decision: 'own-chat',
    reason: 'Stores local ratings with permanent privacy mark; model readers filter them.'
  },
  'core/recall/recallService.ts': { decision: 'skips-private', test: 'private recall omits secrets but reads ordinary messages' },
  'core/remembering/noteTaker.ts': { decision: 'skips-private', test: 'private remembering sends only ordinary chat text' },
  'core/routines/routineRunner.ts': { decision: 'skips-private', test: 'private routines omit private text and send ordinary text' },
  'core/search/searchIndex.ts': { decision: 'local-only', reason: 'Search results end in the owner browser.' },
  'core/store/chatStore.ts': { decision: 'local-only', reason: 'Persists and reads local chat files; consumers control disclosure.' },
  'core/teleport/courier.ts': { decision: 'skips-private', test: 'private courier refuses private titles and preserves ordinary titles' },
  'core/todos/commentAsks.ts': {
    decision: 'skips-private',
    test: 'private comment replies stay off the shared board while ordinary replies arrive'
  },
  'core/twin/twinService.ts': { decision: 'skips-private', test: 'private twin history never supplies examples to a model' },
  'core/usage/usageService.ts': { decision: 'local-only', reason: 'Derives local usage figures for the owner browser.' },
  'core/workflows/workflowAgentSteps.ts': {
    decision: 'skips-private',
    test: 'private workflow chats omit private text and send ordinary text'
  },
  'core/workflows/workflowRunner.ts': {
    decision: 'skips-private',
    test: 'private workflow chats omit private text and send ordinary text'
  },
  'core/xray/xrayService.ts': { decision: 'local-only', reason: 'Turn diagnostics end in the owner browser.' },
  'http/export.ts': { decision: 'skips-private', test: 'private share pages omit private text and retain ordinary exports' },
  'rpc/handlers/attachmentsHandlers.ts': {
    decision: 'skips-private',
    test: 'private attachments omit private text and retain ordinary text'
  },
  'rpc/handlers/chatsHandlers.ts': {
    decision: 'local-only',
    reason: 'Owner chat pages and branch views; send paths retain ChatService guards.'
  },
  'rpc/handlers/filesHandlers.ts': { decision: 'local-only', reason: 'File changes end in the owner browser.' },
  'rpc/handlers/guestHandlers.ts': {
    decision: 'skips-private',
    test: 'private guest chats hide private text and keep ordinary chat titles'
  },
  'rpc/handlers/miniAppsHandlers.ts': { decision: 'local-only', reason: 'Reads only message author identity to stamp creator metadata.' },
  'rpc/handlers/processesHandlers.ts': { decision: 'local-only', reason: 'Reads run records for owner process controls.' },
  'rpc/handlers/terminalHandlers.ts': {
    decision: 'own-chat',
    reason: 'Runs the user-selected shell block locally for its originating chat.'
  },
  'rpc/handlers/workflowsHandlers.ts': {
    decision: 'skips-private',
    test: 'private workflow input stays out while ordinary input reaches the runner'
  },
  'rpc/itemsFeed.ts': { decision: 'local-only', reason: 'Caches and pages items to the authenticated owner; consumers enforce privacy.' },
  'wiring/commit.ts': { decision: 'skips-private', test: 'private commit messages send nothing while ordinary changes are described' },
  'wiring/embeds.ts': { decision: 'skips-private', test: 'private embed history omits private replies and retains ordinary replies' },
  'wiring/extensions.ts': { decision: 'local-only', reason: 'Extension catalog peek contains no chat items.' },
  'wiring/github.ts': {
    decision: 'local-only',
    reason: 'Conflict radar reads local file paths; PR publication separately refuses private chats.'
  },
  'wiring/goals.ts': { decision: 'skips-private', test: 'private goal replies never reach another turn while ordinary replies do' },
  'wiring/hub.ts': { decision: 'own-chat', reason: 'Passes the chat store to the hub worker, which reads only its own step chats.' },
  'wiring/invites.ts': { decision: 'skips-private', test: 'private invites refuse sharing while ordinary invites retain their title' },
  'wiring/late.ts': { decision: 'local-only', reason: 'Generic late dependency slot peek contains no chat items.' },
  'wiring/picks.ts': { decision: 'local-only', reason: 'Reads message ids and edit times for owner pick cards and screenshots.' },
  'wiring/processes.ts': { decision: 'own-chat', reason: 'Runs the user-selected shell block locally for its originating chat.' },
  'wiring/remembering.ts': { decision: 'skips-private', test: 'private remembering sends only ordinary chat text' },
  'wiring/side.ts': { decision: 'skips-private', test: 'private side questions omit private text and send ordinary text' },
  'wiring/tour.ts': { decision: 'skips-private', test: 'private tours omit private text and send ordinary text' },
  'wiring/twin.ts': {
    decision: 'skips-private',
    test: 'private rating notes remain excluded after deletion and ordinary notes reach the twin'
  },
  'wiring/welcome.ts': { decision: 'local-only', reason: 'Digest including model-written error text ends in the owner browser.' },
  'wiring/workflowTriggers.ts': {
    decision: 'local-only',
    reason: 'Generic dependency peek for file and mail events; chat events have privacy guards.'
  }
}
const root = fileURLToPath(new URL('../../src', import.meta.url))
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []
  )
}
// Conservatively include all peek references, even non-feed slots, so aliasing cannot bypass review.
export function readsItems(text: string): boolean {
  return /\b(?:loadItems|peek)\b/.test(text)
}
it('records every stored and live item reader', () => {
  const readers = files(root)
    .filter((f) => readsItems(readFileSync(f, 'utf8')))
    .map((f) => relative(root, f).replaceAll('\\', '/'))
    .sort()
  for (const file of readers) expect(PRIVATE_READERS[file], `${file}: Decide what this reader does with private chats`).toBeDefined()
  expect(Object.keys(PRIVATE_READERS).sort()).toEqual(readers)
  const tests = files(fileURLToPath(new URL('..', import.meta.url)))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n')
  for (const entry of Object.values(PRIVATE_READERS)) {
    if (entry.decision === 'skips-private') expect(tests).toMatch(new RegExp(`(?:it|test)\\(\\s*['"\x60]${entry.test}['"\x60]`))
    else expect(entry.reason).not.toBe('REVIEW')
  }
})
it('finds aliased reader references', () => {
  for (const text of [
    'const read = store.loadItems',
    'const {loadItems: read} = store',
    'const deps = {items: feed.peek}',
    'const other = feed; other.peek(id)',
    'const {peek: read} = feed'
  ])
    expect(readsItems(text)).toBe(true)
})
