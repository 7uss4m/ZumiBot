// No imports: the pick vocabulary is shared by the worker, the server and the UI.
/** A picked element is either what to change or what it should look like. */
export type PickRole = 'target' | 'reference'

export const PICKS_PER_MESSAGE_MAX = 5
/** The HTML snippet, cut at depth PICK_HTML_DEPTH with attribute values cut to PICK_ATTR_MAX. */
export const PICK_HTML_MAX = 2048
export const PICK_HTML_DEPTH = 2
export const PICK_ATTR_MAX = 100
export const PICK_SELECTOR_MAX = 300
/** One frozen prompt block per pick, so the agent's context cost stays bounded. */
export const PICK_BLOCK_MAX = 4096
/** An unsent pick is dropped after a day. */
export const PICK_UNSENT_MS = 86_400_000
export const PICK_HOVER_MS = 66
// After-shot waits, see the spec's section 5.
export const PICK_RELOAD_WAIT_MS = 60_000
export const PICK_IDLE_NET_MS = 500
export const PICK_SETTLE_MS = 1000
export const PICK_LEASE_WAIT_MS = 30_000
/** Server-made ids only: 12 lowercase alphanumerics, so one can never name another file or chat. */
export const PICK_ID_RE = /^[a-z0-9]{12}$/

export interface PickRect {
  x: number
  y: number
  width: number
  height: number
}
export interface PickBox extends PickRect {
  scrollX: number
  scrollY: number
  viewportWidth: number
  viewportHeight: number
}
/** The part of a viewport-space rect that is on screen, as whole pixels; null when none of it is. */
export function visiblePart(rect: PickRect, viewport: { width: number; height: number }): PickRect | null {
  const left = Math.max(0, Math.floor(rect.x)),
    top = Math.max(0, Math.floor(rect.y))
  const right = Math.min(viewport.width, Math.ceil(rect.x + rect.width)),
    bottom = Math.min(viewport.height, Math.ceil(rect.y + rect.height))
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null
}

export interface PickHover {
  rect: PickRect
  label: string
}
/** What the composer shows for a draft pick. */
export interface PickChip {
  id: string
  role: PickRole
  label: string
  page: string
}
/** What a sent message keeps of a pick. `block` is frozen at send time: forks and syncs never carry picks.json. */
export interface PickMark {
  id: string
  role: PickRole
  label: string
  page: string
  attachmentId?: string
  block?: string
  noImage?: true
  /** Picked in the user's own Chrome with its picture left out, so `noImage` is their choice and not the agent's limit. */
  withheld?: true
}
export type PickNote = 'byBox' | 'noReload' | 'noWrites' | 'laterTurn' | 'reopened'
export type PickShotState = 'waiting' | 'shooting' | 'done' | 'failed'
/** A before/after comparison in the Changes panel. */
export interface PickCard {
  pickId: string
  messageId: string
  messageText: string
  label: string
  page: string
  references: { pickId: string; label: string }[]
  before: string
  after: string | null
  state: PickShotState
  notes: PickNote[]
  error?: string
  /** The agent whose browser took the pick, so Pick again opens that one. */
  agent: string
  /** When the after-shot was last made: its URL never changes, so the image asks again by this. */
  afterAt?: number
  ts: number
}

/** Origin and path only: a query or hash can carry tokens, so nothing that leaves the server keeps them. */
export function pageOf(url: string): string {
  try {
    const u = new URL(url)
    return u.origin === 'null' ? '' : u.origin + u.pathname
  } catch {
    return ''
  }
}

export function pickLabel(tag: string, className: string, width: number, height: number): string {
  const first = className.trim().split(/\s+/)[0] ?? ''
  const cls = first ? `.${first}` : ''
  return `${tag.toLowerCase()}${cls} ${Math.round(width)}×${Math.round(height)}`
}

/** A bare stem that fits SHOT_NAME_RE, so BrowserShots stores it like any other shot. */
export const pickShotName = (id: string, kind: 'before' | 'after'): string => `pick-${id}${kind === 'after' ? '-after' : ''}`
export const shotUrl = (chatId: string, name: string): string => `/api/browser-shots/${chatId}/${name}.png`

/** The `picks` argument of `chats:send`. Args arrive as untyped JSON, so every field is checked. */
export function parsePickRefs(value: unknown): { id: string; role: PickRole }[] {
  if (value === undefined || value === null) return []
  const bad = (): never => {
    throw new Error('invalid picks')
  }
  if (!Array.isArray(value) || value.length > PICKS_PER_MESSAGE_MAX) return bad()
  const seen = new Set<string>()
  return value.map((raw) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad()
    const r = raw as Record<string, unknown>
    if (Object.keys(r).some((k) => k !== 'id' && k !== 'role')) bad()
    if (typeof r.id !== 'string' || !PICK_ID_RE.test(r.id) || seen.has(r.id)) bad()
    if (r.role !== 'target' && r.role !== 'reference') bad()
    seen.add(r.id as string)
    return { id: r.id as string, role: r.role as PickRole }
  })
}

export interface PickBlockInput {
  role: PickRole
  index: number
  label: string
  page: string
  selectors: string[]
  box: PickBox
  html: string
  style: Record<string, string>
  image: string | null
  /** Picked in the user's own Chrome (docs/architecture/chrome-extension.md). */
  own?: boolean
  withheld?: boolean
}

/** The block's own tag cannot be written by a page: its `<` becomes `‹`, in any case and with spaces inside the tag. */
const GAP = '[\\s\\u200b-\\u200f\\u2060\\ufeff\\u00ad]*' // whitespace and invisible characters a tag could hide behind
export const neutralisePickTags = (text: string): string => text.replace(new RegExp(`<(?=${GAP}/?${GAP}picked_elements)`, 'gi'), '‹')

// One line, no tag: a newline (or any control or line separator) in page text must not start a line the agent reads as ours.
// Collapsed first, so a control character cannot sit inside a tag and hide it from the neutraliser.
const pageText = (text: string): string => neutralisePickTags(text.replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')).trim()

const cut = (line: string, max: number): string => (line.length <= max ? line : line.slice(0, Math.max(max - 1, 0)) + '…')

/** The frozen prompt text of one pick. The HTML line is cut first, then the style line, to stay in PICK_BLOCK_MAX. */
export function pickBlock(p: PickBlockInput): string {
  const who = p.role === 'target' ? 'Target' : 'Reference'
  const none = p.withheld ? 'image left out by the user' : 'image not sent: this agent cannot take images'
  const image = p.image === null ? none : `image: ${p.image}`
  const where = p.own ? "in the user's own browser, " : ''
  const head = `${who} ${p.index}: ${pageText(p.label)} on ${pageText(p.page)} (${where}${image})`
  const [first, ...rest] = p.selectors.map(pageText)
  const selector =
    first === undefined ? 'Selector: none' : rest.length ? `Selector: ${first}   Fallback: ${rest[rest.length - 1]}` : `Selector: ${first}`
  const { x, y, width, height, viewportWidth, viewportHeight } = p.box
  const box = `Box: ${Math.round(width)}×${Math.round(height)} at (${Math.round(x)}, ${Math.round(y)}), viewport ${Math.round(viewportWidth)}×${Math.round(viewportHeight)}`
  let html = `HTML: ${pageText(p.html)}`
  let style = `Style: ${Object.entries(p.style)
    .map(([k, v]) => `${pageText(k)} ${pageText(v)}`)
    .join('; ')}`
  const total = () => [head, selector, box, html, style].join('\n').length
  if (total() > PICK_BLOCK_MAX) html = cut(html, Math.max(html.length - (total() - PICK_BLOCK_MAX), 'HTML: …'.length))
  if (total() > PICK_BLOCK_MAX) style = cut(style, Math.max(style.length - (total() - PICK_BLOCK_MAX), 'Style: …'.length))
  return [head, selector, box, html, style].join('\n').slice(0, PICK_BLOCK_MAX)
}
