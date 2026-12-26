import type { PickBox, PickRole } from './picks'

// Picks from the user's own Chrome (docs/architecture/chrome-extension.md): what the extension and the server say to each other.
// The extension is installed by hand and does not update with the server, so every body carries the version.

export const WEB_PICK_V = 2
export const WEB_PICK_ROUTE = '/api/webpick/'
/** The extension's package, built beside the web app and served to a signed-in user. */
export const WEB_PICK_ZIP = '/zumibot-chrome-extension.zip'
/** Beside the package: which build it holds, as the manifest's `version_name` says it, `0.9.0 (<hash of its files>)`. */
export const WEB_PICK_BUILD_FILE = 'zumibot-chrome-extension.json'

export const WEB_PICK_CAPS = {
  codeMs: 10 * 60_000,
  codes: 3,
  browsers: 10,
  nameMax: 40,
  imageBytes: 3 * 1024 * 1024
} as const

/** A Chrome that may open the side panel. Its token never leaves the store. */
export interface WebPickBrowser {
  id: string
  name: string
  addedAt: number
  lastUsedAt: number | null
}
export interface WebPickView {
  browsers: WebPickBrowser[]
}

/** One element as the page-side reader gave it. `image` is a PNG as base64, or null when the user left it out. */
export interface WebPickElement {
  role: PickRole
  tag: string
  className: string
  selectors: string[]
  box: PickBox
  html: string
  style: Record<string, string>
  /** Origin and path only (pageOf). */
  page: string
  image: string | null
}
/** What a connected extension gets for its token: a code that opens the panel page once. */
export interface WebPickOpen {
  v: number
  code: string
  /** The build of the extension this server offers. Missing from an older server. */
  build?: string
}

const SECRET_RE = /^[A-Za-z0-9_-]{43}$/
const LOOPBACK = ['127.0.0.1', 'localhost']

/** A pasted `<origin>#<secret>`; https only, but plain http for this computer. Null for anything else. */
export function parseWebPickCode(raw: string): { origin: string; secret: string } | null {
  const [address = '', secret = '', ...rest] = raw.trim().split('#')
  if (rest.length > 0 || !SECRET_RE.test(secret)) return null
  try {
    const u = new URL(address)
    if (u.username || u.password || u.search || u.pathname !== '/') return null
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.includes(u.hostname))) return null
    return { origin: u.origin, secret }
  } catch {
    return null
  }
}

/** A browser's name as Settings shows it: one line, no control characters. */
export const cleanBrowserName = (raw: string): string =>
  [...raw.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim()].slice(0, WEB_PICK_CAPS.nameMax).join('') || 'Chrome'

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const only = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(o).length === keys.length && keys.every((k) => Object.hasOwn(o, k))

export function checkWebPickPair(body: unknown): { secret: string; name: string } | null {
  if (!isRec(body) || !only(body, ['v', 'secret', 'name'])) return null
  if (typeof body.secret !== 'string' || !SECRET_RE.test(body.secret) || typeof body.name !== 'string' || body.name.length > 200)
    return null
  return { secret: body.secret, name: cleanBrowserName(body.name) }
}

const ELEMENT_KEYS = ['role', 'tag', 'className', 'selectors', 'box', 'html', 'style', 'page', 'image']
/** One picked element, or null. Only the shape: its strings are rebuilt and cut like any page's (cleanPick, cleanPickResult). */
export function checkWebPickElement(v: unknown): WebPickElement | null {
  if (!isRec(v) || !only(v, ELEMENT_KEYS)) return null
  if (v.role !== 'target' && v.role !== 'reference') return null
  if (![v.tag, v.className, v.html, v.page].every((s) => typeof s === 'string')) return null
  if (!Array.isArray(v.selectors) || !isRec(v.box) || !isRec(v.style)) return null
  if (v.image !== null && typeof v.image !== 'string') return null
  return v as unknown as WebPickElement
}
