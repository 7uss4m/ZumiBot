import { CI_FIX_MAX, PR_GRACE_MS, prFenceOpen, type ShiftCard, type ShiftRecord } from '@zumibot/shared/nightShift'
import { statusOf, type TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPr } from '@zumibot/shared/types'
import { isDirtyRefusal, type PullRequests } from '../github/pullRequests'
import type { SubmitVia } from '../todos/taskCards'
import type { NightShiftStore } from './nightShiftStore'

export const PR_FOOTER = 'Opened by ZumiBot Night Shift'
export const NUDGE_TEXT = 'Commit all your changes on this branch, then call `ready_for_review` again.'
const MESSAGES_KEPT = 20

// The first line only, and not too long: an error can carry a path or git's whole output.
export const sentence = (e: unknown, fallback = 'The start failed.'): string =>
  (e instanceof Error ? e.message : fallback).split('\n')[0].slice(0, 200)

export interface ShiftPrsDeps {
  store: Pick<NightShiftStore, 'settings' | 'open' | 'get' | 'update' | 'ownIds'>
  items(): Promise<TodoItem[]>
  chat(id: string): Promise<ChatMeta | null>
  prs: Pick<PullRequests, 'draftPr' | 'createPr' | 'pushBranch' | 'sendCheck'>
  /** Arms the PR watcher; the meta must be the one read before the push or create. */
  watch(meta: ChatMeta, o: { graceMs: number }): void
  submit(chatId: string, text: string, via: SubmitVia): Promise<unknown>
  /** A message id for one of the shift's sends, known to the caps from now on (NightShift.sendOf). */
  via(shiftId: string, ids: string[]): SubmitVia
  changed(): void
  log(what: string, e: unknown): void
}

interface Hit {
  item: TodoItem
  rec: ShiftRecord
  sc: ShiftCard
}

/**
 * The fenced PR exception of Night Shift: open or push the PR of a shift card that reaches In review, nudge once about a
 * dirty tree, feed failing checks back at most CI_FIX_MAX times. Only for cards the fence lets through (`prFenceOpen`),
 * and every push goes through `PullRequests`, which refuses the default branch and never forces. Nothing here runs on
 * NightShift's queue: a push can take minutes, and the shift's ticks must not wait for it. Store writes are one
 * synchronous read-modify-write each, so they do not interleave.
 */
export class ShiftPrs {
  // One PR step per chat at a time: a second In review while the first still pushes waits for it.
  private readonly chains = new Map<string, Promise<void>>()

  constructor(private readonly d: ShiftPrsDeps) {}

  /** A turn of a shift chat ended with its card In review: open or push the PR. */
  turnEnded(chatId: string): Promise<void> {
    return this.chained(chatId, async () => {
      const hit = await this.hit((i) => i.task?.chatId === chatId && statusOf(i) === 'review')
      if (hit) await this.step(hit, chatId)
    })
  }

  /** The user kept an attempt: the winner's chat steps like a task chat that reached In review. */
  kept(todoId: string, chatId: string): Promise<void> {
    return this.chained(chatId, async () => {
      const hit = await this.hit((i) => i.id === todoId && i.task?.chatId === chatId)
      if (hit) await this.step(hit, chatId)
    })
  }

  /** The watcher read new checks. Sent only while the shift is open: a morning fix pushes but gets no CI fix. */
  prChanged(chatId: string, pr: ChatPr): Promise<void> {
    // A merged or closed PR keeps its last rollup: it must not draw a CI send.
    const failing = pr.state === 'open' && pr.checks?.status === 'failing' ? pr.checks.failing[0] : undefined
    if (!failing || !this.d.store.settings().sendFailingChecks) return Promise.resolve()
    return this.chained(chatId, async () => {
      const hit = await this.hit((i) => i.task?.chatId === chatId)
      if (!hit || hit.rec.endedAt !== null || hit.sc.ciSends >= CI_FIX_MAX) return
      const ids: string[] = []
      const via = this.d.via(hit.rec.id, ids)
      // Counted before the send, so a send that fails is not retried without limit.
      await this.patch(hit, (c) => ({ ...c, ciSends: c.ciSends + 1, messageIds: [...c.messageIds, ...ids].slice(-MESSAGES_KEPT) }))
      await this.d.prs.sendCheck(chatId, failing.name, via)
    })
  }

  private chained(chatId: string, work: () => Promise<void>): Promise<void> {
    const run = (this.chains.get(chatId) ?? Promise.resolve()).then(work).catch((e) => this.d.log('night shift PR step failed:', e))
    this.chains.set(chatId, run)
    void run.then(() => {
      if (this.chains.get(chatId) === run) this.chains.delete(chatId)
    })
    return run
  }

  /** The card the match finds, when the fence is open for it and the shift still holds it. */
  private async hit(match: (i: TodoItem) => boolean): Promise<Hit | null> {
    const item = (await this.d.items()).find(match)
    // A Done card keeps no claim on the fence, even if a mark is left on it.
    if (!item || item.done !== null || !item.shift) return null
    const rec = this.d.store.get(item.shift.id)
    if (!prFenceOpen(item, this.d.store.ownIds(), this.d.store.settings(), rec?.startedBy)) return null
    const sc = rec?.cards.find((c) => c.todoId === item.id)
    return rec && sc ? { item, rec, sc } : null
  }

  private async patch(h: Hit, fn: (c: ShiftCard) => ShiftCard): Promise<void> {
    await this.d.store.update(h.rec.id, (r) => ({ ...r, cards: r.cards.map((c) => (c.todoId === h.sc.todoId ? fn(c) : c)) }))
    this.d.changed()
  }

  private async step(h: Hit, chatId: string): Promise<void> {
    const { prs } = this.d
    // Before the push: the watcher's grace compares the rollup against this meta's checks.
    const pre = await this.d.chat(chatId)
    // A cap or hand pause ends the run as a good one, with the card In review: the work is not done, so no PR.
    if (!pre || pre.pause !== undefined) return
    try {
      let watched: ChatMeta
      let state: 'opened' | 'pushed'
      if (!pre.pr) {
        const draft = await prs.draftPr(chatId)
        // A dirty tree is createPr's to refuse (and ours to nudge); any other refusal is the line itself.
        if (draft.refusal !== undefined && draft.dirty === 0) return await this.refused(h, draft.refusal)
        const created = await prs.createPr(chatId, { title: draft.title, body: draft.body, draft: false, footer: PR_FOOTER })
        // The watch needs the PR it will read; a chat without one is never watched.
        watched = { ...pre, pr: created }
        state = 'opened'
      } else if (pre.pr.state === 'open') {
        await prs.pushBranch(chatId)
        watched = pre
        state = 'pushed'
      } else return
      this.d.watch(watched, { graceMs: PR_GRACE_MS })
      await this.patch(h, (c) => ({ ...c, pr: { state } }))
    } catch (e) {
      // Read again: the shift may have closed, or the card been nudged, during a long push.
      const now = this.d.store.get(h.rec.id)
      const card = now?.cards.find((c) => c.todoId === h.sc.todoId)
      if (isDirtyRefusal(e) && now?.endedAt === null && card && !card.nudged) return await this.nudge(h, chatId)
      await this.refused(h, sentence(e, 'The pull request could not be opened.'))
    }
  }

  private async nudge(h: Hit, chatId: string): Promise<void> {
    const ids: string[] = []
    const via = this.d.via(h.rec.id, ids)
    await this.patch(h, (c) => ({ ...c, nudged: true, messageIds: [...c.messageIds, ...ids].slice(-MESSAGES_KEPT) }))
    // Resolves when the agent's turn ends, so it is never awaited.
    void this.d.submit(chatId, NUDGE_TEXT, via).catch((e) => this.d.log('night shift nudge failed:', e))
  }

  private refused(h: Hit, line: string): Promise<void> {
    return this.patch(h, (c) => ({ ...c, pr: { state: 'refused', line } }))
  }
}
