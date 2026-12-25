import type { LineageFile, LineAttribution, UnknownReason, LineageOrigin } from '@zumibot/shared/lineage'
import { splitLines } from '@zumibot/shared/lineDiff'
import type { Row } from './filesPanel'
export const unknownLineText: Record<UnknownReason, string> = {
  noRecord: 'No recorded edit made this line. It may come from a shell command, a hand edit, or from before ZumiBot.',
  ambiguous: 'More than one chat wrote this same text.',
  limit: 'This file has too much history to trace.'
}
export function lineageRows(file: LineageFile): { rows: Row[]; lines: LineAttribution[] } {
  const rows: Row[] = splitLines(file.text).map((text, i) => ({ kind: 'ctx', text, oldNo: null, newNo: i + 1 }))
  const lines: LineAttribution[] = rows.map(() => ({ unknown: 'noRecord' }))
  for (const run of file.runs) for (let i = run.start; i < Math.min(rows.length, run.start + run.count); i++) lines[i] = run.attribution
  return { rows, lines }
}
export function currentLine(text: string, line?: number, expected?: string): number | null {
  if (line === undefined || expected === undefined) return null
  return splitLines(text)[line - 1]?.replace(/\r$/, '') === expected.replace(/\r$/, '') ? line - 1 : null
}
export function lineagePath(path: string, root: string): string | null {
  const windows = /^[A-Za-z]:[\\/]/.test(root)
  const full = windows ? path.replace(/\\/g, '/') : path
  const base = (windows ? root.replace(/\\/g, '/') : root).replace(/\/$/, '')
  if (full.split('/').includes('..')) return null
  if (!full.startsWith('/') && !/^[A-Za-z]:\//.test(full)) return full
  const comparable = windows ? full.toLowerCase() : full
  return comparable.startsWith((windows ? base.toLowerCase() : base) + '/') ? full.slice(base.length + 1) : null
}

export function visibleLineagePaths(paths: readonly string[], query: string, selected: string): { paths: string[]; more: boolean } {
  const matches = paths.filter((p) => p.toLowerCase().includes(query.toLowerCase()))
  const shown = matches.slice(0, 300)
  if (selected && paths.includes(selected) && !shown.includes(selected)) shown.unshift(selected)
  return { paths: shown, more: matches.length > 300 }
}

export function lineageDecorations(
  lines: readonly LineAttribution[],
  origins: ReadonlyMap<string, LineageOrigin>,
  colors: ReadonlyMap<string, string>,
  selected: string | undefined,
  picked: number | null = null,
  cursor: number | null = null
): Record<number, LineDecoration> {
  const result: Record<number, LineDecoration> = {}
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const origin = 'origin' in line ? origins.get(line.origin) : undefined
    result[i + 1] = {
      color: origin ? colors.get(origin.agent) : undefined,
      selected: selected !== undefined && origin?.id === selected,
      picked: picked === i,
      cursor: cursor === i
    }
  }
  return result
}

export function retainedLine(before: string, after: string, line: number | null): number | null {
  if (line === null) return null
  const expected = splitLines(before)[line]
  return expected === undefined ? null : currentLine(after, line + 1, expected)
}

export function turnEnded(wasRunning: boolean, running: boolean): boolean {
  return wasRunning && !running
}

export interface LineDecoration {
  color?: string
  selected: boolean
  picked?: boolean
  cursor?: boolean
}
