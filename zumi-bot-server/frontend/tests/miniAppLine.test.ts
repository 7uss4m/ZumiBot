import { describe, expect, it } from 'vitest'
import { emptyMiniAppTouch } from '@zumibot/shared/miniApps'
import { miniAppLines } from '../src/state/miniAppLine'

describe('miniAppLines', () => {
  it('is empty without a touch', () => {
    expect(miniAppLines(undefined, null)).toEqual({ chip: null, lines: [] })
    expect(miniAppLines(emptyMiniAppTouch(), null)).toEqual({ chip: null, lines: [] })
  })
  it('one change: a line and no chip', () => {
    const t = { ...emptyMiniAppTouch(), created: [{ id: 'a', title: 'Sales' }] }
    expect(miniAppLines(t, null)).toEqual({ chip: null, lines: [{ id: 'a', label: '▣ Created app:', title: 'Sales', after: '' }] })
  })
  it('several: a counting chip and one line each, the member named in a room', () => {
    const t = {
      created: [{ id: 'a', title: 'A' }],
      edited: [{ id: 'b', title: 'B' }],
      data: [{ id: 'c', title: 'C' }],
      refresh: [
        { id: 'd', title: 'D', every: '1h' as const },
        { id: 'e', title: 'E', every: null }
      ]
    }
    const r = miniAppLines(t, 'Ana')
    expect(r.chip).toBe('▣ 1 new app, 1 edited app, 3 updated apps')
    expect(r.lines.map((l) => `${l.label} ${l.title}${l.after ? ` ${l.after}` : ''}`)).toEqual([
      'Ana: ▣ Created app: A',
      'Ana: ✎ Edited app: B',
      'Ana: ↻ Updated data in C',
      'Ana: ⏱ Set refresh for D every hour',
      'Ana: ⏱ Turned off refresh for E'
    ])
  })
})
