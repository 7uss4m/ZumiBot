import { describe, expect, it } from 'vitest'
import { addSideTab, closeSideTab, pruneSideTabs } from '../src/state/sideTabs'

describe('addSideTab', () => {
  it('appends a new thread at the end', () => {
    expect(addSideTab(['a'], 'b')).toEqual(['a', 'b'])
  })
  it('keeps an open thread in its place', () => {
    expect(addSideTab(['a', 'b', 'c'], 'a')).toEqual(['a', 'b', 'c'])
  })
})

describe('closeSideTab', () => {
  it('keeps the active tab when another closes', () => {
    expect(closeSideTab(['a', 'b', 'c'], 'a', 'c')).toEqual({ ids: ['b', 'c'], active: 'c' })
  })
  it('keeps the list shown when a tab closes from it', () => {
    expect(closeSideTab(['a', 'b'], 'b', null)).toEqual({ ids: ['a'], active: null })
  })
  it('moves to the right neighbour when the active tab closes', () => {
    expect(closeSideTab(['a', 'b', 'c'], 'b', 'b')).toEqual({ ids: ['a', 'c'], active: 'c' })
  })
  it('moves to the left neighbour when the last tab closes', () => {
    expect(closeSideTab(['a', 'b', 'c'], 'c', 'c')).toEqual({ ids: ['a', 'b'], active: 'b' })
  })
  it('goes back to the list when the only tab closes', () => {
    expect(closeSideTab(['a'], 'a', 'a')).toEqual({ ids: [], active: null })
  })
  it('ignores a tab that is not open', () => {
    expect(closeSideTab(['a'], 'x', 'a')).toEqual({ ids: ['a'], active: 'a' })
  })
})

describe('pruneSideTabs', () => {
  it('drops a thread that was listed and went away', () => {
    expect(pruneSideTabs(['a', 'b'], new Set(['b']), new Set(['a', 'b']))).toEqual(['b'])
  })
  it('keeps a thread not listed yet', () => {
    expect(pruneSideTabs(['a', 'new'], new Set(['a']), new Set(['a']))).toEqual(['a', 'new'])
  })
})
