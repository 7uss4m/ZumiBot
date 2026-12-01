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
})
