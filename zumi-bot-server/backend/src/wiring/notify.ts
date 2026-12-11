import { currentDailyWindow } from '@zumibot/shared/dailyWindow'
import type { ChatPush } from '@zumibot/shared/types'
import { ReadMarks } from '../core/chat/readMarks'
import { NotifyService, type NotifyTarget, type QuietSources } from '../core/notify/notifyService'
import { NotifyStore } from '../core/notify/notifyStore'
import { Presence } from '../core/notify/presence'
import { QuietStore } from '../core/notify/quietStore'
import { routineErrored } from '../core/notify/quietSummary'
import { QuietTimer } from '../core/notify/quietTimer'
import { sendPush } from '../core/notify/pushSender'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { ItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'

export interface NotifyNeeds {
  chats: ChatStore
  routineStore: RoutineStore
  feed: ItemsFeed
  // Late: both are built long after push, which only runs once a chat changes (never before the server listens).
  runner: () => Pick<RoutineRunner, 'routineOfChat' | 'chatPush'>
  workflowRunner: () => Pick<WorkflowRunner, 'chatPush'>
  // Guests (docs/architecture/invites.md): gets the RAW push, before the owner's feed numbers it; the guest hub filters and numbers its own.
  guestPush(p: ChatPush): Promise<void>
}

/**
 * Notifications (docs/architecture/notifications.md), presence, read marks, and `push`: the one fan-out every chat change
 * goes through (channels, routines, workflows, notifications, the board, then every tab).
 */
export function wireNotify(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'broadcast' | 'sendTo' | 'sessionValid'>, needs: NotifyNeeds) {
  const { config } = ctx
  const { chats, feed } = needs
  // Presence and the service need each other, and both need the hub: closures keep the construction order free.
  const notifyStore = new NotifyStore(ctx.dataDir)
  // The schedule, read per event by the blocking check, and the summary's mark; the summary timer re-arms on each save.
  const quietStore = new QuietStore(ctx.dataDir)
  // Slots filled by later areas. Targets: once the channel services exist; notifications read them per event.
  let notifyTargets: NotifyTarget[] = []
  // The board's service, built further down; a push before that has no card to move.
  let todoPush: ((p: ChatPush) => void) | null = null
  // The channel services, which need the handlers, built near the end.
  let channelPush: ((p: ChatPush) => void) | null = null
  // Website embeds listen only while a visitor's stream is open (EmbedService), so the set is empty almost always.
  const pushListeners = new Set<(p: ChatPush) => void>()
  // Night Shift is built after this; before it exists no chat is in a shift.
  let inShift: ((chatId: string) => boolean) | null = null
  // The zone is caps' (built after this): until it is set, the server's own, never "no quiet".
  let timeZone: () => Promise<string> = async () => Intl.DateTimeFormat().resolvedOptions().timeZone
  // The summary's sources from the board and Night Shift, both built after this; until set, the summary has nothing to say.
  let laterSources: Pick<QuietSources, 'cardQuestions' | 'reports' | 'shiftChats' | 'shiftReport'> | null = null
  const presence = new Presence({
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    onStarted: (c) => {
      notify.started(c)
      void reads.started(c)
    },
    onStopped: (c) => {
      notify.stopped(c)
      void reads.stopped(c)
    },
    onOpened: (c, at) => {
      void reads.opened(c, at)
    }
  })
  const notify = new NotifyService({
    store: notifyStore,
    presence,
    mode: config.mode,
    subject: () => config.origin,
    chats,
    routines: needs.routineStore,
    routineOfChat: (id) => needs.runner().routineOfChat(id),
    sessionValid: (k) => ctx.sessionValid(k),
    sendTo: (connId, e) => ctx.sendTo(connId, e),
    broadcast: (e) => ctx.broadcast(e),
    send: (o) => sendPush({ ...o, fetch, now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }),
    now: () => Date.now(),
    log: (line) => console.error(line),
    targets: () => notifyTargets,
    inShift: (id) => inShift?.(id) ?? false,
    quietNow: async () => {
      const s = await quietStore.settings()
      return s.enabled ? currentDailyWindow(s, await timeZone(), Date.now()) : null
    },
    quiet: {
      chats: async () => {
        const [metas, runs] = await Promise.all([chats.list(), needs.routineStore.runs()])
        const errored = routineErrored(runs)
        return metas.map((m) => ({
          id: m.id,
          title: m.title,
          replyAt: m.replyAt,
          seenAt: m.seenAt,
          mark: m.mark,
          muted: m.muted,
          workflow: m.workflow,
          asked: m.asked,
          routineErrored: errored(m)
        }))
      },
      cardQuestions: async () => (laterSources ? laterSources.cardQuestions() : []),
      reports: async (since) => (laterSources ? laterSources.reports(since) : []),
      shiftChats: async (since) => (laterSources ? laterSources.shiftChats(since) : new Set<string>()),
      shiftReport: async (id) => (laterSources ? laterSources.shiftReport(id) : null)
    }
  })
  // Started by app.ts once caps' zone is set and the channels run, so a summary due at start-up reaches them too.
  const quietTimer = new QuietTimer({
    settings: () => quietStore.settings(),
    timeZone: () => timeZone(),
    now: () => Date.now(),
    lastSummaryAt: () => quietStore.lastSummaryAt(),
    setLastSummaryAt: (at) => quietStore.setLastSummaryAt(at),
    fire: (w) => notify.quietEnded(w),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    log: (line) => console.error(line)
  })
  quietStore.onChange(() => void quietTimer.changed())
  const push = (payload: ChatPush): void => {
    channelPush?.(payload)
    needs.runner().chatPush(payload)
    needs.workflowRunner().chatPush(payload)
    notify.chatPush(payload)
    todoPush?.(payload)
    // Before the owner's feed numbers it, never through ctx.broadcast: a guest only ever gets what guestPush lets through.
    void needs.guestPush(payload)
    for (const fn of [...pushListeners]) {
      try {
        fn(payload)
      } catch {
        /* a listener must not stop the push reaching the tabs */
      }
    }
    ctx.broadcast({ event: 'chats:push', payload: feed.wire(payload) })
  }
  // Declared after push, which it needs; presence only calls it later, from a timer or a socket.
  const reads = new ReadMarks({
    store: chats,
    lookingAt: (c) => presence.lookingAt(c),
    push,
    now: () => Date.now(),
    log: (line) => console.error(line)
  })
  return {
    notifyStore,
    quietStore,
    quietTimer,
    presence,
    notify,
    push,
    reads,
    /** A listener of every chat push, until the returned function is called. */
    onPush: (fn: (p: ChatPush) => void): (() => void) => {
      pushListeners.add(fn)
      return () => void pushListeners.delete(fn)
    },
    setNotifyTargets: (t: NotifyTarget[]) => void (notifyTargets = t),
    setTodoPush: (fn: (p: ChatPush) => void) => void (todoPush = fn),
    setChannelPush: (fn: (p: ChatPush) => void) => void (channelPush = fn),
    setInShift: (fn: (chatId: string) => boolean) => void (inShift = fn),
    setTimeZone: (fn: () => Promise<string>) => void (timeZone = fn),
    setQuietSources: (src: Pick<QuietSources, 'cardQuestions' | 'reports' | 'shiftChats' | 'shiftReport'>) => void (laterSources = src)
  }
}
