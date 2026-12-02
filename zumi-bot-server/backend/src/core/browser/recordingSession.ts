import { RECORDING_STEPS_MAX, type BrowserAction, type RecTarget } from '@zumibot/shared/browserRecording'
import type { VaultFillField } from '@zumibot/shared/browser'
import { scrubBrowserResult, type ScrubbedString } from '../vault/scrub'
import { BROWSER_CUTS, SCRUB_MARGIN } from './browserLimits'
import { cutPageString } from './browserTools'

/** One vault field a recording may recognise, with its value as of now; `value` never leaves the manager. */
export interface GrantedValue {
  item: string
  field: VaultFillField
  value: string
  secret: boolean
}
export type VaultSecrets = { values: string[]; cards: string[] }
const FRAME_MAX = 253

/** A page string as an agent would get it: vault scrub first, then the cut, so a limit never leaves the start of a secret. */
export function cleanText(s: string, limit: number, secrets: VaultSecrets): string {
  const trace = new Map<string, ScrubbedString>()
  const out = (scrubBrowserResult({ ok: true, data: { s } }, secrets, trace) as { data: { s: string } }).data.s
  return cutPageString(out, trace.get('s'), limit, limit + SCRUB_MARGIN)
}

/** The recorder hands role, name and frame over up to SCRUB_MARGIN longer than their limits. */
export function cleanTarget(t: RecTarget, secrets: VaultSecrets): RecTarget {
  return {
    role: cleanText(t.role, BROWSER_CUTS.role, secrets),
    name: cleanText(t.name, BROWSER_CUTS.name, secrets),
    ...(t.frame !== undefined ? { frame: cleanText(t.frame, FRAME_MAX, secrets) } : {}),
    nth: t.nth,
    ...(t.of !== undefined ? { of: t.of } : {})
  }
}

type Match = { kind: 'fill'; item: string; field: VaultFillField } | { kind: 'unmapped'; field: VaultFillField } | { kind: 'literal' }

// Whether the scrub (the one list of what must never be shown) changes the string: it holds a value, or a card number run.
const scrubbed = (v: string, s: VaultSecrets): boolean =>
  (scrubBrowserResult({ ok: true, data: { v } }, s) as { data: { v: string } }).data.v !== v

// A granted secret inside the text: the scrub list may not hold it (a TOTP code is made on demand), so it is checked on its own.
const grantedSecretIn = (v: string, granted: readonly GrantedValue[]): GrantedValue | undefined =>
  granted.find((g) => g.secret && g.value !== '' && v.includes(g.value))

/** Whether a string holds any vault secret, granted to this agent or not: a typed URL with one is not recorded at all. */
export function holdsSecret(v: string, granted: readonly GrantedValue[], secrets: VaultSecrets): boolean {
  return scrubbed(v, secrets) || grantedSecretIn(v, granted) !== undefined
}

/** Spec 1, rules 1 to 4, in order. The value is read here and nowhere else. */
function match(value: string, password: boolean, granted: readonly GrantedValue[], secrets: VaultSecrets): Match {
  if (value === '') return { kind: 'literal' }
  // 1. A field of an item granted to this agent: the item's id, so a vault change follows into the workflow.
  const same = granted.filter((g) => g.value !== '' && g.value === value)
  const hit = (password ? same.find((g) => g.field === 'password') : undefined) ?? same[0]
  if (hit) return { kind: 'fill', item: hit.item, field: hit.field }
  // 2. A password field with no matching item: the user picks one in review.
  if (password) return { kind: 'unmapped', field: 'password' }
  // 3. Any other value holding a secret of any item, granted or not.
  if (scrubbed(value, secrets))
    return { kind: 'unmapped', field: scrubbed(value, { values: [], cards: secrets.cards }) ? 'number' : 'password' }
  const inside = grantedSecretIn(value, granted)
  if (inside) return { kind: 'unmapped', field: inside.field }
  // 4. Literal text.
  return { kind: 'literal' }
}

/** One field value a person typed, as the step that is kept; the returned object never holds a secret. */
export function classifyValue(
  v: { value: string; password: boolean; target: RecTarget },
  granted: readonly GrantedValue[],
  secrets: VaultSecrets
): BrowserAction {
  const m = match(v.value, v.password, granted, secrets)
  if (m.kind === 'fill') return { op: 'fill', target: v.target, item: m.item, field: m.field }
  if (m.kind === 'unmapped') return { op: 'fill', target: v.target, item: null, field: m.field }
  return { op: 'type', target: v.target, text: v.value }
}

/** A prompt dialog's answer has no target to fill, so only whether it may be kept as text. */
export function classifyText(value: string, granted: readonly GrantedValue[], secrets: VaultSecrets): 'literal' | 'secret' {
  return match(value, false, granted, secrets).kind === 'literal' ? 'literal' : 'secret'
}

const same = (a: RecTarget, b: RecTarget): boolean => a.role === b.role && a.name === b.name && a.frame === b.frame && a.nth === b.nth
const typing = (a: BrowserAction | undefined): a is Extract<BrowserAction, { op: 'type' | 'fill' }> => a?.op === 'type' || a?.op === 'fill'

/** The steps as the person meant them: a click that only focused a field, or an earlier value of that field, is not a step. */
export class RecordingFold {
  private list: BrowserAction[] = []
  push(a: BrowserAction): void {
    if (typing(a)) {
      // The field's final value is what counts: clicks that focused it, and an earlier value of it, fold away.
      let last = this.list.at(-1)
      while (last?.op === 'click' && same(last.target, a.target)) {
        this.list.pop()
        last = this.list.at(-1)
      }
      if (typing(last) && same(last.target, a.target)) this.list.pop()
    } else if (a.op === 'unsupported' && this.list.at(-1)?.op === 'unsupported') return
    if (this.list.length >= RECORDING_STEPS_MAX) return
    this.list.push(a)
  }
  get steps(): BrowserAction[] {
    return [...this.list]
  }
  get full(): boolean {
    return this.list.length >= RECORDING_STEPS_MAX
  }
}
