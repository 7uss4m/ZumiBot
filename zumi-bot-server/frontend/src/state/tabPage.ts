import { BROWSER_CUTS as CUT, SCRUB_MARGIN, describedCost, pageTextCap } from '@zumibot/shared/pageLimits'

// What the script in the user's tab decides, apart from the DOM (docs/architecture/chrome-extension.md).

const SECRET_TOKENS = new Set(['one-time-code', 'current-password', 'new-password'])
/** A field an agent may neither read nor fill: passwords, one-time codes and cards. */
export function protectedField(type: string, autocomplete: string): boolean {
  if (type.trim().toLowerCase() === 'password') return true
  return autocomplete
    .toLowerCase()
    .split(/\s+/)
    .some((t) => SECRET_TOKENS.has(t) || t.startsWith('cc-'))
}

/** Where we may work: the origin of an ordinary web page, never ZumiBot's own. No `url` means Chrome lets us in no more. */
export function tabOrigin(url: string | undefined, server: string): string | null {
  try {
    const u = new URL(url ?? '')
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== server ? u.origin : null
  } catch {
    return null
  }
}

export interface Described {
  role: string
  name: string
  text: string
}
// Roles that say what something is, not that it can be used.
const PASSIVE = new Set(
  (
    'presentation none img heading row rowgroup table grid treegrid list listitem group region main navigation banner complementary ' +
    'contentinfo article document application status alert log note separator tooltip dialog alertdialog tablist tabpanel toolbar menu ' +
    'menubar listbox radiogroup tree form search figure progressbar paragraph text generic'
  ).split(' ')
)
export const passiveRole = (role: string): boolean => PASSIVE.has(role.trim().toLowerCase())
/** Whether an element is still what the agent read: lists reuse elements for other rows, and a button may turn into another. */
export const sameElement = (a: { role: string; name: string; near: string }, b: { role: string; name: string; near: string }): boolean =>
  a.role === b.role && a.name.slice(0, CUT.name) === b.name.slice(0, CUT.name) && a.near === b.near
export const ELEMENTS_MAX = 256
/** What element strings may carry past their limits; with the rest of a page it stays under parseTabResult's 200 000 characters. */
export const TAB_MARGIN = 90_000
export const TITLE_CAP = CUT.title + SCRUB_MARGIN
export const PATH_CAP = 1024 + SCRUB_MARGIN

const LIMITS = [
  ['role', CUT.role],
  ['name', CUT.name],
  ['text', CUT.text]
] as const

/**
 * The page cut to what one observation holds, by the rules of the agent's own browser (browserObservation.ts): strings go out
 * SCRUB_MARGIN longer than an agent gets them, so the server finds a vault secret whole before it cuts. Elements come first,
 * so a long page stays usable. `read` is asked for one element at a time, only while there is room.
 */
export function fitPage<T>(whole: string, all: readonly T[], read: (el: T) => Described | null) {
  let budget: number = CUT.pageText - Math.min(whole.length, 24000)
  const start = budget
  let margins = 0
  const elements: (Described & { el: T })[] = []
  for (const el of all) {
    if (elements.length >= ELEMENTS_MAX || budget <= 0) break
    const d = read(el)
    if (!d) continue
    const out = { role: '', name: '', text: '' }
    let past = 0
    for (const [key, limit] of LIMITS) {
      out[key] = d[key].slice(0, limit + SCRUB_MARGIN)
      past += Math.max(0, out[key].length - limit)
    }
    // Dropped, not cut: without its margin a cut could end in the start of a secret.
    if (margins + past > TAB_MARGIN) {
      for (const [key, limit] of LIMITS) if (out[key].length > limit) out[key] = ''
      past = 0
    }
    const cost = describedCost({ role: out.role.length, name: out.name.length, text: out.text.length })
    if (cost > budget) continue
    budget -= cost
    margins += past
    elements.push({ ...out, el })
  }
  return { text: whole.slice(0, pageTextCap(start - budget)), elements }
}

export const HIDDEN = '(hidden)'
/** The page's text without what it draws as dots: innerText gives those characters as they are. */
export function hideMasked(text: string, masked: readonly string[]): string {
  let out = text
  for (const m of [...new Set(masked)].sort((a, b) => b.length - a.length)) if (m.trim() !== '') out = out.split(m).join(HIDDEN)
  return out
}

/** `quiet`: how long nothing may change. `first`: how long to wait for a first change. `cap`: the most, whatever the page does. */
export interface Settle {
  quiet: number
  first: number
  cap: number
}
/** Whether the page has come to rest `passed` ms after an act. */
export const settled = (q: { ms: number; changed: boolean; busy: boolean }, passed: number, how: Settle): boolean =>
  passed >= how.cap || (!q.busy && q.ms >= how.quiet && (q.changed || passed >= how.first))
