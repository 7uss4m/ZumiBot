import { MATCH_COUNT_MAX, type RecTarget } from '@zumibot/shared/browserRecording'
import { BROWSER_CUTS, SCRUB_MARGIN } from './browserLimits'
import type { RawRecEvent } from './types'

export const VALUE_MAX = 20_000
export const GRAB_MAX = 2_000 + SCRUB_MARGIN
export const KEYS = ['Enter', 'Tab', 'Escape'] as const

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)

function readTarget(v: unknown): RecTarget | null {
  if (!isObject(v)) return null
  const cap = BROWSER_CUTS.name + SCRUB_MARGIN
  const role = text(v.role, BROWSER_CUTS.role + SCRUB_MARGIN),
    name = text(v.name, cap)
  const frame = v.frame === undefined ? undefined : text(v.frame, 253)
  if (role === null || name === null || frame === null) return null
  if (typeof v.nth !== 'number' || !Number.isInteger(v.nth) || v.nth < 0) return null
  const of = v.of
  if (of !== undefined && (typeof of !== 'number' || !Number.isInteger(of) || of < 1 || of > MATCH_COUNT_MAX || v.nth >= of)) return null
  return { role, name, ...(frame !== undefined ? { frame } : {}), nth: v.nth, ...(of !== undefined ? { of } : {}) }
}

/** What the page script sent, rebuilt key by key (it is our script, but its output still crosses a boundary); null for anything else. */
type Body<E> = E extends unknown ? Omit<E, 'tabId'> : never
export type PagePayload = { kind: 'hello' } | Body<Exclude<RawRecEvent, { kind: 'fileChooser' }>>
export function parseRecorderPayload(raw: string): PagePayload | null {
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isObject(v)) return null
  if (v.kind === 'hello') return { kind: 'hello' }
  const target = readTarget(v.target)
  if (!target) return null
  switch (v.kind) {
    case 'click':
      return { kind: 'click', target }
    case 'value': {
      const value = text(v.value, VALUE_MAX)
      return value !== null && typeof v.password === 'boolean' ? { kind: 'value', target, value, password: v.password } : null
    }
    case 'select':
      return Array.isArray(v.values) && v.values.length <= 1000 && v.values.every((x) => typeof x === 'string' && x.length <= 4096)
        ? { kind: 'select', target, values: v.values as string[] }
        : null
    case 'press':
      return KEYS.includes(v.key as (typeof KEYS)[number]) ? { kind: 'press', target, key: v.key as (typeof KEYS)[number] } : null
    case 'grab': {
      const t = text(v.text, GRAB_MAX)
      return t !== null ? { kind: 'grab', target, text: t } : null
    }
    default:
      return null
  }
}


/** An event the worker sent the server over IPC: the same checks again, since the parent trusts nothing a child process says. */
export function parseRawRecEvent(v: unknown): RawRecEvent | null {
  if (!isObject(v) || typeof v.tabId !== 'string' || v.tabId.length > 128) return null
  if (v.kind === 'fileChooser') return { tabId: v.tabId, kind: 'fileChooser' }
  const e = parseRecorderPayload(JSON.stringify({ ...v, tabId: undefined }))
  return e && e.kind !== 'hello' ? ({ tabId: v.tabId, ...e } as RawRecEvent) : null
}
