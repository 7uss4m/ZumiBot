import { diffLines, splitLines } from './lineDiff'
export type UnknownReason = 'noRecord' | 'ambiguous' | 'limit'
export type LineAttribution = { origin: string; match: 'direct' | 'matched' } | { unknown: UnknownReason }
export interface LineageStep {
  ts: number
  root: string
  origin: string
  before: string | null
  after: string | null
  restore?: boolean
}
export interface LineageOrigin {
  id: string
  chatId: string
  title: string
  archived: boolean
  writable?: boolean
  room?: boolean
  itemId: string
  agent: string
  subagent?: string
  model?: string
  ts: number
  prompt: string
  cost: number | null
}
export interface LineageFile {
  path: string
  text: string
  runs: { start: number; count: number; attribution: LineAttribution }[]
  origins: LineageOrigin[]
  missingCopies: number
}
const unknown = (): LineAttribution => ({ unknown: 'noRecord' })
const normalize = (s: string): string => (s.includes('\r') ? s.replace(/\r(?=\n|$)/g, '') : s)
interface State {
  text: string
  texts: string[]
  root: string
  lines: LineAttribution[]
}
// Only unchanged spans are proof; the diff's replacement fallback never carries an annotation.
function aligned(left: string[], right: string[]): [number, number, number][] | null {
  if (!left.length || !right.length) return []
  let prefix = 0,
    oldEnd = left.length,
    newEnd = right.length
  while (prefix < oldEnd && prefix < newEnd && left[prefix] === right[prefix]) prefix++
  while (oldEnd > prefix && newEnd > prefix && left[oldEnd - 1] === right[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  const out: [number, number, number][] = prefix ? [[0, 0, prefix]] : []
  if (oldEnd > prefix && newEnd > prefix) {
    let limited = false
    const hunks = diffLines(
      left.slice(prefix, oldEnd).join('\n') + '\n',
      right.slice(prefix, newEnd).join('\n') + '\n',
      Math.max(oldEnd, newEnd),
      () => {
        limited = true
      }
    )
    if (limited) return null
    let old = prefix,
      next = prefix
    for (const h of hunks)
      for (const line of h.lines) {
        if (line[0] === ' ') {
          const last = out[out.length - 1]
          if (last && last[0] + last[2] === old && last[1] + last[2] === next) last[2]++
          else out.push([old, next, 1])
          old++
          next++
        } else if (line[0] === '-') old++
        else next++
      }
  }
  if (left.length > oldEnd) out.push([oldEnd, newEnd, left.length - oldEnd])
  return out
}
export function traceLines(
  text: string,
  root: string,
  steps: readonly LineageStep[],
  options: { maxStates?: number; budgetMs?: number } = {}
): { lines: LineAttribution[]; missingCopies: number } {
  const states: State[] = []
  const attributableTexts = new Set<string>()
  const deadline = Date.now() + (options.budgetMs ?? 250)
  const max = options.maxStates ?? 200
  const missingCopies = steps.filter((s) => s.before === null || s.after === null).length
  function annotate(raw: string, at: string, targetLines = splitLines(raw)): LineAttribution[] {
    const target = raw
    const result: LineAttribution[] = Array(targetLines.length).fill(unknown())
    const same = states.filter((s) => s.root === at).reverse()
    const exact = same.find((s) => s.text === target)
    if (exact) return exact.lines.slice()
    const newest = same[0]
    const explained = new Uint8Array(targetLines.length)
    let explainedCount = 0
    const newestSpans = newest ? aligned(newest.texts, targetLines) : []
    if (newestSpans === null) return result.map(() => ({ unknown: 'limit' }))
    if (newest)
      for (const [a, b, n] of newestSpans)
        for (let i = 0; i < n; i++) {
          result[b + i] = newest.lines[a + i]!
          targetLines[b + i] = newest.texts[a + i]!
          explained[b + i] = 1
          explainedCount++
        }
    if (explainedCount === targetLines.length) return result
    const eligible = new Set<number>()
    for (let start = 0; start < targetLines.length;) {
      if (explained[start]) {
        start++
        continue
      }
      let end = start,
        characters = 0,
        possible = false
      while (end < targetLines.length && !explained[end]) {
        characters += targetLines[end]!.replace(/[^a-zA-Z0-9]/g, '').length
        possible ||= attributableTexts.has(targetLines[end]!)
        end++
      }
      if (characters >= 20 && possible) for (let i = start; i < end; i++) eligible.add(i)
      start = end
    }
    if (!eligible.size) return result
    const claims = new Map<number, Map<string, LineAttribution>>()
    let compared = 0
    for (const state of [...states].reverse()) {
      if (state === newest) continue
      if (++compared > max || Date.now() > deadline) return result.map((l, i) => (explained[i] ? l : { unknown: 'limit' }))
      const spans = aligned(state.texts, targetLines)
      if (spans === null) return result.map((l, i) => (explained[i] ? l : { unknown: 'limit' }))
      for (const [a, b, n] of spans) {
        for (let offset = 0; offset < n;) {
          if (!eligible.has(b + offset)) {
            offset++
            continue
          }
          const start = offset
          let characters = 0
          while (offset < n && eligible.has(b + offset)) {
            characters += targetLines[b + offset]!.replace(/[^a-zA-Z0-9]/g, '').length
            offset++
          }
          if (characters < 20) continue
          for (let i = start; i < offset; i++) {
            const l = state.lines[a + i]!
            let roots = claims.get(b + i)
            if (!roots) claims.set(b + i, (roots = new Map()))
            if (!roots.has(state.root)) roots.set(state.root, 'origin' in l ? { origin: l.origin, match: 'matched' } : l)
          }
        }
      }
    }
    for (const [i, roots] of claims) {
      const origins = [...roots.values()].filter((l) => 'origin' in l)
      if (!origins.length) continue
      result[i] = new Set(origins.map((l) => ('origin' in l ? l.origin : ''))).size > 1 ? { unknown: 'ambiguous' } : origins[0]!
    }
    return result
  }
  for (const s of [...steps].sort((a, b) => a.ts - b.ts)) {
    if (s.after === null) continue
    const after = normalize(s.after)
    const afterLines = splitLines(after)
    if (Date.now() > deadline || states.length >= max)
      return { lines: splitLines(normalize(text)).map(() => ({ unknown: 'limit' })), missingCopies }
    let lines: LineAttribution[]
    if (s.before !== null && !s.restore) {
      const before = normalize(s.before),
        beforeLines = splitLines(before),
        prior = annotate(before, s.root, beforeLines)
      const added: LineAttribution = { origin: s.origin, match: 'direct' }
      lines = Array(afterLines.length).fill(added)
      const spans = aligned(beforeLines, afterLines)
      if (spans === null) lines = splitLines(after).map(() => ({ unknown: 'limit' }))
      else
        for (const [a, b, n] of spans)
          for (let i = 0; i < n; i++) {
            lines[b + i] = prior[a + i]!
            afterLines[b + i] = beforeLines[a + i]!
          }
      for (let i = 0; i < lines.length; i++) if (lines[i] === added) attributableTexts.add(afterLines[i]!)
    } else lines = annotate(after, s.root, afterLines)
    states.push({ text: after, texts: afterLines, root: s.root, lines })
  }
  return { lines: annotate(normalize(text), root), missingCopies }
}
export function lineageRuns(lines: readonly LineAttribution[]): LineageFile['runs'] {
  const runs: LineageFile['runs'] = []
  for (const [start, attribution] of lines.entries()) {
    const last = runs[runs.length - 1]
    if (last && JSON.stringify(last.attribution) === JSON.stringify(attribution)) last.count++
    else runs.push({ start, count: 1, attribution })
  }
  return runs
}
