import { describe, expect, test } from 'vitest'
import type { DiffTour, TourHunk, TourView } from '@zumibot/shared/diffTour'
import { clampPos, hunkPick, lastRows, leftOutLine, posLabel, screenAt, stopFiles, tourButton, tourKey } from '../src/state/diffTour'

const hunk = (id: string, path: string, newStart = 1, over: Partial<TourHunk> = {}): TourHunk => ({
  id,
  path,
  kind: 'modified',
  hunk: { oldStart: newStart, oldLines: 2, newStart, newLines: 2, lines: [' ctx', '-old', '+new'] },
  ...over
})
const tour = (over: Partial<DiffTour> = {}): DiffTour => ({
  scope: 'uncommitted',
  fingerprint: 'f',
  at: 1,
  summary: 's',
  stops: [
    { title: 'One', layer: 'core', what: 'w', why: null, hunkIds: ['b2', 'a1', 'b1'] },
    { title: 'Two', layer: 'logic', what: 'w', why: 'y', hunkIds: ['c1'] }
  ],
  hunks: [hunk('a1', 'a.ts'), hunk('b1', 'b.ts', 1), hunk('b2', 'b.ts', 50), hunk('c1', 'c.ts')],
  leftOut: [{ path: '.env', reason: 'secret' }],
  uncovered: ['d.ts'],
  partly: [{ path: 'c.ts', shown: 1, total: 3 }],
  files: 5,
  chatCut: false,
  ...over
})
const view = (over: Partial<TourView> = {}): TourView => ({
  scope: 'uncommitted',
  running: false,
  otherRunning: false,
  error: null,
  tour: null,
  stale: false,
  ...over
})

test('the screens run overview, stops, files not covered, and never past either end', () => {
  const t = tour()
  expect([-5, 0, 1, 2, 3, 99].map((p) => clampPos(t, p))).toEqual([0, 0, 1, 2, 3, 3])
  expect(screenAt(t, 0)).toEqual({ kind: 'overview' })
  expect(screenAt(t, 2)).toEqual({ kind: 'stop', index: 1 })
  expect(screenAt(t, 3)).toEqual({ kind: 'rest' })
  expect([0, 1, 2, 3].map((p) => posLabel(t, p))).toEqual(['Overview', '1 of 2', '2 of 2', 'Not covered'])
})

test('a stop shows its hunks by file in the order given, and down each file', () => {
  const t = tour()
  expect(stopFiles(t, t.stops[0]).map((f) => [f.path, f.hunks.map((h) => h.id)])).toEqual([
    ['b.ts', ['b1', 'b2']],
    ['a.ts', ['a1']]
  ])
})

test('the rows come from the real hunks, and a comment on the whole piece has its lines', () => {
  const [f] = stopFiles(tour(), tour().stops[0])
  expect(f.rows.map((r) => r.kind)).toEqual(['hunk', 'ctx', 'del', 'add', 'hunk', 'ctx', 'del', 'add'])
  expect(hunkPick(f.hunks[1])).toEqual({ from: 50, to: 51, old: false, text: 'ctx\nold\nnew' })
  const gone = hunk('g', 'g.ts', 1, { hunk: { oldStart: 3, oldLines: 2, newStart: 0, newLines: 0, lines: ['-a', '-b'] } })
  expect(hunkPick(gone)).toEqual({ from: 3, to: 4, old: true, text: 'a\nb' })
})

test('the last screen lists every file no stop covered, part-covered ones, and only listed files link', () => {
  const rows = lastRows(tour(), new Set(['d.ts', 'c.ts']))
  expect(rows).toEqual([
    { path: 'd.ts', note: 'Read, but in no stop', link: true },
    { path: 'c.ts', note: '1 of 3 parts shown', link: true },
    { path: '.env', note: 'Not read: may hold secrets', link: false }
  ])
  expect(lastRows(tour({ leftOut: [], uncovered: [], partly: [] }), new Set())).toEqual([])
})

test('the overview line counts the files left out by reason', () => {
  expect(leftOutLine([])).toBe('')
  expect(leftOutLine([{ path: 'a', reason: 'secret' }])).toBe('1 file was not read: 1 may hold secrets.')
  expect(
    leftOutLine([
      { path: 'a', reason: 'over-cap' },
      { path: 'b', reason: 'lockfile' },
      { path: 'c', reason: 'over-cap' }
    ])
  ).toBe('3 files were not read: 2 past the size limit, 1 lockfile.')
})

describe('the button', () => {
  test('says what a press does, and is off while it could not run', () => {
    expect(tourButton(view(), { files: 3, inFlight: false })).toMatchObject({ label: 'Tour', act: 'start', off: false })
    expect(tourButton(view({ tour: tour() }), { files: 3, inFlight: false })).toMatchObject({ label: 'Open tour', act: 'open', off: false })
    expect(tourButton(view({ running: true }), { files: 3, inFlight: false })).toMatchObject({ act: 'open', off: false })
    expect(tourButton(view({ error: 'x' }), { files: 3, inFlight: false })).toMatchObject({ label: 'Tour', act: 'start' })
    expect(tourButton(view(), { files: 3, inFlight: true })).toMatchObject({ off: true })
    expect(tourButton(view({ otherRunning: true }), { files: 3, inFlight: false })).toMatchObject({ off: true })
    expect(tourButton(null, { files: 3, inFlight: false })).toMatchObject({ off: true })
  })
  test('a tour already made still opens while the agent works or once the changes are gone', () => {
    expect(tourButton(view({ tour: tour() }), { files: 0, inFlight: true })).toMatchObject({ act: 'open', off: false })
    expect(tourButton(view(), { files: 0, inFlight: false })).toBeNull()
  })
})

test('arrow keys move only when nothing else wants them', () => {
  const k = (key: string, over: Partial<Parameters<typeof tourKey>[0]> = {}) =>
    tourKey({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, ...over }, false)
  expect([k('ArrowRight'), k('ArrowLeft'), k('ArrowDown'), k('a')]).toEqual([1, -1, 0, 0])
  for (const m of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented'] as const) expect(k('ArrowRight', { [m]: true })).toBe(0)
  expect(
    tourKey({ key: 'ArrowRight', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false }, true)
  ).toBe(0)
})
