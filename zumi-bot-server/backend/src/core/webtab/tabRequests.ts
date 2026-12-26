import { TAB_RESULT_MS, parseTabResult, type TabCommand, type TabFailure, type TabRequest, type TabResult } from '@zumibot/shared/webTab'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { BoundTabOffer } from './tabOffers'

/** `messageId`: the user's message the turn answers, which the tab came with. */
export interface TabOwner {
  chatId: string
  turnId: string
  agent: () => string
  messageId: string
}
interface Session {
  owner: TabOwner
  offer: BoundTabOffer
  card: (r: TabRequest) => Promise<void>
  request?: TabRequest
  permission?: Promise<boolean>
  answer?: (allow: boolean) => void
  final?: TabFailure
  tail: Promise<unknown>
  waiting?: { id: string; resolve: (r: TabResult) => void }
  timer?: ReturnType<typeof setTimeout>
  published?: Promise<void>
}

/**
 * The tabs in use. A turn's first command shows its card; after Allow its commands go one at a time to the socket that sent the
 * message, and only that socket's results count. Whatever ends the use is final for the turn.
 */
export class TabRequests {
  private readonly sessions = new Set<Session>()
  constructor(private readonly d: { waitMs: number; now(): number; newId(): string; send(connId: string, event: RpcEvent): boolean }) {}
  create(owner: TabOwner, offer: BoundTabOffer, card: (r: TabRequest) => Promise<void>) {
    const s: Session = { owner, offer, card, tail: Promise.resolve() }
    this.sessions.add(s)
    return {
      site: new URL(offer.origin).host,
      run: (command: TabCommand): Promise<TabResult> => {
        const permission = this.permission(s)
        const run = s.tail.then(async (): Promise<TabResult> => {
          if (!(await permission) || s.final) return { ok: false, code: s.final ?? 'interrupted' }
          return new Promise<TabResult>((resolve) => {
            const id = this.d.newId()
            s.waiting = { id, resolve }
            s.timer = setTimeout(() => this.complete(s, { ok: false, code: 'waiting' }), TAB_RESULT_MS)
            if (!this.d.send(offer.connId, { event: 'webtab:command', payload: { key: offer.key, id, command } })) this.end(s, 'ended')
          })
        })
        s.tail = run.catch(() => {})
        return run
      },
      dispose: () => {
        this.end(s, 'interrupted')
        this.sessions.delete(s)
      }
    }
  }
  private permission(s: Session): Promise<boolean> {
    if (s.final) return Promise.resolve(false)
    if (s.permission) return s.permission
    const request: TabRequest = {
      id: this.d.newId(),
      chatId: s.owner.chatId,
      turnId: s.owner.turnId,
      agent: s.owner.agent(),
      site: new URL(s.offer.origin).host,
      createdAt: this.d.now(),
      status: 'pending'
    }
    s.request = request
    s.permission = new Promise((resolve) => {
      s.answer = resolve
    })
    const pendingCard = { ...request }
    s.published = Promise.resolve().then(() => s.card(pendingCard))
    void s.published.catch(() => this.end(s, 'interrupted'))
    s.timer = setTimeout(() => this.end(s, 'expired'), this.d.waitMs)
    return s.permission
  }
  answer(chatId: string, id: string, allow: boolean): boolean {
    const s = [...this.sessions].find(
      (s) => s.request?.id === id && s.owner.chatId === chatId && s.request.status === 'pending' && !s.final
    )
    if (!s) return false
    if (!allow) this.end(s, 'denied')
    else {
      clearTimeout(s.timer)
      s.request!.status = 'allowed'
      void s
        .published!.then(() => s.card({ ...s.request! }))
        .then(() => {
          if (s.final) return
          const begin: RpcEvent = { event: 'webtab:begin', payload: { key: s.offer.key, agent: s.owner.agent() } }
          if (this.d.send(s.offer.connId, begin)) s.answer?.(true)
          else this.end(s, 'ended')
        })
        .catch(() => this.end(s, 'interrupted'))
    }
    return true
  }
  result(connId: string, id: string, raw: unknown): boolean {
    const s = [...this.sessions].find((s) => s.offer.connId === connId && s.waiting?.id === id && !s.final)
    const result = parseTabResult(raw)
    if (!s || !result) return false
    if (!result.ok && ['stopped', 'closed', 'moved', 'ended'].includes(result.code)) this.end(s, result.code, result)
    else this.complete(s, result)
    return true
  }
  ended(connId: string, key: string, code: 'stopped' | 'closed' | 'moved'): void {
    for (const s of this.sessions) if (s.offer.connId === connId && s.offer.key === key) this.end(s, code)
  }
  dropConnection(connId: string): void {
    for (const s of this.sessions) if (s.offer.connId === connId) this.end(s, 'ended')
  }
  private complete(s: Session, r: TabResult): void {
    clearTimeout(s.timer)
    const waiting = s.waiting
    s.waiting = undefined
    waiting?.resolve(r)
  }
  private end(s: Session, code: TabFailure, last: TabResult = { ok: false, code }): void {
    if (s.final) return
    s.final = code
    clearTimeout(s.timer)
    this.complete(s, last)
    if (s.request?.status === 'pending') {
      s.request.status = code === 'denied' || code === 'expired' ? code : 'interrupted'
      void s.published
        ?.catch(() => {})
        .then(() => s.card({ ...s.request! }))
        .catch(() => {})
    }
    s.answer?.(false)
    if (s.request?.status === 'allowed') this.d.send(s.offer.connId, { event: 'webtab:end', payload: { key: s.offer.key } })
  }
}
