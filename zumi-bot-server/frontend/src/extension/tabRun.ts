import type { ShellMessage } from '@zumibot/shared/webPanel'
import {
  TAB_COMMAND_MS,
  TAB_STEPS_MS,
  parseTabResult,
  type TabCommand,
  type TabDone,
  type TabFailure,
  type TabObservation,
  type TabOffer,
  type TabResult,
  type TabStep
} from '@zumibot/shared/webTab'
import { settled, tabOrigin, type Settle } from '../state/tabPage'
import type { TabPage } from './tab'

// The panel's hold on the user's tabs (docs/architecture/chrome-extension.md). A key stands for one tab on one site; the page and
// the server only ever name keys, so nothing outside this file can point a command at another tab.

interface Use {
  tabId: number
  origin: string
  agent: string
  port: chrome.Port | null
}
type Over = 'stopped' | 'closed' | 'moved'
type Asked = Pick<TabPage, 'observe' | 'act' | 'scroll' | 'quiet' | 'has'>
/** The page did not answer in time: a dialog of its own is open, most often. */
class Waiting extends Error {}
/** The next step's element was there already, so only what the last one set off has to pass. */
const BETWEEN: Settle = { quiet: 120, first: 200, cap: 1500 }
const AFTER: Settle = { quiet: 300, first: 700, cap: 3000 }
/** A button a form enables, or a menu that is closing, gets this long within one call. */
const RETRY_MS = 1500
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function inPage<T, A extends unknown[] = []>(
  o: Parameters<typeof chrome.scripting.executeScript<T, A>>[0],
  ms = TAB_COMMAND_MS
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => reject(new Waiting()), ms)
  })
  try {
    const [out] = await Promise.race([chrome.scripting.executeScript<T, A>({ ...o, injectImmediately: true }), late])
    return out?.result as T | undefined
  } finally {
    clearTimeout(timer)
  }
}

export class TabRun {
  private readonly keys = new Map<string, { tabId: number; origin: string }>()
  private readonly uses = new Map<string, Use>()
  /** One thing at a time per key: showing the outline again after a load must not cross a command. */
  private readonly tails = new Map<string, Promise<unknown>>()
  constructor(
    private readonly server: string,
    private readonly tell: (m: ShellMessage) => void
  ) {}

  /** The tab as the page may offer it, or null where Chrome lets us in no more (or never did). */
  async offer(tabId: number): Promise<TabOffer | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    const origin = tab && tabOrigin(tab.url, this.server)
    if (!origin) return null
    for (const [key, k] of this.keys) if (k.tabId === tabId && k.origin === origin) return { key, origin }
    const key = crypto.randomUUID()
    this.keys.set(key, { tabId, origin })
    return { key, origin }
  }

  begin(key: string, agent: string): void {
    const k = this.keys.get(key)
    if (!k) return this.tell({ type: 'tab-ended', key, code: 'closed' })
    const old = this.uses.get(key)
    if (old) old.agent = agent
    else this.uses.set(key, { ...k, agent, port: null })
    void this.queue(key, (use) => this.attach(key, use)).catch(() => undefined)
  }

  run(key: string, id: string, command: TabCommand): void {
    void this.queue(key, (use) => this.command(key, use, command))
      .catch((e): TabResult => ({ ok: false, code: e instanceof Waiting ? 'waiting' : 'unavailable' }))
      .then((r) => {
        const result = parseTabResult(r ?? { ok: false, code: 'ended' }) ?? { ok: false, code: 'unavailable' }
        this.tell({ type: 'tab-result', id, result })
        // After the result, which says what was done before the tab left.
        if (!result.ok && (result.code === 'closed' || result.code === 'moved')) this.over(key, result.code)
      })
  }

  end(key: string): void {
    const use = this.uses.get(key)
    if (!use) return
    this.uses.delete(key)
    // The page's script takes the outline away when the port closes; asked as well, for a page that never got the port.
    use.port?.disconnect()
    void inPage({ target: { tabId: use.tabId }, func: () => globalThis.__zumibotTab?.hide() }).catch(() => undefined)
  }
  endAll(): void {
    for (const key of [...this.uses.keys()]) this.end(key)
  }

  /** A tab in use loaded a page, or left the site. */
  updated(tabId: number): void {
    for (const [key, use] of this.uses)
      if (use.tabId === tabId)
        void this.queue(key, async (u) => void ((await this.gone(key, u)) ?? (await this.attach(key, u)))).catch(() => undefined)
  }
  removed(tabId: number): void {
    for (const [key, use] of this.uses) if (use.tabId === tabId) this.over(key, 'closed')
    for (const [key, k] of this.keys) if (k.tabId === tabId) this.keys.delete(key)
  }

  private queue<T>(key: string, job: (use: Use) => Promise<T>): Promise<T | undefined> {
    const run = (this.tails.get(key) ?? Promise.resolve()).then(() => {
      const use = this.uses.get(key)
      return use ? job(use) : undefined
    })
    const tail = run.catch(() => undefined)
    this.tails.set(key, tail)
    void tail.then(() => this.tails.get(key) === tail && this.tails.delete(key))
    return run
  }
  private over(key: string, code: Over): void {
    if (!this.uses.has(key)) return
    this.end(key)
    this.tell({ type: 'tab-ended', key, code })
  }
  /** Whether the tab is still there and on its site; if not, the use is over. */
  private async gone(key: string, use: Use): Promise<Over | null> {
    const code = await this.left(use)
    if (code) this.over(key, code)
    return code
  }
  private async left(use: Use): Promise<'closed' | 'moved' | null> {
    const tab = await chrome.tabs.get(use.tabId).catch(() => null)
    return !tab ? 'closed' : tabOrigin(tab.url, this.server) !== use.origin ? 'moved' : null
  }
  /** Null when the page has no script of ours: it went away. The site is checked in the page too, as the tab may have moved since. */
  private async ask<K extends keyof Asked>(use: Use, what: K, arg?: Parameters<Asked[K]>[0]): Promise<ReturnType<Asked[K]> | null> {
    const call = inPage({
      target: { tabId: use.tabId },
      func: (what: string, arg: unknown, origin: string) => {
        const page = globalThis.__zumibotTab as unknown as Record<string, (a: unknown) => unknown> | undefined
        return page && location.origin === origin ? page[what]!(arg) : null
      },
      args: [what, arg ?? null, use.origin]
    })
    return (await call.catch((e) => {
      if (e instanceof Waiting) throw e
      return null
    })) as ReturnType<Asked[K]> | null
  }
  /** The script and its outline, in a page that has none yet. */
  private async attach(key: string, use: Use): Promise<void> {
    const target = { tabId: use.tabId }
    if (use.port && (await inPage({ target, func: () => globalThis.__zumibotTab?.shown() === true }))) return
    await inPage({ target, files: ['tab.js'] })
    use.port?.disconnect()
    const port = chrome.tabs.connect(use.tabId, { name: 'tab' })
    use.port = port
    port.onMessage.addListener((m) => {
      if (m === 'stop' && use.port === port) this.over(key, 'stopped')
    })
    port.onDisconnect.addListener(() => {
      if (use.port === port) use.port = null
    })
    await inPage({ target, func: (agent: string) => globalThis.__zumibotTab?.show(agent), args: [use.agent] })
    // Ended while it was being shown.
    if (this.uses.get(key) !== use) {
      port.disconnect()
      await inPage({ target, func: () => globalThis.__zumibotTab?.hide() })
    }
  }
  /** Waits for a load under way; a page that never finishes is used as it is. */
  private async loaded(use: Use): Promise<boolean> {
    const end = Date.now() + TAB_COMMAND_MS
    let was = false
    while (Date.now() < end && (await chrome.tabs.get(use.tabId).catch(() => null))?.status === 'loading') {
      was = true
      await sleep(100)
    }
    return was
  }

  /** Waits until the page rests after an act: whether a new page came, or why the use is over. */
  private async settle(key: string, use: Use, how: Settle): Promise<boolean | Over | 'ended'> {
    let since = Date.now(),
      navigated = false
    const end = since + 3 * TAB_COMMAND_MS
    for (;;) {
      await sleep(40)
      await this.loaded(use)
      if (this.uses.get(key) !== use) return 'ended'
      const q = await this.ask(use, 'quiet')
      if (!q) {
        const over = await this.left(use)
        if (over) return over
        await this.attach(key, use)
        navigated = true
        since = Date.now()
        how = AFTER
      } else if (settled(q, Date.now() - since, how)) return navigated
      if (Date.now() > end) return navigated
    }
  }
  private async step(
    key: string,
    use: Use,
    c: TabStep | { op: 'back' },
    retry: boolean
  ): Promise<{ label?: string } | { code: TabFailure } | null> {
    if (c.op === 'scroll') return this.ask(use, 'scroll', c.deltaY)
    if (c.op === 'back') {
      // Only where the page before is of the same site: Chrome lists no other.
      const can = await inPage({
        target: { tabId: use.tabId },
        func: () => (globalThis as { navigation?: { canGoBack: boolean } }).navigation?.canGoBack === true
      })
      if (!can) return { code: 'invalid' }
      await chrome.tabs.goBack(use.tabId)
      return {}
    }
    if (c.op === 'wait') {
      const end = Date.now() + c.ms
      while (Date.now() < end && this.uses.get(key) === use && !(c.text !== undefined && (await this.ask(use, 'has', c.text))))
        await sleep(Math.min(200, Math.max(0, end - Date.now())))
      return {}
    }
    const end = Date.now() + (retry ? RETRY_MS : 0)
    for (;;) {
      const r = await this.ask(use, 'act', c)
      if (!r || !('code' in r) || (r.code !== 'disabled' && r.code !== 'covered') || Date.now() >= end) return r
      await sleep(120)
      if (this.uses.get(key) !== use) return { code: 'ended' }
    }
  }

  private async command(key: string, use: Use, c: TabCommand): Promise<TabResult> {
    const began = Date.now()
    await this.loaded(use)
    const before = await this.left(use)
    if (before) return { ok: false, code: before }
    await this.attach(key, use)
    if (this.uses.get(key) !== use) return { ok: false, code: 'ended' }
    const steps = c.op === 'observe' ? [] : c.op === 'steps' ? c.steps : [c]
    const done: TabDone[] = []
    let navigated = false
    let code: TabFailure | null = null
    const told = (): { done?: TabDone[]; navigated?: true } => ({ ...(done.length ? { done } : {}), ...(navigated ? { navigated } : {}) })
    try {
      for (const [i, s] of steps.entries()) {
        if (navigated) code = 'changed'
        else if (i > 0 && Date.now() - began > TAB_STEPS_MS) code = 'slow'
        if (code) break
        const r = await this.step(key, use, s, i > 0)
        // No answer: the page went away under the act, which is what a link does.
        if (r && 'code' in r) {
          code = r.code
          break
        }
        done.push({ op: s.op, ...(r?.label === undefined ? {} : { label: r.label }) })
        const after = await this.settle(key, use, i === steps.length - 1 ? AFTER : BETWEEN)
        if (typeof after === 'string') return { ok: false, code: after, ...told() }
        navigated = after
      }
      if (code === 'ended') return { ok: false, code, ...told() }
      const page: TabObservation | { code: TabFailure } | null = await this.ask(use, 'observe')
      if (!page) {
        const over = await this.left(use)
        if (over) return { ok: false, code: over, ...told() }
        // It loads again: what was done stands, and the agent reads it with its next call.
        return code || !done.length ? { ok: false, code: code ?? 'stale', ...told() } : { ok: true, ...told(), navigated: true }
      }
      if ('code' in page) return { ok: false, code: page.code, ...told() }
      return code ? { ok: false, code, ...told(), page } : { ok: true, ...told(), page }
    } catch (e) {
      if (!(e instanceof Waiting)) throw e
      return { ok: false, code: 'waiting', ...told() }
    }
  }
}
