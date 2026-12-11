import type { GuestChat } from '@zumibot/shared/invite'
import type { GuestWire } from '@zumibot/shared/rpc'
import type { ChatItem, ItemsPage } from '@zumibot/shared/types'
import { applyPush, emptyChatView, loadedPage, prependPage, skipPush, type ChatViewState } from './chatView'
import { loadFailed, loadStarted, onItemsPush, onLoaded, unsynced, type ItemSync } from './itemSync'

/** One chat the guest holds: its items as the guest feed numbers them, and whether the owner is being waited on. */
export interface GuestChatView {
  view: ChatViewState
  sync: ItemSync
  loaded: boolean // a page landed, or a whole list was pushed
  reload: boolean // a push did not fit, or the socket came back: load again
  error: boolean // the last load failed: not retried until something asks
  waiting: boolean
}

export interface GuestState {
  chats: GuestChat[] // newest first
  views: Record<string, GuestChatView>
  ended: boolean
}

export const emptyGuest: GuestState = { chats: [], views: {}, ended: false }

const emptyView: GuestChatView = { view: emptyChatView, sync: unsynced, loaded: false, reload: false, error: false, waiting: false }

export type GuestAction =
  | { kind: 'push'; push: GuestWire }
  | { kind: 'chats'; chats: GuestChat[] }
  | { kind: 'loadStart'; chatId: string }
  | { kind: 'loaded'; chatId: string; page: ItemsPage }
  | { kind: 'loadFailed'; chatId: string }
  | { kind: 'older'; chatId: string; page: ItemsPage; before: string }
  | { kind: 'resync' }
  | { kind: 'ended' }

const byNewest = (a: GuestChat, b: GuestChat): number => b.updatedAt - a.updatedAt

function withView(s: GuestState, chatId: string, f: (v: GuestChatView) => GuestChatView): GuestState {
  return { ...s, views: { ...s.views, [chatId]: f(s.views[chatId] ?? emptyView) } }
}

function onPush(s: GuestState, p: GuestWire): GuestState {
  switch (p.kind) {
    case 'chat': {
      const rest = s.chats.filter((c) => c.id !== p.chat.id)
      return { ...s, chats: [p.chat, ...rest].sort(byNewest) }
    }
    case 'waiting':
      return withView(s, p.chatId, (v) => ({ ...v, waiting: p.waiting }))
    case 'delta':
      return withView(s, p.chatId, (v) => ({ ...v, view: applyPush(v.view, p) }))
    case 'items':
      return withView(s, p.chatId, (v) => {
        const { next, take, reload } = onItemsPush(v.sync, p, v.loaded)
        // A whole list is the chat's latest: it is as good as a load.
        const whole = take && p.base === null
        return {
          ...v,
          sync: next,
          view: (take ? applyPush : skipPush)(v.view, p),
          loaded: v.loaded || whole,
          reload: v.reload || reload
        }
      })
  }
}

/** Pure state of the guest page: the pushes and loads of the guest socket, applied the way the owner app applies its own. */
export function guestReducer(s: GuestState, a: GuestAction): GuestState {
  // Nothing revives an ended invite.
  if (s.ended) return s
  switch (a.kind) {
    case 'ended':
      return { ...s, ended: true }
    case 'push':
      return onPush(s, a.push)
    case 'chats':
      return { ...s, chats: [...a.chats].sort(byNewest) }
    case 'loadStart':
      return withView(s, a.chatId, (v) => ({ ...v, sync: loadStarted(v.sync), reload: false, error: false }))
    case 'loaded':
      return withView(s, a.chatId, (v) => {
        const { next, take, reload } = onLoaded(v.sync, a.page.seq, a.page.start)
        return { ...v, sync: next, view: take ? loadedPage(v.view, a.page) : v.view, loaded: true, error: false, reload }
      })
    case 'loadFailed':
      return withView(s, a.chatId, (v) => ({ ...v, sync: loadFailed(v.sync), error: true }))
    case 'older':
      return withView(s, a.chatId, (v) => ({ ...v, view: prependPage(v.view, a.page, a.before) }))
    case 'resync': {
      const views: Record<string, GuestChatView> = {}
      // A chat whose load failed (the socket dropped mid-load) is asked again too, or it would stay blank for good.
      for (const [id, v] of Object.entries(s.views)) views[id] = { ...v, reload: v.reload || v.loaded || v.error, error: false }
      return { ...s, views }
    }
  }
}

const WAITING_FALLBACK = 'Waiting for the owner to approve a step'

/** The line shown while the owner is waited on: the server's own wording (its held notice), else a fixed one. */
export function waitingLine(items: readonly ChatItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it?.type === 'notice' && it.kind === 'held') return it.text
  }
  return WAITING_FALLBACK
}

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`

/** "expires in 6 days", "…3 hours", "…12 minutes": the largest whole unit; under a minute counts as one minute. */
export function expiresLabel(expiresAt: number, now: number): string {
  const left = expiresAt - now
  if (left <= 0) return 'expired'
  if (left >= DAY) return `expires in ${plural(Math.floor(left / DAY), 'day')}`
  if (left >= HOUR) return `expires in ${plural(Math.floor(left / HOUR), 'hour')}`
  return `expires in ${plural(Math.max(1, Math.floor(left / MIN)), 'minute')}`
}
