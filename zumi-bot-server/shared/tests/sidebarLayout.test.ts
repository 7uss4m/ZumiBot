import { describe, expect, it } from 'vitest'
import {
  emptyLayout,
  forgetChatInLayout,
  parseLayout,
  pinChat,
  placeAfterInLayout,
  placeFirstInSection,
  renameAgentInLayout,
  swapInLayout,
  unpinChat
} from '../src/sidebarLayout'

const sec = (id: string, items: string[], name = id) => ({ id, name, collapsed: false, items })

describe('parseLayout', () => {
  it('refuses a wrong shape', () => {
    expect(parseLayout(null)).toBeNull()
    expect(parseLayout({ sections: [] })).toBeNull()
    expect(parseLayout({ sections: [{ id: '', name: 'x', collapsed: false, items: [] }], unassigned: [] })).toBeNull()
    expect(parseLayout({ sections: [{ id: 's', name: 'x', collapsed: 'no', items: [] }], unassigned: [] })).toBeNull()
    expect(parseLayout({ sections: [], unassigned: [1] })).toBeNull()
  })

  it('keeps each item in the first place it is listed, drops repeated sections, and keeps valid pins without repeats', () => {
    const l = parseLayout({
      sections: [sec('a', ['agent:x', 'agent:y']), sec('b', ['agent:x', 'group:g']), sec('a', ['agent:z'])],
      unassigned: ['group:g', 'agent:w', 'agent:w'],
      pinned: ['c', 'c', 'd']
    })
    expect(l).toEqual({ sections: [sec('a', ['agent:x', 'agent:y']), sec('b', ['group:g'])], unassigned: ['agent:w'], pinned: ['c', 'd'] })
  })

  it('defaults missing or garbage pinned to empty, drops overly long ids, and caps at 100 entries', () => {
    expect(parseLayout({ sections: [], unassigned: [] })?.pinned).toEqual([])
    expect(parseLayout({ sections: [], unassigned: [], pinned: 'bad' })?.pinned).toEqual([])
    expect(parseLayout({ sections: [], unassigned: [], pinned: [1, 'a'] })?.pinned).toEqual([])
    expect(parseLayout({ sections: [], unassigned: [], pinned: { a: true } })?.pinned).toEqual([])

    const many = ['x'.repeat(201), '', ...Array.from({ length: 120 }, (_, i) => `c${i}`)]
    const parsed = parseLayout({ sections: [], unassigned: [], pinned: many })
    expect(parsed?.pinned).toHaveLength(100)
    expect(parsed?.pinned[0]).toBe('c0')
    expect(parsed?.pinned[99]).toBe('c99')
  })

  it('trims names and cuts long ones', () => {
    const l = parseLayout({ sections: [sec('a', [], `  ${'n'.repeat(80)}  `)], unassigned: [] })
    expect(l?.sections[0].name).toBe('n'.repeat(60))
  })
})

describe('layout edits the server makes', () => {
  const l = { sections: [sec('a', ['agent:old', 'group:g1'])], unassigned: ['agent:other'], pinned: ['c1', 'g1'] }

  it('emptyLayout starts with no pins', () => {
    expect(emptyLayout()).toEqual({ sections: [], unassigned: [], pinned: [] })
  })

  it('pinChat puts the chat first without duplicates and unpinChat removes it', () => {
    expect(pinChat(l, 'c2').pinned).toEqual(['c2', 'c1', 'g1'])
    expect(pinChat(l, 'g1').pinned).toEqual(['g1', 'c1'])
    expect(unpinChat(l, 'c1').pinned).toEqual(['g1'])
    expect(unpinChat(l, 'missing').pinned).toEqual(['c1', 'g1'])
  })

  it('renameAgentInLayout keeps the place and preserves pins', () => {
    const next = renameAgentInLayout(l, 'old', 'new')
    expect(next.sections[0].items).toEqual(['agent:new', 'group:g1'])
    expect(next.pinned).toEqual(['c1', 'g1'])
  })

  it('forgetChatInLayout drops the group and unpins the chat', () => {
    expect(forgetChatInLayout(l, 'g1')).toEqual({
      sections: [sec('a', ['agent:old'])],
      unassigned: ['agent:other'],
      pinned: ['c1']
    })
    expect(forgetChatInLayout(l, 'c1')).toEqual({
      sections: [sec('a', ['agent:old', 'group:g1'])],
      unassigned: ['agent:other'],
      pinned: ['g1']
    })
  })

  it('placeFirstInSection moves the item to the top of the section from wherever it was and preserves pins', () => {
    const two = { sections: [sec('a', ['agent:old', 'group:g1']), sec('b', ['agent:x'])], unassigned: ['group:g2'], pinned: ['c1'] }
    expect(placeFirstInSection(two, 'b', 'group:g1')).toEqual({
      sections: [sec('a', ['agent:old']), sec('b', ['group:g1', 'agent:x'])],
      unassigned: ['group:g2'],
      pinned: ['c1']
    })
    expect(placeFirstInSection(two, 'a', 'group:g2')).toEqual({
      sections: [sec('a', ['group:g2', 'agent:old', 'group:g1']), sec('b', ['agent:x'])],
      unassigned: [],
      pinned: ['c1']
    })
    expect(placeFirstInSection(two, 'b', 'group:new')).toEqual({ ...two, sections: [two.sections[0], sec('b', ['group:new', 'agent:x'])] })
  })

  it('placeFirstInSection leaves the layout as it is when the section is gone', () => {
    expect(placeFirstInSection(l, 'deleted', 'group:new')).toBe(l)
  })
})

describe('placeAfterInLayout and swapInLayout', () => {
  const l = {
    sections: [{ id: 's1', name: 'Work', collapsed: false, items: ['a', 'b'] }],
    unassigned: ['c', 'd'],
    pinned: []
  }

  it('puts a copy right after its source, in a section or outside', () => {
    expect(placeAfterInLayout(l, 'a2', 'a').sections[0].items).toEqual(['a', 'a2', 'b'])
    expect(placeAfterInLayout(l, 'c2', 'c').unassigned).toEqual(['c', 'c2', 'd'])
  })

  it('changes nothing when the source was never placed', () => {
    expect(placeAfterInLayout(l, 'x2', 'x')).toEqual(l)
  })

  it('swaps an id for another in place', () => {
    expect(swapInLayout(l, 'b', 'z').sections[0].items).toEqual(['a', 'z'])
    expect(swapInLayout(l, 'x', 'z')).toEqual(l)
  })
})
