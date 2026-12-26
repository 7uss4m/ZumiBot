import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSidebarKey, loadSidebarCollapsed, saveSidebarCollapsed } from '../../src/state/sidebarCollapsed'

afterEach(() => vi.unstubAllGlobals())

const key = (o: Partial<KeyboardEvent> = {}) => ({
  key: 'b',
  ctrlKey: true,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...o
})

describe('sidebar collapsed', () => {
  it('is shown until this device hides it, and remembers both ways', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    })
    expect(loadSidebarCollapsed()).toBe(false)
    saveSidebarCollapsed(true)
    expect(loadSidebarCollapsed()).toBe(true)
    saveSidebarCollapsed(false)
    expect(loadSidebarCollapsed()).toBe(false)
  })
  it('stays shown where storage is blocked', () => {
    const blocked = (): never => {
      throw new Error('blocked')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked })
    expect(() => saveSidebarCollapsed(true)).not.toThrow()
    expect(loadSidebarCollapsed()).toBe(false)
  })
  it('takes Ctrl+B and Cmd+B only', () => {
    expect(isSidebarKey(key())).toBe(true)
    expect(isSidebarKey(key({ key: 'B' }))).toBe(true) // Caps Lock
    expect(isSidebarKey(key({ ctrlKey: false, metaKey: true }))).toBe(true)
    expect(isSidebarKey(key({ ctrlKey: false }))).toBe(false)
    expect(isSidebarKey(key({ shiftKey: true }))).toBe(false)
    expect(isSidebarKey(key({ altKey: true }))).toBe(false)
    expect(isSidebarKey(key({ key: 'k' }))).toBe(false)
  })
})
