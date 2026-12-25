import { promises as fs } from 'node:fs'
import { randomInt } from 'node:crypto'
import {
  PICK_ID_RE,
  PICK_RELOAD_WAIT_MS,
  PICK_SETTLE_MS,
  pageOf,
  pickBlock,
  pickShotName,
  shotUrl,
  type PickCard,
  type PickChip,
  type PickMark,
  type PickNote,
  type PickRole
} from '@zumibot/shared/picks'
import type { ChatItem } from '@zumibot/shared/types'
import type { BrowserResult } from '@zumibot/shared/browser'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { BrowserManager } from '../browser/browserManager'
import type { BrowserShots } from '../browser/browserShots'
import type { CleanPick } from '../browser/browserPick'
import { scrubBrowserResult } from '../vault/scrub'
import type { PickRecord, PickStore } from './pickStore'

/** What the after-shot needs of the browser manager. */
export type PickBrowser = Pick<BrowserManager, 'pickShot' | 'waitForLoad'>

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
/** 12 lowercase alphanumerics (PICK_ID_RE), from the system's random source: an id is never guessable or a path. */
const newId = (): string => Array.from({ length: 12 }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join('')

export interface PickServiceDeps {
  store: PickStore
  shots: BrowserShots
  attachments: Pick<AttachmentStore, 'stageBytes' | 'discard'>
  /** A getter: the browser manager records picks through this service, so it is built after it. */
  browser: () => PickBrowser
  items(chatId: string): Promise<ChatItem[]>
  running(chatId: string): boolean
  broadcast(chatId: string): void
  /** Whether the chat still exists: a pick that lands after its chat was deleted must not bring its folder back. */
  chatExists(chatId: string): Promise<boolean>
  /** The vault's secrets as they are now, for the scrub at send. Absent: nothing to scrub. */
  secrets?(): { values: string[]; cards: string[] }
  now(): number
}

export const PICK_GONE = 'Picked element is no longer available'
// What a failed card says: fixed sentences, since a failure's own message may carry page text or a path.
const SHOT_FAILED = 'The after-shot could not be taken'
const SHOT_INTERRUPTED = 'The after-shot was interrupted'
const SHOT_FAILURES: Record<string, string> = {
  busy: 'Browser busy',
  waiting_for_user: 'Browser is waiting for user action',
  no_element: 'The element and its area are empty on the page now',
  dialog_interrupted: 'A page dialog opened during the shot',
  image_too_large: 'The shot is over 5 MiB',
  too_many_shots: 'This chat already keeps the most screenshots it can',
  unavailable: 'Browser unavailable',
  tab_limit: 'Browser tab limit reached',
  stale_profile: 'The browser profile is gone'
}
// A code is the browser's own word, so it is looked up by own key only: `constructor` or `toString` is no sentence.
const shotFailure = (code: unknown): string =>
  typeof code === 'string' && Object.hasOwn(SHOT_FAILURES, code) ? SHOT_FAILURES[code] : SHOT_FAILED
type ReloadOutcome = 'loaded' | 'timeout' | 'closed'
/** What a pick's record keeps of the message that sent it, for the Changes panel's card. */
const MESSAGE_TEXT_MAX = 200

/** Picked elements of a chat: kept when picked, frozen into the message when sent, shot again after the turn. */
export class PickService {
  // One send at a time per chat: the check that a pick is unsent and the write that marks it sent must not interleave.
  private readonly sends = new Map<string, Promise<unknown>>()
  // After-shots: one run per chat (a later idle during a run asks for one more pass), one shot per pick, and an end for shutdown.
  private readonly runs = new Map<string, Promise<void>>()
  private readonly again = new Set<string>()
  private readonly shooting = new Set<string>()
  private readonly stop = new AbortController()

  constructor(private readonly d: PickServiceDeps) {}

  /**
   * Keeps one picked element: its crop as the "before" shot and its record. Shot refusals (`too_many_shots`, ...) pass through
   * as thrown, and a record that cannot be written takes its crop away again. `own`: from the user's own Chrome, whose picture
   * may be left out (`base64` null).
   */
  async record(
    chatId: string,
    profile: { id: string; agent: string } | 'own',
    element: Omit<CleanPick, 'base64'> & { base64: string | null }
  ): Promise<PickChip> {
    // The shot store makes a chat's folder when it saves: a chat deleted while the user picked must not get one back.
    if (!(await this.d.chatExists(chatId))) throw new Error('no_chat')
    // Unsent picks of earlier days go first, so a chat that picks a lot never runs into the shot cap for them.
    for (const gone of await this.d.store.prune(chatId, this.d.now())) {
      await this.d.shots.remove(chatId, pickShotName(gone, 'before'))
      await this.d.shots.remove(chatId, pickShotName(gone, 'after'))
    }
    const id = newId()
    const name = pickShotName(id, 'before')
    if (element.base64 !== null) await this.d.shots.save(chatId, name, Buffer.from(element.base64, 'base64'))
    try {
      await this.d.store.add({
        id,
        chatId,
        profileId: profile === 'own' ? '' : profile.id,
        agent: profile === 'own' ? '' : profile.agent,
        ...(profile === 'own' ? { own: true as const } : {}),
        ...(element.base64 === null ? { withheld: true as const } : {}),
        url: element.url,
        title: element.title,
        label: element.label,
        selectors: element.selectors,
        box: element.box,
        html: element.html,
        style: element.style,
        createdAt: this.d.now()
      })
    } catch (error) {
      await this.d.shots.remove(chatId, name)
      throw error
    }
    return { id, role: 'target', label: element.label, page: pageOf(element.url) }
  }

  /**
   * Freezes the picks a message sends: each must be an unsent record of this chat (or one this same message already took, as
   * a send that failed before it was stored asks again). Crops go in as staged attachments when the chat's engines take
   * images, named target-1.png, reference-1.png, ...; the caller commits `staged` with the message. A pick whose crop cannot
   * be staged goes as text only. Records are written last, so a refusal leaves them and the staging area as they were.
   */
  forSend(
    chatId: string,
    messageId: string,
    text: string,
    refs: { id: string; role: PickRole }[],
    takesImages: boolean
  ): Promise<{ marks: PickMark[]; staged: string[] }> {
    const run = (this.sends.get(chatId) ?? Promise.resolve()).then(
      () => this.freeze(chatId, messageId, text, refs, takesImages),
      () => this.freeze(chatId, messageId, text, refs, takesImages)
    )
    const tail = run.catch(() => {})
    this.sends.set(chatId, tail)
    void tail.then(() => {
      if (this.sends.get(chatId) === tail) this.sends.delete(chatId)
    })
    return run
  }

  /**
   * Undoes a send that never stored its message: its picks are free for another, and its staged crops are dropped. Only the
   * records still marked with this message are touched, so a pick another message took meanwhile stays with it.
   */
  async release(chatId: string, messageId: string, ids: string[], staged: string[]): Promise<void> {
    await this.unmark(chatId, ids, messageId)
    for (const id of staged) await this.d.attachments.discard(id).catch(() => {})
  }

  /** Drops unsent picks with their crops: a send from the user's own Chrome that was refused keeps nothing of the page. */
  async discard(chatId: string, ids: string[]): Promise<void> {
    for (const id of ids) {
      if ((await this.d.store.get(chatId, id))?.messageId !== undefined) continue
      await this.d.store.remove(chatId, id)
      await this.d.shots.remove(chatId, pickShotName(id, 'before'))
    }
  }

  /**
   * An edit or a resend made a new version of a message: its picked elements follow it, so the card stays and the next idle
   * shoots the after-shot for the new version (the earlier shot described the old one). `text` is what the card shows of it.
   */
  async rebind(chatId: string, from: string, to: string, text?: string): Promise<void> {
    if (from === to) return
    const moved = await this.d.store.updateWhere(chatId, (r) =>
      r.messageId === from
        ? {
            messageId: to,
            ...(text !== undefined ? { messageText: [...text].slice(0, MESSAGE_TEXT_MAX).join('') } : {}),
            ...(r.role === 'target' ? { after: undefined } : {})
          }
        : null
    )
    if (moved.length) this.d.broadcast(chatId)
  }

  // Best effort: a record that cannot be written stays as it was, and the others are still freed.
  private async unmark(chatId: string, ids: string[], messageId: string): Promise<void> {
    for (const id of ids) {
      try {
        if ((await this.d.store.get(chatId, id))?.messageId === messageId) {
          await this.d.store.update(chatId, id, { messageId: undefined, messageText: undefined, role: undefined })
        }
      } catch {
        // see above
      }
    }
  }

  /** Stops after-shots for good (server shutdown): a shot in flight is cancelled, and no new one starts. */
  close(): void {
    this.stop.abort()
  }

  /**
   * The chat's run ended: every sent target without an after-shot is shot, in the order picked. Fire and forget: the next
   * queued message never waits on a screenshot. One run per chat; an idle during a run asks for one more pass after it.
   */
  idle(chatId: string): void {
    if (this.stop.signal.aborted) return
    if (this.runs.has(chatId)) {
      this.again.add(chatId)
      return
    }
    const run = this.shootPending(chatId)
      .catch((error) => console.error('after-shot failed:', error instanceof Error ? error.message : 'error'))
      .finally(() => {
        this.runs.delete(chatId)
        if (this.again.delete(chatId)) this.idle(chatId)
      })
    this.runs.set(chatId, run)
  }

  /**
   * Shoots one card again, without waiting for a reload. Settles when the shot is done (its outcome is on the card). A shot
   * already in flight for the card is the one it asked for: this call returns at once and the card shows that shot.
   */
  async reshoot(chatId: string, pickId: string): Promise<void> {
    const rec = await this.d.store.get(chatId, pickId)
    if (!rec || rec.own || rec.role !== 'target' || rec.messageId === undefined) throw new Error(PICK_GONE)
    await this.shoot(rec, null)
  }

  /**
   * Pick again: the unsent pick takes the sent target's place (its page, selectors, box and before-shot; the message still
   * carries the first block), then the card is shot at once on that page.
   */
  async replace(chatId: string, pickId: string, newPickId: string): Promise<void> {
    const target = await this.d.store.get(chatId, pickId)
    const fresh = await this.d.store.get(chatId, newPickId)
    if (
      !target ||
      target.own ||
      target.role !== 'target' ||
      target.messageId === undefined ||
      !fresh ||
      fresh.messageId !== undefined ||
      pickId === newPickId
    )
      throw new Error(PICK_GONE)
    const before = await this.d.shots.pathOf(chatId, pickShotName(newPickId, 'before'))
    const bytes = before === null ? null : await fs.readFile(before).catch(() => null)
    if (bytes === null) throw new Error(PICK_GONE)
    await this.d.shots.save(chatId, pickShotName(pickId, 'before'), bytes, { existing: true })
    const moved = await this.d.store.update(chatId, pickId, {
      profileId: fresh.profileId,
      agent: fresh.agent,
      url: fresh.url,
      title: fresh.title,
      label: fresh.label,
      selectors: fresh.selectors,
      box: fresh.box,
      after: undefined
    })
    if (!moved) throw new Error(PICK_GONE)
    await this.d.store.remove(chatId, newPickId)
    await this.d.shots.remove(chatId, pickShotName(newPickId, 'before'))
    this.d.broadcast(chatId)
    await this.shoot(moved, null)
  }

  /** The Changes panel's cards: sent targets whose message is still in the chat, newest message first. */
  async list(chatId: string): Promise<PickCard[]> {
    await this.settleInterrupted(chatId)
    const [records, items] = await Promise.all([this.d.store.list(chatId), this.d.items(chatId)])
    const messages = new Map<string, number>()
    for (const item of items) if (item.type === 'user') messages.set(item.id, item.ts)
    const cards: PickCard[] = []
    for (const r of records) {
      if (r.own || r.role !== 'target' || r.messageId === undefined || !messages.has(r.messageId)) continue
      const state = r.after?.state ?? 'waiting'
      cards.push({
        pickId: r.id,
        messageId: r.messageId,
        messageText: r.messageText ?? '',
        label: r.label,
        page: pageOf(r.url),
        references: records
          .filter((x) => x.role === 'reference' && x.messageId === r.messageId)
          .map((x) => ({ pickId: x.id, label: x.label })),
        before: shotUrl(chatId, pickShotName(r.id, 'before')),
        after: state === 'done' ? shotUrl(chatId, pickShotName(r.id, 'after')) : null,
        state,
        notes: r.after?.notes ?? [],
        ...(r.after?.error !== undefined ? { error: r.after.error } : {}),
        agent: r.agent,
        ...(r.after?.at !== undefined ? { afterAt: r.after.at } : {}),
        ts: messages.get(r.messageId)!
      })
    }
    return cards.sort((a, b) => b.ts - a.ts)
  }

  /** The file of a pick shot of this chat, for the image route; only names the chat's records list. */
  async shotPath(chatId: string, name: string): Promise<string | null> {
    const m = /^pick-([a-z0-9]{12})(-after)?$/.exec(typeof name === 'string' ? name : '')
    if (!m || !PICK_ID_RE.test(m[1]) || !(await this.d.store.get(chatId, m[1]))) return null
    return this.d.shots.pathOf(chatId, name)
  }

  /**
   * A card that says waiting or shooting while no shot of this process is on it is one a restart or a kill cut short: it
   * becomes a failed card (Re-shoot is offered) instead of waiting for ever. Tested and written in one store step, so a shot
   * that starts or ends meanwhile is never mistaken for one.
   */
  private async settleInterrupted(chatId: string): Promise<void> {
    const failed = await this.d.store.updateWhere(chatId, (r) =>
      (r.after?.state === 'waiting' || r.after?.state === 'shooting') && !this.shooting.has(r.id)
        ? { after: { state: 'failed' as const, notes: r.after.notes, error: SHOT_INTERRUPTED, at: this.d.now() } }
        : null
    )
    if (failed.length) this.d.broadcast(chatId)
  }

  private async shootPending(chatId: string): Promise<void> {
    await this.settleInterrupted(chatId)
    // Every chat goes idle through here: the items are read only for a chat that has a target waiting for its shot.
    const waiting = (await this.d.store.list(chatId)).filter(
      (r) => !r.own && r.role === 'target' && r.messageId !== undefined && r.after === undefined
    )
    if (!waiting.length) return
    const messages = new Set((await this.d.items(chatId)).filter((i) => i.type === 'user').map((i) => i.id))
    const todo = waiting.filter((r) => messages.has(r.messageId!)).sort((a, b) => a.createdAt - b.createdAt)
    // Targets on one page after the same write share the wait: the page either reloaded or did not, whoever asks.
    const waits = new Map<string, Promise<ReloadOutcome>>()
    for (const rec of todo) {
      if (this.stop.signal.aborted) return
      await this.shoot(rec, waits)
    }
  }

  /**
   * One target: wait for the rebuild (unless re-shooting: `waits` null), shoot, keep the shot, and say what happened on the
   * record. `waits` holds the pass's reload waits by page and write, so a second target on the page does not wait again.
   */
  private async shoot(first: PickRecord, waits: Map<string, Promise<ReloadOutcome>> | null): Promise<void> {
    const { chatId, id } = first
    if (this.shooting.has(id) || this.stop.signal.aborted) return
    this.shooting.add(id)
    const notes: PickNote[] = []
    // False when the chat or the record is gone: nothing more is written, and nobody is told.
    const mark = async (after: NonNullable<PickRecord['after']>): Promise<boolean> => {
      const done = await this.d.store.update(chatId, id, { after })
      if (done) this.d.broadcast(chatId)
      return done !== null
    }
    try {
      if (!(await mark({ state: 'waiting', notes: [] }))) return
      // The record as it is now: a Pick again may have moved it while this waited for its turn.
      const rec = (await this.d.store.get(chatId, id)) ?? first
      if (waits) {
        const since = lastWrite(await this.d.items(chatId), rec.messageId)
        if (since === null) notes.push('noWrites')
        else {
          const key = JSON.stringify([rec.profileId, rec.url, since])
          let wait = waits.get(key)
          if (!wait) {
            wait = this.d.browser().waitForLoad(rec.profileId, rec.url, since, PICK_RELOAD_WAIT_MS, this.stop.signal)
            waits.set(key, wait)
          }
          const seen = await wait
          if (seen === 'timeout') notes.push('noReload')
          else if (seen === 'closed') notes.push('reopened')
        }
      }
      if (!(await mark({ state: 'shooting', notes: [...notes] }))) return
      const result = await this.d
        .browser()
        .pickShot(
          { profileId: rec.profileId, chatId, turnId: `pick-${id}` },
          { url: rec.url, selectors: rec.selectors, box: rec.box, settleMs: PICK_SETTLE_MS },
          this.stop.signal
        )
      if (!result.ok) {
        await mark({ state: 'failed', notes, error: shotFailure(result.code), at: this.d.now() })
        return
      }
      const data = result.data as { base64: string; matched: 'selector' | 'box'; reopened: boolean }
      if (data.matched === 'box') notes.push('byBox')
      if (data.reopened && !notes.includes('reopened')) notes.push('reopened')
      if (this.d.running(chatId)) notes.push('laterTurn')
      // A chat removed while the browser shot gets nothing back: the record is the check, and the save never makes the folder.
      if (!(await this.d.store.get(chatId, id))) return
      try {
        await this.d.shots.save(chatId, pickShotName(id, 'after'), Buffer.from(data.base64, 'base64'), { existing: true })
      } catch (error) {
        await mark({ state: 'failed', notes, error: shotFailure(error instanceof Error ? error.message : undefined), at: this.d.now() })
        return
      }
      await mark({ state: 'done', notes, at: this.d.now() })
    } catch (error) {
      // The message only: never the image or the page text.
      console.error('after-shot failed:', error instanceof Error ? error.message.slice(0, 120) : 'error')
      await mark({ state: 'failed', notes, error: SHOT_FAILED, at: this.d.now() }).catch(() => {})
    } finally {
      this.shooting.delete(id)
    }
  }

  /**
   * The record's page-derived text as it goes into the message: scrubbed again with the vault as it is now, since a secret
   * may have been saved after the pick was taken (the manager only scrubbed with those it knew then).
   */
  private scrubbed(rec: PickRecord): { label: string; page: string; selectors: string[]; html: string; style: Record<string, string> } {
    const text = { label: rec.label, page: pageOf(rec.url), selectors: rec.selectors, html: rec.html, style: rec.style }
    const secrets = this.d.secrets?.()
    if (!secrets) return text
    return (scrubBrowserResult({ ok: true, data: text } as BrowserResult, secrets) as { data: typeof text }).data
  }

  private async freeze(
    chatId: string,
    messageId: string,
    text: string,
    refs: { id: string; role: PickRole }[],
    takesImages: boolean
  ): Promise<{ marks: PickMark[]; staged: string[] }> {
    const records: PickRecord[] = []
    for (const ref of refs) {
      const rec = await this.d.store.get(chatId, ref.id)
      if (!rec || (rec.messageId !== undefined && rec.messageId !== messageId)) throw new Error(PICK_GONE)
      records.push(rec)
    }
    const staged: string[] = []
    // Records this call marked (not ones the same message had already taken), so a failure frees exactly those.
    const marked: string[] = []
    const seen = { target: 0, reference: 0 }
    const marks: PickMark[] = []
    try {
      for (const [i, ref] of refs.entries()) {
        const rec = records[i]
        const n = ++seen[ref.role]
        const name = `${ref.role}-${n}.png`
        let attachmentId: string | undefined
        if (takesImages) {
          const file = await this.d.shots.pathOf(chatId, pickShotName(ref.id, 'before'))
          const bytes = file === null ? null : await fs.readFile(file).catch(() => null)
          const res = bytes === null ? null : await this.d.attachments.stageBytes(name, bytes)
          if (res?.ok) {
            attachmentId = res.attachment.id
            staged.push(attachmentId)
          }
        }
        const { label, page, selectors, html, style } = this.scrubbed(rec)
        marks.push({
          id: ref.id,
          role: ref.role,
          label,
          page,
          ...(attachmentId !== undefined ? { attachmentId } : { noImage: true as const }),
          ...(rec.withheld ? { withheld: true as const } : {}),
          block: pickBlock({
            role: ref.role,
            index: n,
            label,
            page,
            selectors,
            box: rec.box,
            html,
            style,
            image: attachmentId !== undefined ? name : null,
            own: rec.own === true,
            withheld: rec.withheld === true
          })
        })
      }
      for (const ref of refs) {
        const done = await this.d.store.update(chatId, ref.id, {
          messageId,
          messageText: [...text].slice(0, MESSAGE_TEXT_MAX).join(''),
          role: ref.role
        })
        if (!done) throw new Error(PICK_GONE)
        if (records[refs.indexOf(ref)].messageId === undefined) marked.push(ref.id)
      }
    } catch (error) {
      await this.unmark(chatId, marked, messageId)
      for (const id of staged) await this.d.attachments.discard(id).catch(() => {})
      throw error
    }
    return { marks, staged }
  }
}

/** When the chat last wrote a file after `messageId`: the latest end (else start) of a tool call that changed files. */
function lastWrite(items: ChatItem[], messageId: string | undefined): number | null {
  const at = items.findIndex((i) => i.type === 'user' && i.id === messageId)
  let latest: number | null = null
  for (const item of items.slice(at + 1)) {
    if (item.type !== 'tool' || !item.changes?.length) continue
    const ts = item.doneTs ?? item.ts
    if (latest === null || ts > latest) latest = ts
  }
  return latest
}
