import type { TabAct, TabFailure, TabObservation } from '@zumibot/shared/webTab'
import {
  HIDDEN,
  PATH_CAP,
  TITLE_CAP,
  fitPage,
  hideMasked,
  passiveRole,
  protectedField,
  sameElement,
  type Described
} from '../state/tabPage'

// Runs in the user's tab (isolated world) while an agent may use it: it shows that with an outline and a Stop button, reads the
// page, and clicks and types in it. The panel (tabRun.ts) injects it only after the user's Allow, and sends it checked commands.

type Acted = { label?: string } | { code: TabFailure }
/** What tabRun.ts may ask of the page. It does the waiting itself: a page in the background has its timers slowed down. */
export interface TabPage {
  show(agent: string): void
  shown(): boolean
  hide(): void
  observe(): TabObservation | { code: TabFailure }
  act(c: TabAct): Acted
  scroll(deltaY: number): Acted
  /** For how many ms nothing changed, whether anything did since the last act, and whether it shows new signs of loading. */
  quiet(): { ms: number; changed: boolean; busy: boolean }
  has(text: string): boolean
}
declare global {
  // eslint-disable-next-line no-var
  var __zumibotTab: TabPage | undefined
}

const SELECTOR =
  'button,a[href],input,textarea,select,summary,[role],[tabindex],[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'
// Text goes into these by their value; the others are clicked or hold a file.
const TYPED = new Set(['', 'text', 'search', 'tel', 'url', 'email', 'number', 'date', 'time', 'month', 'week', 'datetime-local', 'color'])
const WALK_MAX = 50_000

// By name, not instanceof: an element of a frame has another window's classes.
const tagOf = (el: Element): string => el.tagName.toLowerCase()
const typeOf = (el: Element): string => (el.getAttribute('type') ?? '').trim().toLowerCase()
const isInput = (el: Element): el is HTMLInputElement => tagOf(el) === 'input'
const isArea = (el: Element): el is HTMLTextAreaElement => tagOf(el) === 'textarea'
const isSelect = (el: Element): el is HTMLSelectElement => tagOf(el) === 'select'
const shadowOf = (el: Element): ShadowRoot | null => {
  try {
    return chrome.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot
  } catch {
    return el.shadowRoot
  }
}
const frameDoc = (el: Element): Document | null => {
  if (tagOf(el) !== 'iframe') return null
  try {
    return (el as HTMLIFrameElement).contentDocument
  } catch {
    return null
  }
}
const styleOf = (el: Element): CSSStyleDeclaration => (el.ownerDocument.defaultView ?? window).getComputedStyle(el)
const drawnAsDots = (el: Element): boolean => {
  const v = styleOf(el).getPropertyValue('-webkit-text-security')
  return v !== '' && v !== 'none'
}
const isProtected = (el: Element): boolean =>
  protectedField(isInput(el) ? el.type : '', el.getAttribute('autocomplete') ?? '') || drawnAsDots(el)
const isVisible = (el: Element): el is HTMLElement =>
  'innerText' in el && el.getClientRects().length > 0 && (el.checkVisibility?.({ checkVisibilityCSS: true }) ?? true)

/** A label's own words: one around its field also holds that field's options or text. */
function labelText(label: Element): string {
  const walk = label.ownerDocument.createTreeWalker(label, NodeFilter.SHOW_TEXT)
  let out = ''
  while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest('select,textarea,script,style')) out += walk.currentNode.nodeValue
  return out
}

function describe(el: Element): Described | null {
  if (!isVisible(el)) return null
  const tag = tagOf(el),
    type = typeOf(el)
  const button = isInput(el) && ['submit', 'button', 'reset'].includes(type)
  const byTag: Record<string, string> = {
    button: 'button',
    a: 'link',
    textarea: 'textbox',
    select: 'combobox',
    summary: 'button',
    input: button ? 'button' : type === 'checkbox' || type === 'radio' ? type : 'textbox'
  }
  const role = el.getAttribute('role') ?? byTag[tag] ?? (el.isContentEditable ? 'textbox' : tag)
  // Named for screen readers only: nothing to press, and its text is in the page's. A pointer that starts here says otherwise.
  if (passiveRole(role) && !(tag in byTag) && !el.isContentEditable && el.tabIndex < 0) {
    const points = (e: Element | null): boolean => e !== null && styleOf(e).cursor === 'pointer'
    if (!points(el) || points(el.parentElement)) return null
  }
  const secret = isProtected(el)
  const ids = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter((id) => id !== '')
  const scope = el.getRootNode() as Document | ShadowRoot
  const labelled = ids
    .map((id) => scope.getElementById?.(id)?.textContent ?? '')
    .join(' ')
    .trim()
  const labels = 'labels' in el ? Array.from((el as HTMLInputElement).labels ?? []).map(labelText) : []
  const own = isSelect(el) || el.isContentEditable || secret ? '' : el.innerText
  const name =
    (button ? (el as HTMLInputElement).value : '') ||
    el.getAttribute('aria-label') ||
    labelled ||
    labels.join(' ').trim() ||
    own.trim() ||
    el.getAttribute('placeholder') ||
    el.getAttribute('title') ||
    ''
  let text = ''
  if (secret) text = HIDDEN
  else if (isSelect(el)) {
    const options = Array.from(el.options)
    const chosen = options.filter((o) => o.selected).map((o) => o.label)
    text = `Chosen: ${chosen.join(', ')}. Options: ${options.map((o) => o.label).join(' | ')}`
  } else if (isInput(el)) text = type === 'checkbox' || type === 'radio' ? (el.checked ? 'checked' : 'not checked') : button ? '' : el.value
  else if (isArea(el)) text = el.value
  else text = el.innerText
  return { role, name: name.trim(), text }
}

interface Reach {
  found: Element[]
  text: string
  masked: string[]
}
/** Everything of the page we can reach: shadow roots, also closed ones, and frames of the same site. Our own outline is left out. */
function reach(): Reach {
  const out: Reach = { found: [], text: '', masked: [] }
  const texts: string[] = []
  let left = WALK_MAX
  const walk = (root: Document | ShadowRoot): void => {
    if ('body' in root) texts.push(root.body?.innerText ?? '')
    // A shadow root's text is in no innerText but its own children's.
    else for (const c of Array.from(root.children)) if ('innerText' in c && isVisible(c)) texts.push(c.innerText)
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (left-- <= 0) return
      if (el === ui?.host) continue
      if (el.matches(SELECTOR)) out.found.push(el)
      // Only where the dots begin: what is inside is part of that text.
      if ('innerText' in el && !isInput(el) && !isArea(el) && drawnAsDots(el) && !(el.parentElement && drawnAsDots(el.parentElement)))
        out.masked.push((el as HTMLElement).innerText)
      const inner = shadowOf(el) ?? frameDoc(el)
      if (inner) {
        watch(inner)
        walk(inner)
      }
    }
  }
  walk(document)
  out.text = texts.filter((t) => t.trim() !== '').join('\n')
  return out
}

// When the page last changed. Classes and styles are left out: an animation would never let it rest.
let changedAt = performance.now()
let changed = false
const watcher = new MutationObserver(() => {
  changedAt = performance.now()
  changed = true
})
const watched = new WeakSet<Node>()
function watch(root: Document | ShadowRoot): void {
  if (watched.has(root)) return
  watched.add(root)
  watcher.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ['aria-busy', 'aria-expanded', 'aria-hidden', 'aria-selected', 'aria-checked', 'hidden', 'disabled', 'open']
  })
}
watch(document)
const LOADING =
  '[aria-busy="true"],[role="progressbar"],progress,[class*="spinner" i],[class*="skeleton" i],[class*="loading" i],[class*="loader" i]'
const loading = (): Element[] => Array.from(document.querySelectorAll(LOADING)).filter(isVisible)
/** What looked like loading before the act: a progress bar that is always there says nothing. */
let before = new Set<Element>()
function mark(): void {
  before = new Set(loading())
  changedAt = performance.now()
  changed = false
}

// Three random letters for this load of the page, so a reference from another page or reply never names something here.
const generation = Array.from(crypto.getRandomValues(new Uint8Array(3)), (n) => String.fromCharCode(97 + (n % 26))).join('')
let count = 0
interface Known extends Described {
  ref: string
  near: string
}
const known = new WeakMap<Element, Known>()
let refs = new Map<string, Element>()
/** The row an element is in, as text: a list may reuse the same button for another row. */
const nearOf = (el: Element): string => {
  const row = el.closest('tr,li,[role="row"],[role="listitem"],[role="option"]')
  return row && 'innerText' in row ? (row as HTMLElement).innerText.slice(0, 500) : ''
}

function observe(): TabObservation {
  const all = reach()
  const page = fitPage(hideMasked(all.text, all.masked), all.found, describe)
  refs = new Map()
  return {
    // Without its query, which may hold a token.
    path: location.pathname.slice(0, PATH_CAP),
    title: document.title.slice(0, TITLE_CAP),
    text: page.text,
    elements: page.elements.map(({ el, role, name, text }) => {
      const now = { role, name, text, near: nearOf(el) }
      const old = known.get(el)
      const ref = old && sameElement(old, now) ? old.ref : `${generation}${++count}`
      known.set(el, { ...now, ref })
      refs.set(ref, el)
      return { ref, role, name, text }
    })
  }
}

const composedParent = (n: Node): Node | null => n.parentNode ?? (n as ShadowRoot).host ?? null
/** The element drawn at a point of its own document, our bar left out. */
function drawnAt(doc: Document, x: number, y: number): Element | null {
  let el: Element | null = doc.elementsFromPoint(x, y).find((e) => e !== ui?.host) ?? null
  for (;;) {
    const inner: Element | null = (el && shadowOf(el)?.elementFromPoint(x, y)) ?? null
    if (!inner || inner === el) return el
    el = inner
  }
}
/** A point of `el` that nothing else covers, in its own window's pixels, or null. */
function openPoint(el: HTMLElement): { x: number; y: number } | null {
  const doc = el.ownerDocument,
    view = doc.defaultView ?? window
  const mid = (from: number, size: number, max: number): number =>
    (Math.max(0, Math.min(from, max)) + Math.max(0, Math.min(from + size, max))) / 2
  // A link over two lines has nothing in the middle of its box, so its first line is tried too.
  for (const r of [el.getBoundingClientRect(), el.getClientRects()[0]]) {
    if (!r) continue
    const x = mid(r.x, r.width, view.innerWidth),
      y = mid(r.y, r.height, view.innerHeight)
    const hit = drawnAt(doc, x, y)
    if (!hit) continue
    const mine: Node[] = [el, ...('labels' in el ? Array.from((el as HTMLInputElement).labels ?? []) : [])]
    let n: Node | null = hit
    while (n && !mine.includes(n)) n = composedParent(n)
    if (!n) continue
    // The frame it is in must be open there too.
    let frame = view.frameElement,
      at = { x, y },
      open = true
    while (frame && open) {
      const f = frame.getBoundingClientRect()
      at = { x: at.x + f.x + frame.clientLeft, y: at.y + f.y + frame.clientTop }
      open = drawnAt(frame.ownerDocument, at.x, at.y) === frame
      frame = frame.ownerDocument.defaultView?.frameElement ?? null
    }
    if (open) return { x, y }
  }
  return null
}

const tellPage = (el: Element, type: 'input' | 'change', data?: string): void => {
  const init = { bubbles: true, composed: true }
  el.dispatchEvent(type === 'input' ? new InputEvent('input', { ...init, inputType: 'insertText', data }) : new Event('change', init))
}

function click(el: HTMLElement, at: { x: number; y: number }): void {
  const init = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, button: 0, detail: 1 }
  const pointer = { ...init, pointerId: 1, isPrimary: true, pointerType: 'mouse' }
  el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
  // As a real press: the page may keep the focus where it is.
  if (el.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }))) el.focus({ preventScroll: true })
  el.dispatchEvent(new PointerEvent('pointerup', pointer))
  el.dispatchEvent(new MouseEvent('mouseup', init))
  el.click()
}

/** False when this is no field for text, or the page's field refuses it. */
function type(el: HTMLElement, text: string): boolean {
  if (isArea(el) || (isInput(el) && TYPED.has(typeOf(el)))) {
    el.focus({ preventScroll: true })
    // This world has its own view of the element, so a page that wraps `value` (React does) still sees a change.
    el.value = text
    if (text !== '' && el.value === '') return false
    tellPage(el, 'input', text)
    tellPage(el, 'change')
    return true
  }
  if (!el.isContentEditable) return false
  el.focus({ preventScroll: true })
  const doc = el.ownerDocument
  doc.getSelection()?.selectAllChildren(el)
  return text === '' ? doc.execCommand('delete') || el.innerText.trim() === '' : doc.execCommand('insertText', false, text)
}

function select(el: HTMLElement, values: string[]): 'invalid' | 'disabled' | null {
  if (!isSelect(el) || (!el.multiple && values.length !== 1)) return 'invalid'
  const options = Array.from(el.options)
  const chosen = values.map((v) => options.find((o) => o.value === v) ?? options.find((o) => o.label.trim() === v.trim()))
  if (chosen.some((o) => !o)) return 'invalid'
  if (chosen.some((o) => o!.disabled)) return 'disabled'
  for (const o of options) o.selected = chosen.includes(o)
  tellPage(el, 'input')
  tellPage(el, 'change')
  return null
}

function act(c: TabAct): Acted {
  const el = refs.get(c.ref),
    was = el && known.get(el)
  if (!el || !was) return { code: 'stale' }
  if (!el.isConnected || !isVisible(el)) return { code: 'gone' }
  const now = describe(el)
  if (!now || !sameElement(was, { ...now, near: nearOf(el) })) return { code: 'stale' }
  // Pressing a protected field is fine; its content is not ours.
  if (c.op !== 'click' && isProtected(el)) return { code: 'protected' }
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return { code: 'disabled' }
  if (c.op === 'type' && (el as HTMLInputElement).readOnly === true) return { code: 'disabled' }
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
  const at = openPoint(el)
  if (!at) return { code: 'covered' }
  mark()
  if (c.op === 'click') click(el, at)
  else if (c.op === 'type') {
    if (!type(el, c.text)) return { code: 'invalid' }
  } else {
    const code = select(el, c.values)
    if (code) return { code }
  }
  return { label: now.name.slice(0, PATH_CAP) }
}

/** The page itself, or the box under its middle when the page does not scroll that way (many apps). */
function scroll(deltaY: number): Acted {
  mark()
  const can = (el: Element): boolean => (deltaY < 0 ? el.scrollTop > 0 : Math.ceil(el.scrollTop + el.clientHeight) < el.scrollHeight)
  let target: Element | null = document.scrollingElement
  if (!target || !can(target)) {
    let n: Node | null = drawnAt(document, innerWidth / 2, innerHeight / 2)
    while (n && !('scrollTop' in n && can(n as Element) && /auto|scroll/.test(styleOf(n as Element).overflowY))) n = composedParent(n)
    target = n as Element | null
  }
  target?.scrollBy({ top: deltaY, behavior: 'instant' })
  return {}
}

let ui: { host: HTMLElement; agent: string } | null = null
let port: chrome.Port | null = null

function outline(agent: string): HTMLElement {
  const host = document.createElement('div')
  host.style.cssText =
    'all:initial;position:fixed;inset:0;width:100vw;height:100vh;border:0;padding:0;margin:0;background:none;pointer-events:none;z-index:2147483647'
  // Closed and with a constructed sheet, as the picker's: the page can neither press Stop nor restyle it.
  const root = host.attachShadow({ mode: 'closed' })
  const css = new CSSStyleSheet()
  css.replaceSync(`
    .edge { position: fixed; inset: 0; box-sizing: border-box; border: 3px solid #2563eb; pointer-events: none }
    .bar { position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px;
      max-width: calc(100vw - 40px); box-sizing: border-box; padding: 5px 6px 5px 14px; border-radius: 999px; pointer-events: auto;
      font: 13px/1.5 system-ui, sans-serif; color: #fff; background: #1d4ed8; box-shadow: 0 2px 12px rgb(0 0 0 / .3) }
    .who { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
    button { flex: none; font: inherit; font-weight: 600; color: #1d4ed8; background: #fff; border: 0; border-radius: 999px; padding: 3px 12px; cursor: pointer }
    button:focus-visible { outline: 2px solid #fff; outline-offset: 2px }`)
  root.adoptedStyleSheets = [css]
  const edge = document.createElement('div')
  edge.className = 'edge'
  const bar = document.createElement('div')
  bar.className = 'bar'
  const who = document.createElement('span')
  who.className = 'who'
  who.textContent = `${agent} is using this tab`
  const stop = document.createElement('button')
  stop.type = 'button'
  stop.textContent = 'Stop'
  stop.addEventListener('click', (e) => {
    if (e.isTrusted) port?.postMessage('stop')
  })
  bar.append(who, stop)
  root.append(edge, bar)
  document.documentElement.append(host)
  // The top layer, so a page's own dialog does not cover Stop.
  try {
    host.popover = 'manual'
    host.showPopover()
  } catch {
    // An old page mode without popovers: the z-index does.
  }
  return host
}

function ready(): boolean {
  if (ui && !ui.host.isConnected) mine.show(ui.agent)
  return ui !== null
}
const mine: TabPage = {
  show(agent) {
    mine.hide()
    ui = { host: outline(agent), agent }
  },
  shown: () => ui !== null && port !== null,
  hide() {
    ui?.host.remove()
    ui = null
  },
  // A page that rebuilt itself took the outline along: nothing is done without it.
  observe: () => (ready() ? observe() : { code: 'ended' }),
  act: (c) => (ready() ? act(c) : { code: 'ended' }),
  scroll: (deltaY) => (ready() ? scroll(deltaY) : { code: 'ended' }),
  quiet: () => ({ ms: performance.now() - changedAt, changed, busy: loading().some((el) => !before.has(el)) }),
  has: (text) => reach().text.includes(text)
}

// An older copy (another reply, or a reloaded extension) lets go first.
globalThis.__zumibotTab?.hide()
globalThis.__zumibotTab = mine
// The panel holds this open while the agent may use the tab: closing the panel takes the outline away.
chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'tab' || globalThis.__zumibotTab !== mine) return
  port = p
  p.onDisconnect.addListener(() => {
    if (port !== p) return
    port = null
    mine.hide()
  })
})
