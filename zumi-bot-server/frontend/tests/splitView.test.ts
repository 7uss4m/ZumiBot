import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadSplitChat, saveSplitChat, splitSrc, splitStillValid } from '../src/state/splitView'

afterEach(() => vi.unstubAllGlobals())

const store = () => {
  const data: Record<string, string> = {}
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v),
    removeItem: (k: string) => void delete data[k]
  })
  return data
}

describe('splitView', () => {
  it('remembers and clears the split chat', () => {
    store()
    expect(loadSplitChat()).toBeNull()
    saveSplitChat('c1')
    expect(loadSplitChat()).toBe('c1')
    saveSplitChat(null)
    expect(loadSplitChat()).toBeNull()
  })
  it('points the pane at the chat popout page', () => {
    expect(splitSrc('a b')).toBe('/chat/a%20b?popout=1')
  })
  it('drops a deleted chat but keeps it while the list is empty', () => {
    expect(splitStillValid('c1', [])).toBe('c1')
    expect(splitStillValid('c1', ['c2'])).toBeNull()
    expect(splitStillValid('c1', ['c1'])).toBe('c1')
    expect(splitStillValid(null, ['c1'])).toBeNull()
  })
})
