import type { RecTarget } from './browserRecording'

/** Names equal as a person reads them: whitespace collapsed, ends trimmed, case ignored. */
export const sameName = (a: string, b: string): boolean => {
  const norm = (s: string): string => s.replace(/\s+/g, ' ').trim().toLocaleLowerCase()
  return norm(a) === norm(b)
}

/**
 * The element a recorded target means, among the page's elements. Role exact, name by sameName, same frame host; one match is
 * it, several are told apart by `nth` and never by taking the first. When the target says how many there were (`of`), another
 * count now means the page changed and `nth` may point at the wrong one: ambiguous. No fuzzy match: a changed page fails, it is not guessed.
 */
export function matchTarget<T extends { role: string; name: string; frame?: string }>(
  els: T[],
  t: RecTarget
): { el: T } | { error: 'none' | 'ambiguous' } {
  const found = els.filter((e) => e.role === t.role && sameName(e.name, t.name) && e.frame === t.frame)
  if (found.length === 0) return { error: 'none' }
  if (t.of !== undefined && found.length !== t.of) return { error: 'ambiguous' }
  if (found.length === 1) return { el: found[0]! }
  const el = found[t.nth]
  return el ? { el } : { error: 'ambiguous' }
}
