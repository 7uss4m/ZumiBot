import { randomUUID } from 'node:crypto'
import type { BrowserContext, CDPSession, Frame, Page } from 'playwright-core'
import { sameName } from '@zumibot/shared/browserMatch'
import { BROWSER_CUTS, SCRUB_MARGIN } from './browserLimits'
import { SELECTOR, describe, frameHost } from './browserObservation'
import { GRAB_MAX, KEYS, VALUE_MAX, parseRecorderPayload } from './browserRecEvent'
import type { RawRecEvent } from './types'

/** The recorder's isolated world: the page can neither see its globals nor call its binding (CDP names the binding's world). */
const WORLD = 'zumibot-rec'
// Fields whose `input` event is no typed text: a click already says what happened to them.
const NOT_TEXT = ['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image', 'hidden']

type PageConfig = {
  binding: string
  select: string
  cuts: { role: number; name: number }
  margin: number
  valueMax: number
  grabMax: number
  keys: readonly string[]
  notText: readonly string[]
}
type Describe = (el: Element, max: { role: number; name: number; text: number }) => { role: string; name: string; text: string } | null

/**
 * Runs in every frame in the recorder's isolated world, serialized: self-contained, with `describe`, `sameName` and `frameHost`
 * handed in as source so a target is described exactly as an observation describes it. Only trusted events count. It reports
 * through the CDP binding as JSON, a typed value only when the field is left (blur, Enter/Tab/Escape, page hide, or the stop).
 */
function recorderPage(
  cfg: PageConfig,
  describeEl: Describe,
  same: (a: string, b: string) => boolean,
  hostOf: (url: string) => string
): void {
  const g = globalThis as unknown as Record<string, unknown>
  // Keyed by this recording's binding: the isolated world outlives a recording, and the next one must install again.
  const hook = '__zr_' + cfg.binding
  if (g[hook]) return
  const bind = g[cfg.binding] as (payload: string) => void
  let on = true,
    grab = false,
    enterDown = false,
    enterTimer: ReturnType<typeof setTimeout> | undefined
  let pending: { el: HTMLElement; target: unknown; password: boolean } | null = null
  const frame = window === window.top ? undefined : hostOf(location.href)
  const cut = { role: cfg.cuts.role, name: cfg.cuts.name, text: 0 }
  const longer = { role: cfg.cuts.role + cfg.margin, name: cfg.cuts.name + cfg.margin, text: 0 }
  const emit = (e: object): void => {
    try {
      bind(JSON.stringify(e))
    } catch {
      /* the recorder is gone */
    }
  }
  // The observation's element order (Playwright's `$$` with a selector list): tree order, and an open shadow root's content right
  // after its host's whole light subtree. A plain one-selector `$$` differs (shadow content last), so it was checked with this list.
  const collect = (node: ParentNode, out: Element[] = []): Element[] => {
    for (const el of Array.from(node.children)) {
      if (el.matches(cfg.select)) out.push(el)
      collect(el, out)
      if (el.shadowRoot) collect(el.shadowRoot, out)
    }
    return out
  }
  // A click on a label is a click on its control, which the browser then repeats on the control itself (also trusted).
  const labelled = (from: Element | null): Element | null => {
    const label = from?.closest('label')
    return label?.control && !label.control.contains(from) ? label.control : null
  }
  let viaLabel: Element | null = null
  const first = (e: Event): Element | null => {
    const t = e.composedPath()[0]
    return t instanceof Element ? t : t instanceof Node ? t.parentElement : null
  }
  // The element a person meant: the nearest one an observation would list (a click on a span in a button is the button's).
  const resolve = (from: Element | null): HTMLElement | null => {
    let n = from
    while (n) {
      if (n instanceof HTMLElement && n.matches(cfg.select) && describeEl(n, cut)) return n
      const root = n.getRootNode()
      n = n.parentElement ?? (root instanceof ShadowRoot ? root.host : null)
    }
    return null
  }
  const targetOf = (el: HTMLElement): { role: string; name: string; frame?: string; nth: number; of: number } | null => {
    const own = describeEl(el, cut),
      shown = describeEl(el, longer)
    if (!own || !shown) return null
    // nth: equal ones before this element; of: all of them, so a replay on a page with another count does not guess.
    let nth = 0,
      of = 0,
      seen = false
    for (const other of collect(document)) {
      if (other === el) seen = true
      const d = describeEl(other, cut)
      if (!d || d.role !== own.role || !same(d.name, own.name)) continue
      of++
      if (!seen) nth++
    }
    return { role: shown.role, name: shown.name, ...(frame !== undefined ? { frame } : {}), nth, of }
  }
  const flush = (): void => {
    const p = pending
    pending = null
    if (!p) return
    const el = p.el
    const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : el.innerText
    // p.password was read when typing began: a "show password" toggle turns the field into text before it is left.
    emit({
      kind: 'value',
      target: p.target,
      value: value.slice(0, cfg.valueMax),
      password: p.password || (el instanceof HTMLInputElement && el.type === 'password')
    })
  }
  // Aborted when recording stops, so a document that stays open carries no listener of a recording that is over.
  const gone = new AbortController()
  const listen = (type: string, fn: (e: Event) => void): void => window.addEventListener(type, fn, { capture: true, signal: gone.signal })
  // In grab mode the page never sees the pointer: the click is a read, not an action.
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick'])
    listen(type, (e) => {
      if (!on || !grab || !e.isTrusted) return
      e.preventDefault()
      e.stopImmediatePropagation()
    })
  listen('click', (e) => {
    if (!on || !e.isTrusted) return
    const start = first(e)
    if (start && start === viaLabel) {
      viaLabel = null
      return
    }
    const control = labelled(start)
    if (control && !grab) {
      viaLabel = control
      setTimeout(() => (viaLabel = null))
    }
    const el = resolve(control ?? start)
    if (grab) {
      e.preventDefault()
      e.stopImmediatePropagation()
      const target = el && targetOf(el)
      if (!el || !target) return
      grab = false
      flush()
      emit({ kind: 'grab', target, text: el.innerText.slice(0, cfg.grabMax) })
      return
    }
    // The click Enter makes on a button, link or form's submit button is that key press, which is recorded as itself.
    if ((e as MouseEvent).detail === 0 && enterDown) return
    // A select is recorded by its change, whichever way the picker was driven.
    if (!el || el instanceof HTMLSelectElement) return
    const target = targetOf(el)
    if (!target) return
    flush()
    emit({ kind: 'click', target })
  })
  listen('input', (e) => {
    if (!on || !e.isTrusted) return
    const el = first(e)
    const field =
      el instanceof HTMLInputElement
        ? !cfg.notText.includes(el.type)
        : el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)
    if (!field || !(el instanceof HTMLElement)) return
    if (pending && pending.el !== el) flush()
    if (pending) return
    // Named when typing starts: that is how the field read when the person met it.
    const owner = resolve(el),
      target = owner && targetOf(owner)
    // A field that is a password by type or by its autocomplete hint stays one for this value, whatever the page does to its type.
    if (target)
      pending = { el, target, password: el instanceof HTMLInputElement && (el.type === 'password' || /password/i.test(el.autocomplete)) }
  })
  listen('change', (e) => {
    if (!on || !e.isTrusted) return
    const el = first(e)
    if (!(el instanceof HTMLSelectElement)) return
    const owner = resolve(el),
      target = owner && targetOf(owner)
    if (!target) return
    flush()
    emit({ kind: 'select', target, values: Array.from(el.selectedOptions).map((o) => o.value || o.label) })
  })
  listen('focusout', (e) => {
    const el = first(e)
    if (pending && el && pending.el.contains(el)) flush()
  })
  listen('pagehide', flush)
  listen('keyup', (e) => {
    if (e.isTrusted && (e as KeyboardEvent).key === 'Enter') enterDown = false
  })
  listen('keydown', (e) => {
    const k = e as KeyboardEvent
    if (!on || !k.isTrusted || k.isComposing) return
    if (k.key === 'Enter') {
      enterDown = true
      clearTimeout(enterTimer)
      enterTimer = setTimeout(() => (enterDown = false), 1000)
    }
    if (k.repeat || k.ctrlKey || k.altKey || k.metaKey || !cfg.keys.includes(k.key)) return
    const el = resolve(first(e)),
      target = el && targetOf(el)
    flush()
    if (target) emit({ kind: 'press', target, key: k.key })
  })
  // The worker's way in: turn recording off (a value still being typed goes out first) and arm or disarm the grab.
  g[hook] = (next: boolean, wantGrab: boolean): void => {
    if (!next) {
      flush()
      on = false
      gone.abort()
      delete g[hook]
      return
    }
    grab = wantGrab
  }
  emit({ kind: 'hello' })
}

/** The script as source for CDP: the page function with the observation's own functions handed in. */
export function recorderSource(binding: string): string {
  const cfg: PageConfig = {
    binding,
    select: SELECTOR,
    cuts: { role: BROWSER_CUTS.role, name: BROWSER_CUTS.name },
    margin: SCRUB_MARGIN,
    valueMax: VALUE_MAX,
    grabMax: GRAB_MAX,
    keys: KEYS,
    notText: NOT_TEXT
  }
  return `(${recorderPage})(${JSON.stringify(cfg)}, ${describe}, ${sameName}, ${frameHost})`
}

type Attached = { session: CDPSession; script: string; contexts: Set<number>; frame?: Frame }
type Tab = { id: string; page: Page; attached: Set<Attached>; frames: Map<Frame, Promise<void>>; undo: (() => void)[]; lost: number }

/**
 * The recorder across a browser's tabs. Each page, and each child frame that lives in its own process, gets its own CDP session
 * (Playwright's page session only covers local frames): the script is registered there as a new-document script of the
 * isolated world, run at once in documents already loaded, with a binding only that world has. Page scripts cannot reach it.
 */
export class BrowserRecorder {
  private readonly binding = `zr_${randomUUID().replaceAll('-', '')}`
  private readonly source = recorderSource(this.binding)
  private tabs = new Map<Page, Tab>()
  private grab = false
  private stopped = false
  private open = true

  constructor(
    private context: BrowserContext,
    private onEvent: (e: RawRecEvent) => void
  ) {}

  /** Starts on a tab, now and for the frames it grows; a failure leaves that tab unrecorded, never the others. */
  async attach(tabId: string, page: Page): Promise<void> {
    if (this.stopped || this.tabs.has(page) || page.isClosed()) return
    const tab: Tab = { id: tabId, page, attached: new Set(), frames: new Map(), undo: [], lost: 0 }
    this.tabs.set(page, tab)
    const on = <A extends unknown[]>(event: string, fn: (...a: A) => void) => {
      page.on(event as 'load', fn as never)
      tab.undo.push(() => page.off(event as 'load', fn as never))
    }
    // A child frame in another process comes with its own target; look again whenever frames appear or finish loading.
    const scan = () => {
      for (const frame of page.frames()) if (frame !== page.mainFrame()) void this.frame(tab, frame)
    }
    on('frameattached', scan)
    on('framenavigated', scan)
    on('load', scan)
    on('close', () => this.drop(tab))
    await this.install(tab, page).catch(() => {})
    scan()
  }

  private drop(tab: Tab): void {
    for (const undo of tab.undo.splice(0)) undo()
    this.tabs.delete(tab.page)
  }

  private frame(tab: Tab, frame: Frame): Promise<void> {
    let work = tab.frames.get(frame)
    if (!work) {
      // A frame in the page's own process has no session of its own (it throws): the page's script already covers it.
      work = this.install(tab, frame).catch(() => {})
      tab.frames.set(frame, work)
      // Kept only while its session lives: a navigation into another process swaps the target, and the next scan installs again.
      void work.then(() => {
        if (![...tab.attached].some((a) => a.frame === frame)) tab.frames.delete(frame)
      })
    }
    return work
  }

  private async install(tab: Tab, target: Page | Frame): Promise<void> {
    const session = await this.context.newCDPSession(target)
    const attached: Attached = { session, script: '', contexts: new Set(), ...('mainFrame' in target ? {} : { frame: target }) }
    if (this.stopped) {
      await session.detach().catch(() => {})
      return
    }
    tab.attached.add(attached)
    session.on('close', () => {
      tab.attached.delete(attached)
      if (attached.frame) tab.frames.delete(attached.frame)
    })
    session.on('Runtime.bindingCalled', (e) => {
      if (e.name !== this.binding || this.stopped) return
      const parsed = parseRecorderPayload(e.payload)
      if (!parsed) return
      if (parsed.kind === 'hello') {
        attached.contexts.add(e.executionContextId)
        void this.set(attached, e.executionContextId, true)
        return
      }
      // One-shot across every document: the others must not stay armed and swallow the next click.
      if (parsed.kind === 'grab') this.setGrab(false)
      this.onEvent({ tabId: tab.id, ...parsed } as RawRecEvent)
    })
    // Page.enable and Runtime.enable: a session's scripts and bindings only apply to the documents of a session that has them on.
    await session.send('Page.enable')
    await session.send('Runtime.enable')
    await session.send('Runtime.addBinding', { name: this.binding, executionContextName: WORLD })
    const added = await session.send('Page.addScriptToEvaluateOnNewDocument', {
      source: this.source,
      worldName: WORLD,
      runImmediately: true
    })
    attached.script = added.identifier
  }

  /** Pushes the recording and grab state into one document's script; a document that is gone has nothing to tell. */
  private async set(a: Attached, contextId: number, on: boolean): Promise<void> {
    await a.session
      .send('Runtime.evaluate', { expression: `globalThis.__zr_${this.binding}?.(${on},${on && this.grab})`, contextId, silent: true })
      .catch(() => {})
  }

  setGrab(on: boolean): void {
    this.grab = on
    if (this.stopped) return
    for (const tab of this.tabs.values()) for (const a of tab.attached) for (const id of a.contexts) void this.set(a, id, true)
  }

  /** Reports a value left in a field, then removes every script, binding and session; nothing is reported after this resolves. */
  async stop(): Promise<void> {
    if (this.stopped) return
    this.open = false
    const all = [...this.tabs.values()].flatMap((t) => [...t.attached])
    // Events and a command's answer come in order on a session, so the flush has been reported when its evaluate returns.
    await Promise.all(all.flatMap((a) => [...a.contexts].map((id) => this.set(a, id, false))))
    this.stopped = true
    this.grab = false
    for (const tab of this.tabs.values()) for (const undo of tab.undo.splice(0)) undo()
    await Promise.all(
      all.map(async (a) => {
        if (a.script) await a.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: a.script }).catch(() => {})
        await a.session.send('Runtime.removeBinding', { name: this.binding }).catch(() => {})
        await a.session.detach().catch(() => {})
      })
    )
    this.tabs.clear()
  }

  /** The browser is going away: nothing to flush or detach. */
  abandon(): void {
    this.stopped = true
    this.open = false
    this.tabs.clear()
  }

  /** A file chooser opened in a tab: Playwright reports it, the page script cannot see it. */
  fileChooser(tabId: string): void {
    if (this.open) this.onEvent({ tabId, kind: 'fileChooser' })
  }
}
