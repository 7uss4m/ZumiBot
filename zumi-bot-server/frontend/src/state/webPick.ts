import type { PickReadLimits } from '@zumibot/shared/pickRead'
import { PICK_ATTR_MAX, PICK_HTML_DEPTH, PICK_HTML_MAX, PICK_SELECTOR_MAX } from '@zumibot/shared/picks'
import type { PickBox, PickRect, PickRole } from '@zumibot/shared/picks'
import { isNewer, parseVersion } from '@zumibot/shared/update'
import type { WebPickElement } from '@zumibot/shared/webPick'

// What the Chrome extension's panel decides, apart from React and the chrome.* APIs (docs/architecture/chrome-extension.md).

/** The toolbar click, as the background script leaves it for the panel. */
export interface Arm {
  tabId: number
  windowId: number
  at: number
  /** The shortcut picks even while the panel is only opening; the toolbar button just opens it then. */
  now: boolean
}
/** An older click is not acted on: the panel was opened by hand, and the page may have changed. */
export const ARM_MS = 5000
export function armFor(v: unknown, windowId: number, now: number): Arm | null {
  const a = v as Partial<Arm> | null | undefined
  if (typeof a?.tabId !== 'number' || a.windowId !== windowId || typeof a.at !== 'number') return null
  return now - a.at <= ARM_MS ? (a as Arm) : null
}

const BUILD_RE = /^(\S+) \((\w+)\)$/
/**
 * The server's build of the extension when this browser should get it, else null. Both are `<version> (<hash>)`. The hash alone
 * says whether they differ, since most releases leave the extension as it was; an older server's copy is no update.
 */
export function newerShell(mine: string | undefined, theirs: unknown): string | null {
  const a = BUILD_RE.exec(mine ?? '')
  const b = typeof theirs === 'string' ? BUILD_RE.exec(theirs) : null
  if (!a || !b || a[2] === b[2] || !parseVersion(b[1]!) || isNewer(a[1]!, b[1]!)) return null
  return b[0]
}

/**
 * Whether a toolbar click starts a pick, or only lets ZumiBot into the tab. It picks when the tab was open to us already, or
 * when the last Pick there failed for want of this very click; never when it only just opened the panel.
 */
export const clickPicks = (c: { now: boolean; opening: boolean; offered: boolean; wanted: boolean }): boolean =>
  c.now || (!c.opening && (c.offered || c.wanted))

export type PageElement = Pick<WebPickElement, 'tag' | 'className' | 'selectors' | 'html'>
/** What the page-side picker answers: the element read twice, so the Text switch needs no second look at the page. */
export interface PagePick {
  page: string
  box: PickBox
  /** The part of it on screen, in CSS pixels. */
  part: PickRect
  /** The viewport's width with its scrollbar, which is what Chrome captures. */
  shotWidth: number
  style: Record<string, string>
  withText: PageElement
  noText: PageElement
}

/** Room past the kept lengths, so the server finds a vault secret whole before it cuts. */
const MARGIN = 8192
export const ownLimits = (text: boolean): PickReadLimits => ({
  htmlMax: PICK_HTML_MAX + MARGIN,
  depth: PICK_HTML_DEPTH,
  attrMax: PICK_ATTR_MAX,
  selectorMax: PICK_SELECTOR_MAX,
  classMax: 120,
  own: { text }
})
/** A style's addresses can be signed links to private files. */
export const maskUrls = (value: string): string => value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/gi, 'url(…)')

export interface DraftPick {
  key: string
  role: PickRole
  got: PagePick
  /** A PNG data URL, or null when Chrome gave no picture. */
  shot: string | null
  picture: boolean
  text: boolean
}

/** What the shell handed over, or null: only the shape this page draws from. The server checks and cleans the element itself. */
export function draftPick(v: unknown): DraftPick | null {
  const d = v as Partial<DraftPick> | null
  const page = (e: unknown): boolean => {
    const x = e as Partial<PageElement> | undefined
    return typeof x?.tag === 'string' && typeof x.className === 'string' && typeof x.html === 'string' && Array.isArray(x.selectors)
  }
  if (!d || typeof d.key !== 'string' || !d.got || typeof d.got.page !== 'string' || !d.got.style) return null
  if (!page(d.got.withText) || !page(d.got.noText)) return null
  const shot = typeof d.shot === 'string' && d.shot.startsWith('data:image/png;base64,') ? d.shot : null
  return { key: d.key, role: 'target', got: d.got, shot, picture: true, text: true }
}

export function toElement(d: DraftPick, role = d.role): WebPickElement {
  const { page, box, style } = d.got
  const el = d.text ? d.got.withText : d.got.noText
  return { ...el, role, box, style, page, image: d.picture && d.shot ? d.shot.slice(d.shot.indexOf(',') + 1) : null }
}

/** The exact words that go with a pick, for the "What is sent" fold. */
export function sentText(d: DraftPick): string {
  const e = toElement(d)
  const styles = Object.entries(e.style)
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}: ${v}`)
  return [`Page: ${e.page}`, `Selectors: ${e.selectors.join('  |  ') || 'none'}`, `HTML: ${e.html}`, `Styles: ${styles.join('; ')}`].join(
    '\n'
  )
}

/**
 * Where to cut `part` (CSS pixels) from a capture of the whole viewport, which is in device pixels: the scale comes from the
 * capture itself, so page zoom and display scaling need no guess. `out` is at most CSS size.
 */
export function cropOf(part: PickRect, cssWidth: number, shotWidth: number): { from: PickRect; width: number; height: number } {
  const k = shotWidth / cssWidth
  return {
    from: { x: part.x * k, y: part.y * k, width: part.width * k, height: part.height * k },
    width: Math.max(1, Math.round(part.width)),
    height: Math.max(1, Math.round(part.height))
  }
}

/** "Chrome on Linux": how Settings names this browser. */
export function browserName(ua: string): string {
  const app = /\bEdg\//.test(ua) ? 'Edge' : /\bOPR\//.test(ua) ? 'Opera' : 'Chrome'
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${app} on ${os}` : app
}

/** The match pattern for one server: patterns take no port. */
export const serverPattern = (origin: string): string => {
  const u = new URL(origin)
  return `${u.protocol}//${u.hostname}/*`
}
