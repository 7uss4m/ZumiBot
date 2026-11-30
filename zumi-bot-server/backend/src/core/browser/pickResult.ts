import { PICK_HTML_MAX, PICK_SELECTOR_MAX } from '@zumibot/shared/picks'
import type { PickHover } from '@zumibot/shared/picks'
import type { BrowserResult } from './types'
import { scrubBrowserResult, type ScrubbedString } from '../vault/scrub'
import { BROWSER_CUTS, SCRUB_MARGIN } from './browserLimits'
import { COMPUTED_STYLE_PROPS, STYLE_VALUE_MAX } from './browserStyle'
import { keepScrubbed } from './browserTools'
import { PICK_LABEL_MAX, PICK_SELECTORS_MAX, type CleanPick } from './browserPick'

const bad = (): never => {
  throw new Error('pick result malformed')
}
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad()
const str = (v: unknown): string => (typeof v === 'string' ? v : bad())
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : bad())

/**
 * What a pick may hand on: the worker's answer with every page string scrubbed of the vault's secrets, then cut to its final
 * length (scrub first, see cutBrowserResult). The image is left out of the scrub, which it could not pass anyway. Throws on an
 * answer of the wrong shape, so the caller fails closed. A dialog that opened mid-pick is no pick.
 */
export function cleanPickResult(result: BrowserResult, hover: boolean, secrets?: { values: string[]; cards: string[] }): BrowserResult {
  const trace = new Map<string, ScrubbedString>()
  const scrub = (r: BrowserResult): BrowserResult => (secrets ? scrubBrowserResult(r, secrets, trace) : r)
  if (!result.ok) {
    const out = scrub(result)
    return out.ok ? bad() : { ok: false, code: out.code.slice(0, 64), message: out.message.slice(0, 500) }
  }
  const data = obj(result.data)
  if (data.dialogPending === true) return { ok: false, code: 'dialog_pending', message: 'A page dialog is open' }
  const rect = (v: unknown) => {
    const r = obj(v)
    return { x: num(r.x), y: num(r.y), width: num(r.width), height: num(r.height) }
  }
  if (hover) {
    const shaped = { rect: rect(data.rect), label: str(data.label) }
    const scrubbed = obj((scrub({ ok: true, data: shaped }) as { data: unknown }).data)
    const out: PickHover = {
      rect: shaped.rect,
      label: keepScrubbed(scrubbed.label, 'data/label', PICK_LABEL_MAX, PICK_LABEL_MAX + SCRUB_MARGIN, trace) as string
    }
    return { ok: true, data: out }
  }
  const box = obj(data.box)
  const style = obj(data.style)
  const selectors = Array.isArray(data.selectors) ? data.selectors.slice(0, PICK_SELECTORS_MAX).map(str) : bad()
  const shaped = {
    label: str(data.label),
    selectors,
    box: {
      ...rect(box),
      scrollX: num(box.scrollX),
      scrollY: num(box.scrollY),
      viewportWidth: num(box.viewportWidth),
      viewportHeight: num(box.viewportHeight)
    },
    html: str(data.html),
    // Only the server's own property names, whatever keys the answer has.
    style: Object.fromEntries(COMPUTED_STYLE_PROPS.filter((p) => Object.hasOwn(style, p)).map((p) => [p, str(style[p])])),
    url: str(data.url),
    title: str(data.title),
    width: num(data.width),
    height: num(data.height)
  }
  const base64 = str(data.base64)
  const s = obj((scrub({ ok: true, data: shaped }) as { data: unknown }).data) as typeof shaped
  const cut = (v: string, path: string, limit: number): string => keepScrubbed(v, path, limit, limit + SCRUB_MARGIN, trace) as string
  const out: CleanPick = {
    label: cut(s.label, 'data/label', PICK_LABEL_MAX),
    selectors: s.selectors.map((v, i) => cut(v, `data/selectors/${i}`, PICK_SELECTOR_MAX)),
    box: shaped.box,
    html: cut(s.html, 'data/html', PICK_HTML_MAX),
    style: Object.fromEntries(Object.entries(s.style).map(([k, v]) => [k, cut(v, `data/style/${k}`, STYLE_VALUE_MAX)])),
    url: cut(s.url, 'data/url', BROWSER_CUTS.url),
    title: cut(s.title, 'data/title', BROWSER_CUTS.title),
    base64,
    width: shaped.width,
    height: shaped.height
  }
  return { ok: true, data: out }
}
