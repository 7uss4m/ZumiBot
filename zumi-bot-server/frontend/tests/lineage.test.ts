import type { LineageOrigin } from '@zumibot/shared/lineage'
import { expect, it } from 'vitest'
import { currentLine, lineagePath, lineageRows, lineageDecorations } from '../src/state/lineage'
import { createSidePanelStore } from '../src/state/sidePanelStore'
it('maps a selected historical line only when its position and text still match', () => {
  expect(currentLine('a\r\nb', 1, 'a')).toBe(0)
  expect(currentLine('x\na', 1, 'a')).toBeNull()
  expect(lineagePath('/repo/a.ts', '/repo')).toBe('a.ts')
  expect(lineagePath('/else/a.ts', '/repo')).toBeNull()
})
it('expands compact runs once and opens the shared side view', () => {
  const data = lineageRows({
    path: 'a',
    text: 'a\nb',
    runs: [{ start: 0, count: 2, attribution: { unknown: 'limit' } }],
    origins: [],
    missingCopies: 0
  })
  expect(data.rows).toHaveLength(2)
  expect(data.lines[1]).toEqual({ unknown: 'limit' })
  const store = createSidePanelStore()
  store.openLines('chat', 'a', 2, 'b')
  expect(store.getState()).toMatchObject({ side: 'lines', linesFocus: { chatId: 'chat', path: 'a', line: 2, text: 'b' } })
})

it('keeps a selected file outside the first page of search results', async () => {
  const { visibleLineagePaths } = await import('../src/state/lineage')
  const paths = Array.from({ length: 1000 }, (_, i) => `file${i}.ts`)
  const visible = visibleLineagePaths(paths, '', 'file999.ts')
  expect(visible.more).toBe(true)
  expect(visible.paths).toContain('file999.ts')
  expect(visibleLineagePaths(paths, 'file999', '').paths).toEqual(['file999.ts'])
})

it('retains a picked line only while its text stays at the same number and refreshes only on turn end', async () => {
  const { retainedLine, turnEnded } = await import('../src/state/lineage')
  expect(retainedLine('a\nb', 'a\nb\nc', 1)).toBe(1)
  expect(retainedLine('a\nb', 'a\nx', 1)).toBeNull()
  expect(turnEnded(false, true)).toBe(false)
  expect(turnEnded(true, false)).toBe(true)
})

it('marks picked unknown lines, the keyboard cursor and related edit lines separately', () => {
  const decorations = lineageDecorations(
    [{ unknown: 'noRecord' }, { origin: 'edit', match: 'direct' }, { origin: 'edit', match: 'direct' }],
    new Map([['edit', { id: 'edit', agent: 'writer' } as LineageOrigin]]),
    new Map([['writer', 'blue']]),
    'edit',
    0,
    1
  )
  expect(decorations[1]).toMatchObject({ picked: true, cursor: false, selected: false })
  expect(decorations[2]).toMatchObject({ picked: false, cursor: true, selected: true })
  expect(decorations[3]).toMatchObject({ picked: false, cursor: false, selected: true })
  expect(lineagePath('../elsewhere', '/repo')).toBeNull()
  expect(lineagePath('C:\\repo\\file.ts', 'C:\\repo')).toBe('file.ts')
})
