// Side-panel tab control: docs/architecture/chrome-extension.md.
export const TAB_SERVER = 'zumibot_tab'
/** How long the page gets for one command. */
export const TAB_COMMAND_MS = 10_000
/** Several steps in one call begin no new one after this. */
export const TAB_STEPS_MS = 40_000
/** How long the server waits for a result: the steps, then the last one, the load it caused and the look at the page. */
export const TAB_RESULT_MS = TAB_STEPS_MS + 4 * TAB_COMMAND_MS
export const TAB_STEPS_MAX = 8
/** A `ref` stands for one element as the agent read it: same element, same name, same row. Anything else is `stale`. */
export type TabAct =
  { op: 'click'; ref: string } | { op: 'type'; ref: string; text: string } | { op: 'select'; ref: string; values: string[] }
export type TabStep = TabAct | { op: 'scroll'; deltaY: number } | { op: 'wait'; text?: string; ms: number }
export type TabCommand = { op: 'observe' } | { op: 'back' } | TabStep | { op: 'steps'; steps: TabStep[] }
export type TabFailure =
  | 'denied'
  | 'expired'
  | 'interrupted'
  | 'stopped'
  | 'closed'
  | 'moved'
  | 'ended'
  | 'stale'
  | 'gone'
  | 'covered'
  | 'protected'
  | 'disabled'
  | 'waiting'
  | 'invalid'
  | 'changed'
  | 'slow'
  | 'unavailable'
export interface TabElement {
  ref: string
  role: string
  name: string
  text: string
}
export interface TabObservation {
  path: string
  title: string
  text: string
  elements: TabElement[]
}
/** One thing that was done; `label` is the element's own name. */
export interface TabDone {
  op: TabStep['op'] | 'back'
  label?: string
}
/** `done` is what happened, also before a failure; `page` is the page after it, so no second call is needed to see it. */
interface TabSeen {
  done?: TabDone[]
  navigated?: true
  page?: TabObservation
}
export type TabResult = ({ ok: true } & TabSeen) | ({ ok: false; code: TabFailure } & TabSeen)
export interface TabOffer {
  key: string
  origin: string
}
export type TabRequestStatus = 'pending' | 'allowed' | 'denied' | 'expired' | 'interrupted'
export interface TabRequest {
  id: string
  chatId: string
  turnId: string
  agent: string
  site: string
  createdAt: number
  status: TabRequestStatus
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every((k) => allowed.includes(k))
const string = (v: unknown, max = 200000): v is string => typeof v === 'string' && v.length <= max
const id = (v: unknown): v is string => string(v, 1024) && v.length > 0
const integer = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
export const isTabKey = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
export function parseTabOffer(v: unknown): TabOffer | null {
  if (!record(v) || !keys(v, ['key', 'origin']) || !isTabKey(v.key) || !string(v.origin, 2048)) return null
  try {
    const u = new URL(v.origin)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v.origin ? { key: v.key, origin: v.origin } : null
  } catch {
    return null
  }
}
const STEPS = new Set<unknown>(['click', 'type', 'select', 'scroll', 'wait'] satisfies TabStep['op'][])
const STEPS_CHARS = 32_000
export function parseTabCommand(v: unknown): TabCommand | null {
  if (!record(v)) return null
  let valid = false
  switch (v.op) {
    case 'observe':
    case 'back':
      valid = keys(v, ['op'])
      break
    case 'click':
      valid = keys(v, ['op', 'ref']) && id(v.ref)
      break
    case 'type':
      valid = keys(v, ['op', 'ref', 'text']) && id(v.ref) && string(v.text, 16384)
      break
    case 'select':
      valid =
        keys(v, ['op', 'ref', 'values']) &&
        id(v.ref) &&
        Array.isArray(v.values) &&
        v.values.length >= 1 &&
        v.values.length <= 32 &&
        v.values.every((x) => string(x, 1024))
      break
    case 'scroll':
      valid = keys(v, ['op', 'deltaY']) && integer(v.deltaY, -10000, 10000)
      break
    case 'wait':
      valid = keys(v, ['op', 'text', 'ms']) && integer(v.ms, 0, 10000) && (!Object.hasOwn(v, 'text') || string(v.text))
      break
    case 'steps':
      valid =
        keys(v, ['op', 'steps']) &&
        Array.isArray(v.steps) &&
        v.steps.length >= 1 &&
        v.steps.length <= TAB_STEPS_MAX &&
        v.steps.every((s) => record(s) && STEPS.has(s.op) && parseTabCommand(s) !== null) &&
        JSON.stringify(v.steps).length <= STEPS_CHARS
      break
  }
  return valid ? (structuredClone(v) as TabCommand) : null
}
const failures: Record<TabFailure, string> = {
  denied: 'The user did not allow use of this tab.',
  expired: 'No answer from the user in time.',
  interrupted: 'Tab access was interrupted.',
  stopped: 'The user stopped tab access.',
  closed: 'The tab was closed.',
  moved: 'The tab moved to another site. Ask the user to click the ZumiBot button there and send a new message.',
  ended: 'The panel connection ended.',
  stale: 'That reference is out of date. Use one from the latest page content, or observe again.',
  gone: 'The element is no longer visible.',
  covered: 'Another element covers this element.',
  protected: 'This field is protected.',
  disabled: 'This element is disabled.',
  waiting: 'The page is waiting. Ask the user to close any open dialog.',
  invalid: 'The tab command is invalid.',
  changed: 'A new page opened, so the remaining steps were not done.',
  slow: 'The page was too slow, so the remaining steps were not done.',
  unavailable: 'Tab access is unavailable in this run.'
}
export function tabFailureText(code: TabFailure): string {
  return failures[code]
}
export function parseTabResult(v: unknown): TabResult | null {
  if (!record(v)) return null
  if (v.ok === false) {
    if (typeof v.code !== 'string' || !Object.hasOwn(failures, v.code)) return null
  } else if (v.ok !== true || Object.hasOwn(v, 'code')) return null
  if (!keys(v, ['ok', 'code', 'page', 'navigated', 'done'])) return null
  if (Object.hasOwn(v, 'navigated') && v.navigated !== true) return null
  if (Object.hasOwn(v, 'done')) {
    const one = (d: unknown): boolean =>
      record(d) && keys(d, ['op', 'label']) && (STEPS.has(d.op) || d.op === 'back') && (!Object.hasOwn(d, 'label') || string(d.label))
    if (!Array.isArray(v.done) || v.done.length > TAB_STEPS_MAX || !v.done.every(one)) return null
  }
  if (Object.hasOwn(v, 'page')) {
    const p = v.page
    if (
      !record(p) ||
      !keys(p, ['path', 'title', 'text', 'elements']) ||
      !string(p.path) ||
      !string(p.title) ||
      !string(p.text) ||
      !Array.isArray(p.elements) ||
      p.elements.length > 400
    )
      return null
    if (
      !p.elements.every(
        (e) => record(e) && keys(e, ['ref', 'role', 'name', 'text']) && id(e.ref) && string(e.role) && string(e.name) && string(e.text)
      )
    )
      return null
  }
  // Count all strings, including names, paths and labels, against one budget.
  let chars = 0
  JSON.stringify(v, (_k, x: unknown) => {
    if (typeof x === 'string') chars += x.length
    return x
  })
  return chars <= 200000 ? (structuredClone(v) as unknown as TabResult) : null
}
