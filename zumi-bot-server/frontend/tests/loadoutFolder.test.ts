import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadLoadoutFolder, saveLoadoutFolder } from '../src/state/loadoutFolder'

let data: Record<string, string> = {}
beforeEach(() => {
  data = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v)
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('loadoutFolder', () => {
  it('keeps one pick per agent and one for the Settings page', () => {
    expect(loadLoadoutFolder('coder')).toBeNull()
    saveLoadoutFolder('coder', '/work/app')
    saveLoadoutFolder(null, '/work/other')
    saveLoadoutFolder('coder', '/work/app2')
    expect(loadLoadoutFolder('coder')).toBe('/work/app2')
    expect(loadLoadoutFolder(null)).toBe('/work/other')
    expect(loadLoadoutFolder('writer')).toBeNull()
  })

  it('ignores bad stored data and prototype keys', () => {
    localStorage.setItem('zumibot.loadoutFolder', '[1,2]')
    expect(loadLoadoutFolder('coder')).toBeNull()
    localStorage.setItem('zumibot.loadoutFolder', '{"coder":5,"x":"/a"}')
    expect(loadLoadoutFolder('coder')).toBeNull()
    expect(loadLoadoutFolder('x')).toBe('/a')
    expect(loadLoadoutFolder('constructor')).toBeNull()
    localStorage.setItem('zumibot.loadoutFolder', 'not json')
    expect(loadLoadoutFolder('x')).toBeNull()
  })
})
