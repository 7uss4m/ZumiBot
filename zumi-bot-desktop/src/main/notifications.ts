import { DESKTOP_TEXT_MAX, safeOpenPath, type DesktopNotification, type DesktopNotificationTarget } from '@zumibot/shared/desktop'
import { NOTIFY_KINDS, type NotifyPayloadKind } from '@zumibot/shared/notify'

const MAX_SHOWN = 100 // a bound on what a page can pile up in the OS notification list
// The shared list, so a new payload kind is never silently dropped here.
const KINDS: readonly NotifyPayloadKind[] = NOTIFY_KINDS

export interface NotificationLike {
  show(): void
  close(): void
  on(e: 'click', cb: () => void): void
}

interface Entry {
  notification: NotificationLike
  server: string
  chatId: string | null
  open: string | null
  kind: NotifyPayloadKind
}

/** A server's label leads the title so notifications from several servers tell apart; the result stays within the page's own cap. */
export function notificationTitle(title: string, label: string | null): string {
  return (label === null ? title : `${label} · ${title}`).slice(0, DESKTOP_TEXT_MAX)
}

export function createDesktopNotifier(o: {
  create(opts: { title: string; body: string; silent: boolean }): NotificationLike
  onClick(server: string, chatId: string | null, open: string | null): void
}): {
  show(server: string, n: DesktopNotification): void
  close(server: string, chatId: string, waitingOnly: boolean): void
  closeTag(server: string, tag: string): void
  closeServer(server: string): void
  closeAll(): void
} {
  // Map order is insertion order, so the first key is the oldest. Keys are `${server}:${tag}`, so two servers never replace each other.
  const entries = new Map<string, Entry>()

  const drop = (key: string): void => {
    const e = entries.get(key)
    if (!e) return
    entries.delete(key)
    e.notification.close()
  }

  return {
    show(server, n) {
      const key = `${server}:${n.tag}`
      drop(key) // the replacement goes to the end of the order, not the old slot
      const notification = o.create({ title: n.title, body: n.body, silent: false })
      const entry: Entry = { notification, server, chatId: n.chatId, open: n.open ?? null, kind: n.kind }
      notification.on('click', () => {
        // A click on an already replaced notification must not drop its replacement.
        if (entries.get(key) === entry) entries.delete(key)
        o.onClick(server, n.chatId, entry.open)
      })
      entries.set(key, entry)
      notification.show()
      while (entries.size > MAX_SHOWN) drop(entries.keys().next().value as string)
    },
    close(server, chatId, waitingOnly) {
      for (const [key, e] of [...entries]) {
        if (e.server === server && e.chatId === chatId && (!waitingOnly || e.kind === 'waiting')) drop(key)
      }
    },
    // A workflow run's notification has no chat: it is closed by its tag.
    closeTag(server, tag) {
      drop(`${server}:${tag}`)
    },
    closeServer(server) {
      for (const [key, e] of [...entries]) {
        if (e.server !== server) continue
        try {
          drop(key)
        } catch {
          // One bad notification must not keep the rest open.
        }
      }
    },
    closeAll() {
      for (const key of [...entries.keys()]) {
        try {
          drop(key)
        } catch {
          // One bad notification must not keep the rest open.
        }
      }
    }
  }
}

/** Page input is untyped: only short strings and a known kind pass, as a copy without extra fields. */
export function checkDesktopNotification(v: unknown): DesktopNotification | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  const short = (x: unknown): x is string => typeof x === 'string' && x.length <= DESKTOP_TEXT_MAX
  const { tag, chatId, kind, title, body } = r
  if (!short(tag) || tag === '' || !short(title) || !short(body)) return null
  if (chatId !== null && !short(chatId)) return null
  if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) return null
  const out: DesktopNotification = { tag, chatId, kind: kind as NotifyPayloadKind, title, body }
  // A bad path only loses the click target, not the notification.
  const open = safeOpenPath(r.open)
  if (open !== null) out.open = open
  return out
}

/**
 * A click can arrive before the page has subscribed (the window was just restored, or is still loading):
 * the latest one is held and delivered once the page signals it is ready. `reset` on every new document.
 */
export function createClickRelay(send: (t: DesktopNotificationTarget) => void): {
  click(chatId: string | null, open?: string | null): void
  ready(): void
  reset(): void
} {
  let isReady = false
  let held: DesktopNotificationTarget | null = null
  return {
    click(chatId, open = null) {
      if (isReady) send({ chatId, open })
      else held = { chatId, open }
    },
    ready() {
      isReady = true
      const h = held
      held = null
      if (h) send(h)
    },
    reset() {
      isReady = false
    }
  }
}
