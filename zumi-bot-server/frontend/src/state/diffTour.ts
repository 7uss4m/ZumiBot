import type { DiffTour, TourHunk, TourLeftOut, TourSkip, TourStop, TourView } from '@zumibot/shared/diffTour'
import type { GitChangeKind } from '@zumibot/shared/types'
import { rowsFromHunks, selectedLines, type Row } from './filesPanel'

/** Why a file was not read: after "Not read:" in the list, and after a count in the overview. */
const SKIP: Record<TourSkip, { row: string; count: string }> = {
  secret: { row: 'may hold secrets', count: 'may hold secrets' },
  lockfile: { row: 'lockfile', count: 'lockfile' },
  generated: { row: 'generated', count: 'generated' },
  binary: { row: 'binary', count: 'binary' },
  'too-big': { row: 'too big', count: 'too big' },
  'over-cap': { row: 'past the size limit for one tour', count: 'past the size limit' },
  submodule: { row: 'submodule', count: 'submodule' },
  unreadable: { row: "couldn't be read", count: "couldn't be read" },
  'no-text-change': { row: 'no text changed', count: 'without a text change' }
}

/** Position 0 is the overview, then one per stop, then the files no stop covered. */
export type TourScreen = { kind: 'overview' } | { kind: 'stop'; index: number } | { kind: 'rest' }

export const lastPos = (t: DiffTour): number => t.stops.length + 1
export const clampPos = (t: DiffTour, pos: number): number => Math.max(0, Math.min(lastPos(t), pos))

export function screenAt(t: DiffTour, pos: number): TourScreen {
  const p = clampPos(t, pos)
  if (p === 0) return { kind: 'overview' }
  return p === lastPos(t) ? { kind: 'rest' } : { kind: 'stop', index: p - 1 }
}

export function posLabel(t: DiffTour, pos: number): string {
  const s = screenAt(t, pos)
  return s.kind === 'overview' ? 'Overview' : s.kind === 'rest' ? 'Not covered' : `${s.index + 1} of ${t.stops.length}`
}

export interface StopFile {
  path: string
  from?: string
  kind: GitChangeKind
  hunks: TourHunk[]
  rows: Row[]
}

/** A stop's hunks by file: files in the order the stop names them, each file's hunks from its top down. */
export function stopFiles(t: DiffTour, stop: TourStop): StopFile[] {
  const at = new Map(t.hunks.map((h, i) => [h.id, i]))
  const files = new Map<string, number[]>()
  for (const id of stop.hunkIds) {
    const i = at.get(id)
    if (i === undefined) continue
    const path = t.hunks[i].path
    files.set(path, [...(files.get(path) ?? []), i])
  }
  return [...files].map(([path, idx]) => {
    // The tour's hunks keep the diff's order, so the index is the place in the file.
    const hunks = idx.sort((a, b) => a - b).map((i) => t.hunks[i])
    const { from, kind } = hunks[0]
    return { path, ...(from !== undefined ? { from } : {}), kind, hunks, rows: rowsFromHunks(hunks.map((h) => h.hunk)) }
  })
}

/** A comment on a whole hunk: the way in without a mouse, since lines are otherwise picked by selecting their text. */
export function hunkPick(h: TourHunk): { from: number; to: number; old: boolean; text: string } | null {
  const rows = rowsFromHunks([h.hunk])
  const lines = selectedLines(rows, 0, rows.length - 1, 'diff')
  return lines === null ? null : { ...lines, text: h.hunk.lines.map((l) => l.slice(1)).join('\n') }
}

export interface RestRow {
  path: string
  note: string
  link: boolean // still in the panel's list, so its diff can be opened
}

export function lastRows(t: DiffTour, listed: ReadonlySet<string>): RestRow[] {
  const row = (path: string, note: string): RestRow => ({ path, note, link: listed.has(path) })
  return [
    ...t.uncovered.map((p) => row(p, 'Read, but in no stop')),
    ...t.partly.map((p) => row(p.path, `${p.shown} of ${p.total} parts shown`)),
    ...t.leftOut.map((l) => row(l.path, `Not read: ${SKIP[l.reason].row}`))
  ]
}

/** "3 files were not read: 2 past the size limit, 1 lockfile." */
export function leftOutLine(leftOut: readonly TourLeftOut[]): string {
  if (leftOut.length === 0) return ''
  const counts = new Map<TourSkip, number>()
  for (const l of leftOut) counts.set(l.reason, (counts.get(l.reason) ?? 0) + 1)
  const parts = [...counts].map(([reason, n]) => `${n} ${SKIP[reason].count}`)
  return `${leftOut.length} ${leftOut.length === 1 ? 'file was' : 'files were'} not read: ${parts.join(', ')}.`
}

export interface TourButton {
  label: string
  tip: string
  act: 'start' | 'open' // open costs nothing
  off: boolean
}

/** The panel's Tour button; null when there is nothing to tour. `view` is null until the server has answered. */
export function tourButton(view: TourView | null, at: { files: number; inFlight: boolean }): TourButton | null {
  if (view?.running) return { label: 'Making tour…', tip: 'Show its progress', act: 'open', off: false }
  if (view?.tour) return { label: 'Open tour', tip: 'Open the tour you made of these changes', act: 'open', off: false }
  if (at.files === 0) return null
  const start = { label: 'Tour', act: 'start' as const }
  if (at.inFlight) return { ...start, tip: 'Wait for the agent to finish, so the tour matches the code', off: true }
  if (view?.otherRunning) return { ...start, tip: 'A tour of the other view is being made', off: true }
  return { ...start, tip: 'Walk through these changes in reading order. Uses Claude, so it has a cost', off: view === null }
}

type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'>

/** How far an arrow key moves the tour; 0 for any other key, or while a field, menu or dialog has the keyboard (`taken`). */
export function tourKey(e: KeyPress, taken: boolean): -1 | 0 | 1 {
  if (taken || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return 0
  return e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
}
