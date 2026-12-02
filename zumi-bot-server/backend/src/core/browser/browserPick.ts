import { PICK_HTML_MAX, PICK_SELECTOR_MAX, pickLabel } from '@zumibot/shared/picks'
import type { PickBox, PickHover, PickRect } from '@zumibot/shared/picks'
import { BROWSER_CUTS, SCRUB_MARGIN } from './browserLimits'
import { COMPUTED_STYLE_PROPS, STYLE_VALUE_MAX } from './browserStyle'

/** `hover` only measures the element under the point (the viewer's outline); otherwise the whole pick is read and shot. */
export interface PickRequest {
  x: number
  y: number
  hover: boolean
}
export interface CleanPick {
  label: string
  selectors: string[]
  box: PickBox
  html: string
  style: Record<string, string>
  url: string
  title: string
  base64: string
  width: number
  height: number
}
/** What the after-shot asks the worker for: the page, how to find the element again, and the settle after the network goes quiet. */
export interface PickShotRequest {
  url: string
  selectors: string[]
  box: PickBox
  /** Rendering time after Playwright's `networkidle` (500 ms without a request, its own fixed length). */
  settleMs: number
}
/** What the worker answers: the PNG goes to the server's own store and nowhere else. */
export interface PickShotData {
  base64: string
  width: number
  height: number
  matched: 'selector' | 'box'
  reopened: boolean
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
/** The server builds the request, but the worker still refuses anything malformed rather than guess. */
export function validPickShotRequest(r: unknown): r is PickShotRequest {
  const o = r as Record<string, unknown> | null
  if (!o || typeof o !== 'object' || typeof o.url !== 'string' || o.url.length > BROWSER_CUTS.url + SCRUB_MARGIN) return false
  try {
    const u = new URL(o.url)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return false
  } catch {
    return false
  }
  const box = o.box as Record<string, unknown> | null
  return (
    Array.isArray(o.selectors) &&
    o.selectors.length <= PICK_SELECTORS_MAX &&
    o.selectors.every((s) => typeof s === 'string' && s.length > 0 && s.length <= PICK_SELECTOR_MAX) &&
    !!box &&
    typeof box === 'object' &&
    (['x', 'y', 'width', 'height', 'scrollX', 'scrollY', 'viewportWidth', 'viewportHeight'] as const).every((k) => finite(box[k])) &&
    finite(o.settleMs) &&
    o.settleMs >= 0 &&
    o.settleMs <= 10_000
  )
}
/** The part of a viewport-space rect that is on screen, as whole pixels; null when none of it is. */
export function visiblePart(rect: PickRect, viewport: { width: number; height: number }): PickRect | null {
  const left = Math.max(0, Math.floor(rect.x)),
    top = Math.max(0, Math.floor(rect.y))
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width)),
    bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height))
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
}

/** The label's longest kept length; the worker hands it over SCRUB_MARGIN longer, as every page string (browserLimits.ts). */
export const PICK_LABEL_MAX = 120
const TAG_MAX = 64
/** At most one selector of each kind: id, data-*, attribute, classes, path. */
export const PICK_SELECTORS_MAX = 5

export function validPickRequest(r: unknown): r is PickRequest {
  const o = r as Record<string, unknown> | null
  return (
    !!o &&
    typeof o === 'object' &&
    typeof o.x === 'number' &&
    Number.isFinite(o.x) &&
    typeof o.y === 'number' &&
    Number.isFinite(o.y) &&
    typeof o.hover === 'boolean'
  )
}

/** The values the page-side readers get; the snippet and selector bounds of Task 1, with the margin the scrub needs. */
export interface PickReadLimits {
  htmlMax: number
  depth: number
  attrMax: number
  selectorMax: number
  classMax: number
}
export const pickReadLimits = (depth: number, attrMax: number): PickReadLimits => ({
  htmlMax: PICK_HTML_MAX + SCRUB_MARGIN,
  depth,
  attrMax,
  selectorMax: PICK_SELECTOR_MAX,
  classMax: PICK_LABEL_MAX + SCRUB_MARGIN
})

/** Page-side, in the element's own frame: its tag and first class, for the hover label. Self-contained, since it is serialized. */
export function readTag(start: Element, a: PickReadLimits): { tag: string; className: string } {
  const el = start.nodeType === 1 ? start : start.parentElement!
  const first = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
  return { tag: el.localName, className: first.slice(0, a.classMax) }
}

/**
 * Page-side, in the element's own frame, serialized, so self-contained: selectors (id, data-*, attribute, class, path, each
 * matching this element alone, none longer than the limit: one too long is skipped, never cut, so a secret in it stays whole for
 * the scrub) and the HTML snippet. The snippet never holds a typed value: input, textarea and select values, the text of a
 * textarea, of an editable area and of anything masked (the vault masks every field it fills with -webkit-text-security).
 */
export function readPick(start: Element, a: PickReadLimits): { tag: string; className: string; selectors: string[]; html: string } {
  const el = start.nodeType === 1 ? start : start.parentElement!
  const view = el.ownerDocument.defaultView!
  const root = el.getRootNode() as Document | ShadowRoot
  const unique = (sel: string): boolean => {
    try {
      const all = root.querySelectorAll(sel)
      return all.length === 1 && all[0] === el
    } catch {
      return false
    }
  }
  const quote = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ') + '"'
  const selectors: string[] = []
  const add = (sel: string): boolean => {
    if (sel.length > a.selectorMax || selectors.includes(sel) || !unique(sel)) return false
    selectors.push(sel)
    return true
  }
  const tag = el.localName
  if (el.id) add('#' + view.CSS.escape(el.id))
  // Test hooks only: any other data-* is app state (ids, tokens, JSON) and says nothing stable about the element.
  for (const name of ['data-testid', 'data-test', 'data-cy']) {
    const v = el.getAttribute(name)
    if (v && add('[' + name + '=' + quote(v) + ']')) break
  }
  for (const name of ['name', 'aria-label', 'role']) {
    const v = el.getAttribute(name)
    if (v && add(tag + '[' + name + '=' + quote(v) + ']')) break
  }
  const classes = Array.from(el.classList).slice(0, 4)
  if (classes.length) add(tag + classes.map((c) => '.' + view.CSS.escape(c)).join(''))
  // From the element upward until the path alone matches it.
  const parts: string[] = []
  for (let node: Element | null = el; node; node = node.parentElement) {
    const same = node.parentElement ? Array.from(node.parentElement.children).filter((c) => c.localName === node!.localName) : []
    parts.unshift(node.localName + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : ''))
    const path = parts.join(' > ')
    if (unique(path)) {
      add(path)
      break
    }
  }

  const VOID = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']
  const hidesText = (e: Element) => {
    const masked = view.getComputedStyle(e).getPropertyValue('-webkit-text-security')
    return (
      ['textarea', 'script', 'style', 'noscript'].includes(e.localName) ||
      (masked !== '' && masked !== 'none') ||
      (e as HTMLElement).isContentEditable === true
    )
  }
  const write = (e: Element, depth: number): string => {
    const name = e.localName
    const field = ['input', 'textarea', 'select'].includes(name) || hidesText(e)
    let out = '<' + name
    for (const at of Array.from(e.attributes)) {
      if (at.name === 'value' && field) continue
      out += ' ' + at.name.slice(0, a.attrMax) + '="' + at.value.slice(0, a.attrMax).replace(/"/g, '&quot;') + '"'
    }
    out += '>'
    if (VOID.includes(name)) return out
    if (depth >= a.depth || hidesText(e)) return out + (e.childNodes.length ? '…' : '') + '</' + name + '>'
    for (const child of Array.from(e.childNodes)) {
      if (out.length > a.htmlMax) break
      if (child.nodeType === 1) out += write(child as Element, depth + 1)
      else if (child.nodeType === 3) out += (child.nodeValue ?? '').replace(/\s+/g, ' ').trim()
    }
    return out + '</' + name + '>'
  }
  const first = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
  return { tag, className: first.slice(0, a.classMax), selectors, html: write(el, 0).slice(0, a.htmlMax) }
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')
const px = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) / 100 : null)

function cleanRect(raw: unknown): PickRect | null {
  const r = record(raw)
  const x = px(r.x),
    y = px(r.y),
    width = px(r.width),
    height = px(r.height)
  return x === null || y === null || width === null || height === null || width < 0 || height < 0 ? null : { x, y, width, height }
}
function cleanBox(raw: unknown): PickBox | null {
  const rect = cleanRect(raw)
  const r = record(raw)
  const scrollX = px(r.scrollX),
    scrollY = px(r.scrollY),
    viewportWidth = px(r.viewportWidth),
    viewportHeight = px(r.viewportHeight)
  if (!rect || scrollX === null || scrollY === null || viewportWidth === null || viewportHeight === null) return null
  return { ...rect, scrollX, scrollY, viewportWidth, viewportHeight }
}
function cleanSelectors(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s): s is string => typeof s === 'string' && s !== '')
    .slice(0, PICK_SELECTORS_MAX)
    .map((s) => s.slice(0, PICK_SELECTOR_MAX))
}
/** The label's class is cut with the margin: a vault secret in it is still whole when the manager scrubs, which cuts afterwards. */
function labelOf(r: Record<string, unknown>, rect: PickRect): string | null {
  const tag = text(r.tag, TAG_MAX)
  return tag ? pickLabel(tag, text(r.className, PICK_LABEL_MAX + SCRUB_MARGIN), rect.width, rect.height) : null
}

/** What the page-side tag read and the CDP box gave, rebuilt: the page can replace any function the read used. */
export function cleanHover(raw: unknown): PickHover | null {
  const r = record(raw)
  const rect = cleanRect(r.rect)
  const label = rect && labelOf(r, rect)
  return rect && label ? { rect, label } : null
}

/**
 * Node's own rebuild of a pick, from what the page-side reads and the CDP calls returned: only known fields, strings cut (with
 * the margin the scrub needs where the limit is for the agent's view), finite numbers, at most five selectors. Null when the box,
 * the image or the tag is unusable.
 */
export function cleanPick(raw: unknown): CleanPick | null {
  const r = record(raw)
  const box = cleanBox(r.box)
  const label = box && labelOf(r, box)
  const width = px(r.width),
    height = px(r.height)
  const base64 = text(r.base64, Number.MAX_SAFE_INTEGER)
  if (!box || !label || !base64 || width === null || height === null || width < 1 || height < 1) return null
  const from = record(r.style)
  const style: Record<string, string> = {}
  for (const prop of COMPUTED_STYLE_PROPS) {
    const v = Object.hasOwn(from, prop) ? from[prop] : undefined
    if (typeof v === 'string') style[prop] = v.slice(0, STYLE_VALUE_MAX + SCRUB_MARGIN)
  }
  return {
    label,
    selectors: cleanSelectors(r.selectors),
    box,
    html: text(r.html, PICK_HTML_MAX + SCRUB_MARGIN),
    style,
    url: text(r.url, BROWSER_CUTS.url + SCRUB_MARGIN),
    title: text(r.title, BROWSER_CUTS.title + SCRUB_MARGIN),
    base64,
    width: Math.round(width),
    height: Math.round(height)
  }
}
