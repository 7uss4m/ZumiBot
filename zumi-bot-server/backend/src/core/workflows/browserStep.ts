import type { BrowserCommand, BrowserOwner, BrowserResult, BrowserStamp } from '@zumibot/shared/browser'
import {
  BROWSER_RESERVE_MS,
  BROWSER_WAIT_DEFAULT,
  BROWSER_WAIT_MAX,
  BROWSER_WAIT_MIN,
  actionText,
  type BrowserAction,
  type RecTarget
} from '@zumibot/shared/browserRecording'
import { fillTemplate, type TemplateCtx } from '@zumibot/shared/workflowTemplate'
import { OUTPUT_MAX, type Step } from '@zumibot/shared/workflows'
import { fillAddress } from './httpStep'

export type BrowserStep = Extract<Step, { kind: 'browser' }>

export interface BrowserStepDeps {
  run(owner: BrowserOwner, c: BrowserCommand, s: AbortSignal): Promise<BrowserResult>
  profileOf(agent: string): Promise<string>
  itemName(id: string): string | null
  /** Finished downloads of this owner's chat since `mark` (ms), waiting for one still streaming. */
  downloadsSince(owner: BrowserOwner, mark: number): Promise<{ name: string; path: string }[]>
  /** Puts them in `<data>/workflow-files/<runId>/`; answers where each landed. */
  copyDownloads(runId: string, files: { name: string; path: string }[]): Promise<{ name: string; path: string }[]>
  /** Resolves when `ms` have passed or the signal aborts, whichever is first (it never rejects). */
  sleep(ms: number, s: AbortSignal): Promise<void>
  endTurn(turnId: string): Promise<void>
  /**
   * Keeps the agent's browser and tabs for `ms` under `key` (the visit id) so a following Agent step can take it over; made
   * before `endTurn`, which would stop an unwatched browser at once. `dropReservation` ends it early.
   */
  reserve(agent: string, key: string, ms: number): Promise<void>
  dropReservation(key: string): void
  /** The Agent step that continues from reservation `key` runs in chat `chatId` (the runner calls it as that step begins). */
  handOver(key: string, chatId: string): void
  /** The vault scrub for any text that leaves this step (the browser's own results are scrubbed already; this is the belt). */
  scrub(text: string): string
}
export type BrowserStepResult =
  { ok: true; output: string; missing?: string[] } | { ok: false; error: string; output: string; missing?: string[] }

export const STOPPED = 'Stopped'
export const DIALOG_OPENED = 'The page opened a dialog'
export const DOWNLOADS_NOT_SAVED = 'Downloaded files could not be saved'
export const NOT_HTTP = 'The address must start with http:// or https://'
const POLL_MS = 500
// After the last click: how long to look for a download it started, in steps (bounded further by the step's own budget).
const DOWNLOAD_POLL_MS = 250
const DOWNLOAD_POLLS = 4
const TEXT_MAX = 20_000
const GRAB_MAX = 2_000
const WORKFLOW_CHAT = 'workflow:'
const TURN_SUFFIX = ':1'
// Worth another try while the page settles: a target not there yet, or an element that moved between find and act.
const RETRY = new Set(['not_found', 'ambiguous', 'command_failed', 'stale_reference'])

/**
 * The owner a step's browser calls carry. The chat key and the turn are both per visit (`workflow:<runId>:<visitId>`,
 * `<visitId>:1`): two Browser steps of one run must not read each other's downloads, and a Retry (a new visit) is a new lease turn.
 */
export async function browserOwnerOf(
  d: Pick<BrowserStepDeps, 'profileOf'>,
  agent: string,
  runId: string,
  visitId: string
): Promise<BrowserOwner> {
  return { profileId: await d.profileOf(agent), chatId: `${WORKFLOW_CHAT}${runId}:${visitId}`, turnId: `${visitId}${TURN_SUFFIX}` }
}
/**
 * The owner of one Run step test: a chat key and lease turn of its own (never a run's), so it neither reads a run's downloads nor
 * is mistaken for a run's visit. `id` is unique per test.
 */
export async function testOwnerOf(d: Pick<BrowserStepDeps, 'profileOf'>, agent: string, id: string): Promise<BrowserOwner> {
  return { profileId: await d.profileOf(agent), chatId: `workflow-test:${id}`, turnId: `${id}${TURN_SUFFIX}` }
}
/** The visit an owner was made for; it names the browser reservation. */
export const visitOf = (owner: BrowserOwner): string => owner.turnId.slice(0, -TURN_SUFFIX.length)
// Run ids are the server's own ids and hold no colon: what follows the prefix up to the next one.
const runIdOf = (owner: BrowserOwner): string =>
  (owner.chatId.startsWith(WORKFLOW_CHAT) ? owner.chatId.slice(WORKFLOW_CHAT.length) : owner.chatId).split(':')[0]!

/** `host/path` of an address, as a failure shows the page; "unknown" when there is none to show. */
export function pageLabel(url: string | undefined): string {
  try {
    const u = new URL(url ?? '')
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.host}${u.pathname}` : 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * What a failed replay says, for the run view and the backup agent alike: the failing step in words, then every action as done
 * (✓), failed (✗) or not reached (–). `failedAt` is the failing action's index, `page` the already shortened `host/path`.
 * Vault steps name the item and field only (actionText), so no value can be in it.
 */
export function failureText(
  step: BrowserStep,
  failedAt: number,
  reason: string,
  page: string,
  itemName: (id: string) => string | null
): string {
  const lines = step.actions.map((a, i) => `${i + 1}. ${i < failedAt ? '✓' : i === failedAt ? '✗' : '–'} ${actionText(a, itemName)}`)
  return [`Step ${failedAt + 1} of ${step.actions.length}: ${reason}. Page: ${page}`, 'Steps:', ...lines].join('\n')
}

class StepFail extends Error {}
class Stopped extends Error {}
type Tabs = { tabs: { id: string; title: string; url: string }[]; activeTabId: string | null }
type Found = { stamp: BrowserStamp; ref: string }

/**
 * Replays a Browser step's actions in the agent's browser, no model: each action finds its element by role and name, acts with
 * the same commands an agent's tools use (the fill goes through the vault's own path), then the next one finds again, which waits
 * for the page. Never resolves rejected: a stop, a missed element or a refusal is a failed result with the page as far as it got.
 * The lease ends with the step (`endTurn`), but a step that finished or failed first reserves the browser for the run's next
 * Agent step (browser handover), so a rescue agent continues in the same tabs; a Stop reserves nothing.
 */
export async function replayBrowserStep(
  d: BrowserStepDeps,
  step: BrowserStep,
  ctx: TemplateCtx,
  owner: BrowserOwner,
  signal: AbortSignal
): Promise<BrowserStepResult> {
  const seconds = Math.min(BROWSER_WAIT_MAX, Math.max(BROWSER_WAIT_MIN, step.waitSeconds ?? BROWSER_WAIT_DEFAULT))
  const waitMs = seconds * 1000
  const mark = Date.now() // BrowserFiles stamps a download with the same clock
  const grabbed: Record<string, string> = {}
  const missing = new Set<string>()
  const order: string[] = [] // tab ids: those open at the start, then those the replay opened, in the order they opened
  let last: Tabs = { tabs: [], activeTabId: null }
  let at = 0

  const call = async (c: BrowserCommand): Promise<BrowserResult> => {
    if (signal.aborted) throw new Stopped()
    const r = await d.run(owner, c, signal)
    // An abort mid-command answers "cancelled"; that is the stop, not a failure of the page.
    if (signal.aborted) throw new Stopped()
    return r
  }
  // One action's wait budget: what its sleeps and its timed commands have used. Counting the commands too keeps a page that loads
  // slowly (the worker waits for it inside `find`) from stretching waitSeconds.
  const newBudget = () => {
    let spent = 0
    const b = {
      left: (): number => waitMs - spent,
      timed: async (c: BrowserCommand): Promise<BrowserResult> => {
        const t = Date.now()
        try {
          return await call(c)
        } finally {
          spent += Date.now() - t
        }
      },
      pause: async (): Promise<void> => {
        const ms = Math.min(POLL_MS, b.left())
        await d.sleep(ms, signal)
        if (signal.aborted) throw new Stopped()
        spent += ms
      }
    }
    return b
  }
  const raisedDialog = (r: BrowserResult & { ok: true }): boolean => (r.data as { dialogPending?: unknown } | null)?.dialogPending === true
  const site = (): string => {
    const u = last.tabs.find((t) => t.id === last.activeTabId)?.url
    try {
      return new URL(u ?? '').host || 'this site'
    } catch {
      return 'this site'
    }
  }
  const failOf = (r: Extract<BrowserResult, { ok: false }>): StepFail => {
    if (r.code === 'dialog_pending') return new StepFail(DIALOG_OPENED)
    // No chat to show an approval card in: a card not yet allowed here is a plain refusal.
    if (r.code === 'approval_unavailable') return new StepFail(`Card not approved for ${site()}`)
    return new StepFail(r.message)
  }
  const readTabs = async (): Promise<void> => {
    const r = await call({ op: 'tabs' })
    if (!r.ok) throw failOf(r)
    const data = r.data as Tabs
    last = { tabs: Array.isArray(data?.tabs) ? data.tabs : [], activeTabId: data?.activeTabId ?? null }
    for (const t of last.tabs) if (!order.includes(t.id)) order.push(t.id)
  }
  const filled = (text: string): string => {
    const f = fillTemplate(text, ctx, 'raw')
    for (const m of f.missing) missing.add(m)
    return f.text
  }
  // Finds the target, retrying every POLL_MS until the budget is spent; the budget is shared with the act that follows (stale refs).
  const withTarget = async (
    target: RecTarget,
    command: (f: Found) => BrowserCommand,
    next: BrowserAction | undefined
  ): Promise<BrowserResult & { ok: true }> => {
    const b = newBudget()
    for (;;) {
      // The worker waits for the page to load first, but never longer than what is left of this action's budget.
      const found = await b.timed({ op: 'find', target, settleMs: Math.max(1, Math.ceil(b.left())) })
      // A dialog that opened while it looked: no element came back, and no action here answers the dialog.
      if (found.ok && raisedDialog(found)) throw new StepFail(DIALOG_OPENED)
      const ref = found.ok ? (found.data as Partial<Found> | null) : null
      if (!found.ok || !ref?.stamp || typeof ref.ref !== 'string') {
        if (found.ok) {
          // An answer with no element: the page moved under it, so look again.
          if (b.left() <= 0) throw new StepFail(`couldn't find ${target.role} "${target.name}" within ${seconds} s`)
          await b.pause()
          continue
        }
        if (!RETRY.has(found.code)) throw failOf(found)
        if (b.left() <= 0) throw new StepFail(`couldn't find ${target.role} "${target.name}" within ${seconds} s`)
        await b.pause()
        continue
      }
      const r = await b.timed(command(ref as Found))
      if (r.ok) {
        // A click that raised a dialog answers fine; only a dialog action may follow it.
        if (raisedDialog(r) && next?.op !== 'dialog') throw new StepFail(DIALOG_OPENED)
        return r
      }
      if (r.code === 'stale_reference' && b.left() > 0) {
        await b.pause()
        continue
      }
      throw failOf(r)
    }
  }
  const simple = async (c: BrowserCommand, next: BrowserAction | undefined): Promise<void> => {
    const r = await call(c)
    if (!r.ok) throw failOf(r)
    // A navigation or a reload can raise a dialog too (beforeunload); only a dialog action may follow it.
    if (raisedDialog(r) && next?.op !== 'dialog') throw new StepFail(DIALOG_OPENED)
  }

  const perform = async (a: BrowserAction, next: BrowserAction | undefined): Promise<void> => {
    switch (a.op) {
      case 'open': {
        let url = a.url
        if (a.ask !== undefined) {
          // Only the path and query take the asked value; the host stays as recorded (the HTTP step's rule and encoding).
          const addr = fillAddress(a.url, ctx)
          for (const m of addr.missing) missing.add(m)
          if ('error' in addr) throw new StepFail(addr.error)
          url = addr.url
        }
        if (!/^https?:\/\//i.test(url)) throw new StepFail(NOT_HTTP)
        return simple({ op: 'navigate', url }, next)
      }
      case 'back':
      case 'forward':
      case 'reload':
        return simple({ op: a.op }, next)
      case 'click':
        await withTarget(a.target, (f) => ({ op: 'click', ...f }), next)
        return
      case 'type': {
        const text = a.ask !== undefined ? filled(a.text) : a.text
        await withTarget(a.target, (f) => ({ op: 'type', ...f, text }), next)
        return
      }
      case 'select':
        await withTarget(a.target, (f) => ({ op: 'select', ...f, values: a.values }), next)
        return
      case 'press':
        await withTarget(a.target, (f) => ({ op: 'press', ...f, key: a.key }), next)
        return
      case 'fill': {
        const item = a.item
        if (item === null) throw new StepFail('Pick a vault item for this step')
        // The browser's own vault path does the rest: grants, site checks, read-back. No value passes through here.
        await withTarget(a.target, (f) => ({ op: 'fillVault', ...f, item, field: a.field }), next)
        return
      }
      case 'grab': {
        const r = await withTarget(a.target, (f) => ({ op: 'grab', ...f }), next)
        const text = (r.data as { text?: unknown } | null)?.text
        grabbed[a.name] = d.scrub(typeof text === 'string' ? text.slice(0, GRAB_MAX) : '')
        return
      }
      case 'tab': {
        const b = newBudget()
        for (;;) {
          const id = order[a.index]
          if (id !== undefined && last.tabs.some((t) => t.id === id)) return simple({ op: 'selectTab', tabId: id }, next)
          if (b.left() <= 0) throw new StepFail(`couldn't find tab ${a.index + 1} within ${seconds} s`)
          await b.pause()
          await readTabs()
        }
      }
      case 'dialog': {
        const b = newBudget()
        for (;;) {
          const r = await call({ op: 'dialog', accept: a.accept, ...(a.text !== undefined ? { text: a.text } : {}) })
          if (r.ok) return
          if (r.code !== 'no_dialog') throw failOf(r)
          if (b.left() <= 0) throw new StepFail(`no dialog to answer within ${seconds} s`)
          await b.pause()
        }
      }
      case 'unsupported':
        throw new StepFail("File uploads can't be replayed")
    }
  }

  /**
   * What the visit hands on, as far as the replay got. `done` first lets the page settle (load state, within the step's wait) and
   * looks briefly for a download the last click started, so a click that navigates or downloads is read after it, not before.
   * After a stop (`stopped`) nothing more is asked of the browser. `saved` is false when downloads were found but not kept.
   */
  const outputOf = async (mode: 'done' | 'failed' | 'stopped'): Promise<{ out: string; saved: boolean }> => {
    let text = ''
    let files: { name: string; path: string }[] = []
    let saved = true
    if (mode !== 'stopped') {
      // Ends in the page the last action left: a click that navigates is waited for. A settle that fails changes nothing here.
      if (mode === 'done') await call({ op: 'settle', ms: waitMs }).catch((e) => (e instanceof Stopped ? Promise.reject(e) : undefined))
      await readTabs().catch((e) => (e instanceof Stopped ? Promise.reject(e) : undefined))
      const o = await call({ op: 'observe' }).catch((e): BrowserResult => {
        if (e instanceof Stopped) throw e
        return { ok: false, code: 'unavailable', message: '' }
      })
      if (o.ok && typeof (o.data as { text?: unknown } | null)?.text === 'string')
        text = (o.data as { text: string }).text.slice(0, TEXT_MAX)
      const lastOp = step.actions[step.actions.length - 1]?.op
      const polls = lastOp === 'click' || lastOp === 'press' ? Math.min(DOWNLOAD_POLLS, Math.floor(waitMs / DOWNLOAD_POLL_MS)) : 0
      for (let i = 0; ; i++) {
        let done: { name: string; path: string }[] = []
        try {
          done = await d.downloadsSince(owner, mark)
          files = done.length ? await d.copyDownloads(runIdOf(owner), done) : []
        } catch {
          // The files exist but could not be kept: no path to show, and the step must not read as having none.
          saved = false
          files = []
          break
        }
        if (done.length || mode !== 'done' || i >= polls) break
        await d.sleep(DOWNLOAD_POLL_MS, signal)
        if (signal.aborted) throw new Stopped()
      }
    }
    const active = last.tabs.find((t) => t.id === last.activeTabId)
    const build = (t: string): string =>
      JSON.stringify(
        {
          url: d.scrub(active?.url ?? ''),
          title: d.scrub(active?.title ?? ''),
          text: d.scrub(t),
          grabbed,
          downloads: files.map((f) => ({ name: d.scrub(f.name), path: d.scrub(f.path) }))
        },
        null,
        2
      )
    let out = build(text)
    // A page full of grabs must not push the visit's output past what a step may hand on: the text gives way first.
    if (out.length > OUTPUT_MAX) out = build(text.slice(0, Math.max(0, TEXT_MAX - (out.length - OUTPUT_MAX))))
    return { out: out.length > OUTPUT_MAX ? out.slice(0, OUTPUT_MAX) : out, saved }
  }
  const extra = (): { missing?: string[] } => (missing.size ? { missing: [...missing] } : {})

  const stopped = async (): Promise<BrowserStepResult> => ({
    ok: false,
    error: STOPPED,
    output: (await outputOf('stopped')).out,
    ...extra()
  })
  const replay = async (): Promise<BrowserStepResult> => {
    try {
      await readTabs()
      for (at = 0; at < step.actions.length; at++) {
        await perform(step.actions[at]!, step.actions[at + 1])
        await readTabs()
      }
      const { out, saved } = await outputOf('done')
      // Not a page failure, so no step list: the replay itself ran, and what it fetched could not be kept.
      if (!saved) return { ok: false, error: DOWNLOADS_NOT_SAVED, output: out, ...extra() }
      return { ok: true, output: out, ...extra() }
    } catch (error) {
      if (error instanceof Stopped || signal.aborted) return await stopped()
      if (!(error instanceof StepFail)) throw error
      let output: string
      try {
        output = (await outputOf('failed')).out
      } catch (e) {
        if (e instanceof Stopped || signal.aborted) return await stopped()
        throw e
      }
      const text = failureText(step, at, error.message, pageLabel(last.tabs.find((t) => t.id === last.activeTabId)?.url), d.itemName)
      return { ok: false, error: d.scrub(text), output, ...extra() }
    }
  }
  try {
    const result = await replay()
    // Done or failed keeps the browser for a following Agent step; a Stop (or a throw) keeps nothing. Made before the lease ends,
    // since an unwatched browser stops the moment it does. A reservation that cannot be made only loses the hand-over.
    if (!signal.aborted && (result.ok || result.error !== STOPPED)) {
      await d.reserve(step.agent, visitOf(owner), BROWSER_RESERVE_MS).catch(() => undefined)
      // A Stop that landed meanwhile has no later run end to clear it.
      if (signal.aborted) d.dropReservation(visitOf(owner))
    }
    return result
  } finally {
    // The lease ends here, done, failed or stopped.
    await d.endTurn(owner.turnId).catch(() => undefined)
  }
}
