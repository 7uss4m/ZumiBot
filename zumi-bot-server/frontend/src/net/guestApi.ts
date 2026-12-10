import { GUEST_WS, type GuestChat, type GuestMe } from '@zumibot/shared/invite'
import type { GuestWire } from '@zumibot/shared/rpc'
import type { ConnectionStatus, ItemsPage, QuestionAnswers } from '@zumibot/shared/types'
import { createRpcClient } from './rpc'

/** What the guest page can ask of the server: the eight guest:* methods, and nothing of the owner's `ZumiBotApi`. */
export interface GuestApi {
  me(): Promise<GuestMe>
  chats(): Promise<GuestChat[]>
  newChat(): Promise<GuestChat>
  items(chatId: string, before?: string, until?: string): Promise<ItemsPage>
  send(chatId: string, text: string): Promise<void>
  stop(chatId: string): Promise<void>
  answerQuestions(chatId: string, requestId: string, answers: QuestionAnswers | null): Promise<void> // null = Skip
  answerPlan(chatId: string, requestId: string, approve: boolean, feedback?: string): Promise<void>
  onPush(cb: (p: GuestWire) => void): () => void
  /** The invite ended (revoked, expired): fires once, and the socket does not reconnect. */
  onEnded(cb: () => void): () => void
  onStatus(cb: (s: ConnectionStatus) => void): () => void
  status(): ConnectionStatus
  checkAlive(): void
}

// A relative path becomes this page's own ws(s) address; WebSocket itself takes only absolute URLs in older browsers.
const absolute = (url: string): string =>
  url.startsWith('/') && typeof location !== 'undefined'
    ? `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${url}`
    : url

export function createGuestApi(
  url: string = GUEST_WS,
  o: { WebSocketImpl?: typeof WebSocket; backoffMs?: (attempt: number) => number } = {}
): GuestApi {
  const ended = new Set<() => void>()
  let ending = false
  const rpc = createRpcClient({
    url: absolute(url),
    ...(o.WebSocketImpl ? { WebSocketImpl: o.WebSocketImpl } : {}),
    ...(o.backoffMs ? { backoffMs: o.backoffMs } : {}),
    onSignedOut: () => {
      ending = true
      for (const cb of [...ended]) cb()
    }
  })
  const call = <T>(method: string, ...args: unknown[]): Promise<T> => rpc.call(method, args) as Promise<T>
  return {
    me: () => call('guest:me'),
    chats: () => call('guest:chats'),
    newChat: () => call('guest:newChat'),
    items: (chatId, before, until) => {
      // Only what was given goes over the wire, so a bare call is `[chatId]`.
      const args: unknown[] = [chatId]
      if (before !== undefined || until !== undefined) args.push(before)
      if (until !== undefined) args.push(until)
      return call('guest:items', ...args)
    },
    send: (chatId, text) => call('guest:send', chatId, text),
    stop: (chatId) => call('guest:stop', chatId),
    answerQuestions: (chatId, requestId, answers) => call('guest:answerQuestions', chatId, requestId, answers),
    answerPlan: (chatId, requestId, approve, feedback) =>
      call('guest:answerPlan', chatId, requestId, approve, ...(feedback !== undefined ? [feedback] : [])),
    onPush: (cb) => rpc.on('guest:push', cb as (p: never) => void),
    onEnded(cb) {
      // Subscribing after the end still hears it, so a late subscriber never shows a dead page as live.
      if (ending) queueMicrotask(cb)
      ended.add(cb)
      return () => void ended.delete(cb)
    },
    onStatus: (cb) => rpc.onStatus(cb),
    status: () => rpc.status(),
    checkAlive: () => rpc.checkAlive()
  }
}
