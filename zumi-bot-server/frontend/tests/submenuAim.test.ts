import { describe, expect, it } from 'vitest'
import { aimsAtSubmenu } from '../src/state/submenuAim'

// A list to the right of the menu, from x 200 to 360, y 50 to 250.
const right = { left: 200, right: 360, top: 50, bottom: 250 }
// The same list opened on the menu's left.
const left = { left: 0, right: 100, top: 50, bottom: 250 }

describe('aimsAtSubmenu', () => {
  it('counts a diagonal move down toward an entry low in the list', () => {
    expect(aimsAtSubmenu({ x: 150, y: 90 }, { x: 160, y: 100 }, right)).toBe(true)
  })

  it('counts a diagonal move up toward an entry high in the list', () => {
    expect(aimsAtSubmenu({ x: 150, y: 200 }, { x: 165, y: 185 }, right)).toBe(true)
  })

  it('does not count a move straight down the menu', () => {
    expect(aimsAtSubmenu({ x: 150, y: 90 }, { x: 150, y: 130 }, right)).toBe(false)
  })

  it('does not count a move away from the list', () => {
    expect(aimsAtSubmenu({ x: 150, y: 90 }, { x: 140, y: 95 }, right)).toBe(false)
  })

  it('does not count a steep move past the list', () => {
    expect(aimsAtSubmenu({ x: 150, y: 240 }, { x: 155, y: 290 }, right)).toBe(false)
  })

  it('works for a list on the left', () => {
    expect(aimsAtSubmenu({ x: 150, y: 90 }, { x: 140, y: 100 }, left)).toBe(true)
    expect(aimsAtSubmenu({ x: 150, y: 90 }, { x: 160, y: 100 }, left)).toBe(false)
  })
})
