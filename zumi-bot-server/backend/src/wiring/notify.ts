import type { ChatPush } from '@zumibot/shared/types'
import { ReadMarks } from '../core/chat/readMarks'
import { NotifyService, type NotifyTarget } from '../core/notify/notifyService'
import { NotifyStore } from '../core/notify/notifyStore'
import { Presence } from '../core/notify/presence'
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
  // Slots filled by later areas. Targets: once the channel services exist; notifications read them per event.
  let notifyTargets: NotifyTarget[] = []
  // The board's service, built further down; a push before that has no card to move.
  let todoPush: ((p: ChatPush) => void) | null = null
  // The channel services, which need the handlers, built near the end.
  let channelPush: ((p: ChatPush) => void) | null = null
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
    targets: () => notifyTargets
  })
  const push = (payload: ChatPush): void => {
    channelPush?.(payload)
    needs.runner().chatPush(payload)
    needs.workflowRunner().chatPush(payload)
    notify.chatPush(payload)
    todoPush?.(payload)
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
    presence,
    notify,
    push,
    reads,
    setNotifyTargets: (t: NotifyTarget[]) => void (notifyTargets = t),
    setTodoPush: (fn: (p: ChatPush) => void) => void (todoPush = fn),
    setChannelPush: (fn: (p: ChatPush) => void) => void (channelPush = fn)
  }
}
