import { describe, expect, it, vi } from 'vitest'
import { claimMenu } from '../src/state/openMenus'

describe('claimMenu', () => {
  it('closes the menu that was open when another opens', () => {
    const a = vi.fn()
    const b = vi.fn()
    claimMenu(a)
    claimMenu(b)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })

  it('does not close a menu that released', () => {
    const a = vi.fn()
    const release = claimMenu(a)
    release()
    claimMenu(vi.fn())
    expect(a).not.toHaveBeenCalled()
  })

  it('keeps an enclosing menu open when a nested menu opens inside it, while closing siblings', () => {
    const childA = {} as Node
    const childB = {} as Node
    const outside = {} as Node
    const parent = vi.fn()
    const first = vi.fn()
    const second = vi.fn()
    const other = vi.fn()

    const releaseParent = claimMenu(parent, { contains: (n) => n === childA || n === childB })
    const releaseFirst = claimMenu(first, { anchor: childA })
    expect(parent).not.toHaveBeenCalled()

    // Opening a sibling nested menu closes the first child but leaves the parent open.
    const releaseSecond = claimMenu(second, { anchor: childB })
    expect(first).toHaveBeenCalledTimes(1)
    expect(parent).not.toHaveBeenCalled()

    // Opening an unrelated menu outside closes both the parent and the active child.
    const releaseOther = claimMenu(other, { anchor: outside })
    expect(parent).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)

    releaseParent()
    releaseFirst()
    releaseSecond()
    releaseOther()
  })
})
