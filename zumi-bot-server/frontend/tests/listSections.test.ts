import { describe, expect, it } from 'vitest'
import { emptyLayout, type SidebarLayout } from '@zumibot/shared/sidebarLayout'
import { listOrder, listSectionsView } from '../src/state/listSections'
import { moveItem } from '../src/state/sidebarLayout'

const row = (id: string) => ({ id })
const layout = (items: string[], unassigned: string[] = []): SidebarLayout => ({
  sections: [{ id: 's1', name: 'Morning', collapsed: false, items }],
  unassigned,
  pinned: []
})
const shown = (v: ReturnType<typeof listSectionsView<{ id: string }>>) => ({
  sections: v.sections.map((s) => s.rows.map((r) => r.id)),
  unassigned: v.unassigned.map((r) => r.id)
})

describe('listSectionsView', () => {
  it('without sections lists everything by name', () => {
    const ids = listOrder([
      { id: '1', name: 'beta' },
      { id: '2', name: 'Alpha' }
    ])
    expect(ids).toEqual(['2', '1'])
    expect(shown(listSectionsView(emptyLayout(), ids, ids.map(row), false))).toEqual({ sections: [], unassigned: ['2', '1'] })
  })

  it('puts items in their section, skips deleted ones, and lists new ones first outside', () => {
    const v = listSectionsView(layout(['b', 'gone'], ['c']), ['a', 'b', 'c'], ['a', 'b', 'c'].map(row), false)
    expect(shown(v)).toEqual({ sections: [['b']], unassigned: ['a', 'c'] })
  })

  it('shows an empty section, but not in a search nor when the filter hides all it holds', () => {
    expect(listSectionsView(layout([]), ['a'], [row('a')], false).sections).toHaveLength(1)
    expect(listSectionsView(layout(['gone']), ['a'], [row('a')], false).sections).toHaveLength(1)
    expect(listSectionsView(layout([]), ['a'], [row('a')], true).sections).toHaveLength(0)
    expect(listSectionsView(layout(['b']), ['a', 'b'], [row('a')], false).sections).toHaveLength(0)
  })

  it('a move while the filter hides items keeps the hidden ones where they are', () => {
    const next = moveItem(layout(['a', 'hidden']), ['a', 'b', 'hidden', 'hidden2'], 'b', { section: 's1', before: 'a' })
    expect(next.sections[0].items).toEqual(['b', 'a', 'hidden'])
    expect(next.unassigned).toEqual(['hidden2'])
  })
})
