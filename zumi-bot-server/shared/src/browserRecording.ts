// Imports only types from ./browser: browser.ts imports nothing, so plain node can load this file too.
import { isFillField, type VaultFillField } from './browser'

/**
 * The element a recorded step acts on, by what a person sees: role and name, never a selector. nth: its place among equal matches;
 * of: how many there were when it was recorded (absent in older recordings), so a page that grew another one is not guessed.
 */
export type RecTarget = { role: string; name: string; frame?: string; nth: number; of?: number }
/** Why a recording will not start while the vault's secrets are unknown (shown by the panel as the server sends it). */
export const RECORD_NEEDS_VAULT = 'Recording needs a readable vault: open Settings › Vault.'
/** Far more equal elements than any real page has; a bound for what a stored recording may claim. */
export const MATCH_COUNT_MAX = 100_000

// fill: item is a vault item's id, never a value; null = the recording asked "pick one" and none is chosen yet.
export type BrowserAction =
  | { op: 'open'; url: string; ask?: string }
  | { op: 'back' | 'forward' | 'reload' }
  | { op: 'click'; target: RecTarget }
  | { op: 'type'; target: RecTarget; text: string; ask?: string }
  | { op: 'select'; target: RecTarget; values: string[] }
  | { op: 'press'; target: RecTarget; key: 'Enter' | 'Tab' | 'Escape' }
  | { op: 'tab'; index: number }
  | { op: 'dialog'; accept: boolean; text?: string }
  | { op: 'fill'; target: RecTarget; item: string | null; field: VaultFillField }
  | { op: 'grab'; target: RecTarget; name: string }
  | { op: 'unsupported'; what: 'upload' }

export interface BrowserRecording {
  id: string
  agent: string
  createdAt: number
  title: string
  startUrl: string
  steps: BrowserAction[]
}

export const RECORDINGS_MAX = 20
export const RECORDING_STEPS_MAX = 200
export const GRAB_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/
export const BROWSER_WAIT_DEFAULT = 10
export const BROWSER_WAIT_MIN = 1
export const BROWSER_WAIT_MAX = 60
/** How long a finished Browser step keeps its agent's browser for the run's next Agent step (browser handover). */
export const BROWSER_RESERVE_MS = 120_000

export const PICK_VAULT_ITEM = 'Pick a vault item'
export const NO_UPLOADS = "File uploads can't be replayed"

// Caps only keep a bad client from bloating the files; a real page stays far under them.
export const URL_CAP = 4_096
export const RECORDING_TEXT_MAX = 20_000
const LABEL_CAP = 500
export const ASK_LABEL_MAX = 100
const ID_CAP = 64

const KEYS: readonly string[] = ['Enter', 'Tab', 'Escape']

function bad(): never {
  throw new Error('Invalid browser action')
}
type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : bad())
const str = (v: unknown, max: number): string => (typeof v === 'string' && v.length <= max ? v : bad())
const optStr = (v: unknown, max: number): string | undefined => (v === undefined ? undefined : str(v, max))
const index = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : bad())
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MATCH_COUNT_MAX ? v : bad())
// Exact keys: an extra one is refused, so nothing the client adds is stored.
const only = (o: Obj, keys: readonly string[]): void => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) bad()
}

function parseTarget(v: unknown): RecTarget {
  const o = obj(v)
  only(o, ['role', 'name', 'frame', 'nth', 'of'])
  const frame = optStr(o.frame, LABEL_CAP)
  const nth = index(o.nth)
  const of = o.of === undefined ? undefined : count(o.of)
  if (of !== undefined && nth >= of) bad()
  return {
    role: str(o.role, LABEL_CAP),
    name: str(o.name, LABEL_CAP),
    ...(frame !== undefined ? { frame } : {}),
    nth,
    ...(of !== undefined ? { of } : {})
  }
}

/** One recorded action, rebuilt key by key; anything else throws. */
export function parseBrowserAction(v: unknown): BrowserAction {
  const o = obj(v)
  switch (o.op) {
    case 'open': {
      only(o, ['op', 'url', 'ask'])
      const ask = optStr(o.ask, ASK_LABEL_MAX)
      return { op: 'open', url: str(o.url, URL_CAP), ...(ask !== undefined ? { ask } : {}) }
    }
    case 'back':
    case 'forward':
    case 'reload':
      only(o, ['op'])
      return { op: o.op }
    case 'click':
      only(o, ['op', 'target'])
      return { op: 'click', target: parseTarget(o.target) }
    case 'type': {
      only(o, ['op', 'target', 'text', 'ask'])
      const ask = optStr(o.ask, ASK_LABEL_MAX)
      return { op: 'type', target: parseTarget(o.target), text: str(o.text, RECORDING_TEXT_MAX), ...(ask !== undefined ? { ask } : {}) }
    }
    case 'select': {
      only(o, ['op', 'target', 'values'])
      if (!Array.isArray(o.values)) bad()
      return { op: 'select', target: parseTarget(o.target), values: o.values.map((x) => str(x, LABEL_CAP)) }
    }
    case 'press':
      only(o, ['op', 'target', 'key'])
      return {
        op: 'press',
        target: parseTarget(o.target),
        key: KEYS.includes(o.key as string) ? (o.key as 'Enter' | 'Tab' | 'Escape') : bad()
      }
    case 'tab':
      only(o, ['op', 'index'])
      return { op: 'tab', index: index(o.index) }
    case 'dialog': {
      only(o, ['op', 'accept', 'text'])
      const text = optStr(o.text, RECORDING_TEXT_MAX)
      return { op: 'dialog', accept: typeof o.accept === 'boolean' ? o.accept : bad(), ...(text !== undefined ? { text } : {}) }
    }
    case 'fill': {
      only(o, ['op', 'target', 'item', 'field'])
      const item = o.item === null ? null : str(o.item, ID_CAP)
      if (item === '') bad()
      return { op: 'fill', target: parseTarget(o.target), item, field: isFillField(o.field) ? o.field : bad() }
    }
    case 'grab': {
      only(o, ['op', 'target', 'name'])
      const name = str(o.name, 32)
      return { op: 'grab', target: parseTarget(o.target), name: GRAB_NAME_RE.test(name) ? name : bad() }
    }
    case 'unsupported':
      only(o, ['op', 'what'])
      return { op: 'unsupported', what: o.what === 'upload' ? 'upload' : bad() }
    default:
      return bad()
  }
}

// Plain spelling of a field name; this file may not import vault.ts's labels. Words the name splits into read wrong for these.
const FIELD_LABELS: Partial<Record<VaultFillField, string>> = {
  line1: 'Line 1',
  line2: 'Line 2',
  cvc: 'Security code',
  code: '2FA code'
}

// "expiryYear2" -> "Expiry year" (a trailing digit only marks the year's width), "postalCode" -> "Postal code".
function fieldLabel(field: VaultFillField): string {
  const known = FIELD_LABELS[field]
  if (known) return known
  const words = field
    .replace(/\d+$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const on = (t: RecTarget): string => `${t.role} "${t.name}"`
const frameOf = (t: RecTarget): string => (t.frame ? ` in frame ${t.frame}` : '')

/** One line for an action: the review list, a failure's text and `recording_get` all read it, so none disagree. */
export function actionText(a: BrowserAction, itemName: (id: string) => string | null): string {
  switch (a.op) {
    case 'open':
      return `Open ${a.url}${a.ask ? ` (asked each run: ${a.ask})` : ''}`
    case 'back':
      return 'Go back'
    case 'forward':
      return 'Go forward'
    case 'reload':
      return 'Reload'
    case 'click':
      return `Click ${on(a.target)}${frameOf(a.target)}`
    case 'type':
      return `Type "${a.text}" in ${on(a.target)}${frameOf(a.target)}${a.ask ? ` (asked each run: ${a.ask})` : ''}`
    case 'select':
      return `Choose "${a.values.join(', ')}" in ${on(a.target)}${frameOf(a.target)}`
    case 'press':
      return `Press ${a.key} in ${on(a.target)}${frameOf(a.target)}`
    case 'tab':
      return `Switch to tab ${a.index + 1}`
    case 'dialog':
      return `${a.accept ? 'Accept' : 'Dismiss'} the dialog${a.text !== undefined ? ` with "${a.text}"` : ''}`
    case 'fill': {
      const label = fieldLabel(a.field)
      if (a.item === null) return `${label} ← pick a vault item${frameOf(a.target)}`
      return `${label} ← vault item ${itemName(a.item) !== null ? `"${itemName(a.item)}"` : '(missing)'} (${a.field})${frameOf(a.target)}`
    }
    case 'grab':
      return `Grab ${on(a.target)}${frameOf(a.target)} as ${a.name}`
    case 'unsupported':
      return 'Upload a file (not supported)'
  }
}

/** What keeps a recording from replaying: a fill with no vault item picked, and a step the recorder could not capture. */
export function recordingBlockers(steps: BrowserAction[]): { index: number; reason: string }[] {
  const out: { index: number; reason: string }[] = []
  steps.forEach((a, index) => {
    if (a.op === 'fill' && a.item === null) out.push({ index, reason: PICK_VAULT_ITEM })
    if (a.op === 'unsupported') out.push({ index, reason: NO_UPLOADS })
  })
  return out
}
