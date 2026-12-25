import type { AutopilotShiftLine } from '@zumibot/shared/inbox'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { INBOX } from '@zumibot/shared/appPaths'
import { openGivableAgents } from '@zumibot/shared/givable'
import { shiftHeadline, shiftTitle } from '@zumibot/shared/nightShift'
import type { GitChanges } from '@zumibot/shared/types'
import type { AgentStore } from '../core/agents/agentStore'
import type { SpendCaps } from '../core/caps/spendCaps'
import { scrubOutbound } from '../core/channels/channelScrub'
import type { ChatService } from '../core/chat/chatService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { PrWatcher } from '../core/github/prWatcher'
import type { PullRequests } from '../core/github/pullRequests'
import { NightShift } from '../core/nightShift/nightShift'
import { NIGHT_SHIFT_FILE, NightShiftStore } from '../core/nightShift/nightShiftStore'
import { shiftLines } from '../core/nightShift/shiftLines'
import type { NotifyService, NotifyShiftReport } from '../core/notify/notifyService'
import type { ChatStore } from '../core/store/chatStore'
import type { TodoService } from '../core/todos/todoService'
import type { VaultStore } from '../core/vault/vaultStore'
import type { BoardWork, createHandlers } from '../rpc/handlers'
import type { WiringContext } from './context'

/** Night Shift's switches and open shift, loaded before the hub serves (start() does not read them). */
export async function wireNightShiftStore(ctx: Pick<WiringContext, 'dataDir'>) {
  const nightShiftStore = new NightShiftStore(join(ctx.dataDir, NIGHT_SHIFT_FILE))
  await nightShiftStore.load() // start() does not read it: the hub must not serve before the switches are known
  return { nightShiftStore }
}

export interface NightShiftNeeds {
  agents: AgentStore
  chats: ChatStore
  chatService: ChatService
  todos: TodoService
  tasks: TaskQueue
  spendCaps: SpendCaps
  nightShiftStore: NightShiftStore
  notify: NotifyService
  pullRequests: PullRequests
  prWatcher: PrWatcher
  vault: VaultStore
  capsTimeZone: () => Promise<string>
  inboxChanged: () => void
  // wireNotify's late slot: its pushes stay silent for a shift's chats.
  setInShift: (fn: (chatId: string) => boolean) => void
  // Late, like handlers below: createHandlers hands the board's work over once the board's services exist.
  boardWork: () => BoardWork | null
  handlers: () => ReturnType<typeof createHandlers>
  // Autopilot (autopilot.md): built earlier; a night run starts when a shift opens and has a line in its report.
  autopilot?: { nightOpened(shiftId: string): void; shiftLines(shiftId: string): AutopilotShiftLine[] }
  /** This server's board is its hub's: its own Night Shift opens no shift and starts no card (hub.md). */
  paused?: () => boolean
  /** Also told of each change (the hub wakes its paired servers' long-polls). */
  alsoChanged?: () => void
}

/** Night Shift (docs/architecture/night-shift.md): works the board's cards while the user is away, and files its report to the Inbox and channels. */
export function wireNightShift(ctx: Pick<WiringContext, 'config' | 'broadcast'>, needs: NightShiftNeeds) {
  const { config } = ctx
  const {
    agents,
    chats,
    chatService,
    todos,
    tasks,
    spendCaps,
    nightShiftStore,
    notify,
    pullRequests,
    prWatcher,
    vault,
    capsTimeZone,
    inboxChanged,
    setInShift,
    boardWork,
    handlers
  } = needs
  // A filed report as a channel shows it, read live (each card's diff): at filing, and in the quiet-hours summary.
  const shiftReport = async (id: string): Promise<NotifyShiftReport | null> => {
    const entry = (await nightShift.reports()).find((e) => e.id === id)
    if (!entry) return null
    const lines = await shiftLines(entry, {
      items: async () => (await todos.list(null)).items,
      chat: (cid) => chats.get(cid),
      isRunning: (cid) => chatService.isRunning(cid),
      pending: () => chatService.pendingCounts(),
      changes: async (cid) => ((await handlers()['chats:gitChanges'](cid, 'base')) as GitChanges | null) ?? null,
      scrub: (t) => scrubOutbound(t, vault.secrets())
    })
    // The report's Inbox page, where the VPS is reachable from a phone; Local mode has no public address.
    const url = config.mode === 'vps' && config.origin ? `${config.origin}${INBOX}/${encodeURIComponent(id)}` : null
    return { entry, lines, url }
  }
  const nightShift = new NightShift({
    store: nightShiftStore,
    items: async () => (await todos.list(null)).items,
    work: () => {
      const w = boardWork()
      if (!w) throw new Error('Night Shift started before the board was ready')
      return w
    },
    markShift: async (id, s) => void (await todos.userMarkShift(id, s)),
    chat: (id) => chats.get(id),
    isRunning: (id) => chatService.isRunning(id),
    pending: () => chatService.pendingCounts(),
    anyLimitWait: async () => (await chats.list()).some((m) => m.resume !== undefined),
    tripped: (names) => spendCaps.over(names),
    givable: async () => new Set(openGivableAgents(await agents.list()).map((a) => a.name)),
    spent: (ref) => spendCaps.shiftSpent(ref),
    resume: (id) => tasks.resumePaused(id),
    prs: pullRequests,
    watch: (meta, o) => prWatcher.watch(meta, o),
    submit: (chatId, text, via) => tasks.submit(chatId, text, [], undefined, via.messageId, undefined, undefined, 'shift'),
    timeZone: capsTimeZone,
    filed: (r) => {
      inboxChanged() // the report is an Inbox message
      const summary = r.summary
      if (!summary) return
      // The same title and headline the Inbox entry shows; a failed zone read must not undo the filing.
      void capsTimeZone().then(
        (tz) =>
          notify.shiftReport({
            shiftId: r.id,
            title: shiftTitle(r.startedAt, tz),
            body: shiftHeadline(summary, r.costUsd ?? 0),
            // Built only when a channel with the toggle on asks: it reads each card's diff.
            report: () => shiftReport(r.id)
          }),
        () => undefined
      )
    },
    changed: () => {
      ctx.broadcast({ event: 'nightShift:changed', payload: {} })
      needs.alsoChanged?.()
    },
    ...(needs.paused ? { paused: needs.paused } : {}),
    opened: (r) => needs.autopilot?.nightOpened(r.id),
    autopilotLines: (shiftId) => needs.autopilot?.shiftLines(shiftId) ?? [],
    now: () => Date.now(),
    newId: () => randomUUID(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    // Only the code: an error message can name the data folder or carry git's output.
    log: (what, e) => {
      const code = (e as { code?: unknown } | null)?.code
      console.error(what, typeof code === 'string' ? code : 'error')
    }
  })
  setInShift((chatId) => nightShift.inShift(chatId))
  return { nightShift, shiftReport }
}
