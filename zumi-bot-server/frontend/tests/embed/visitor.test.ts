import { describe, expect, it } from 'vitest'
import { visitorIdFrom } from '../../src/embed/visitor'

const mem = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k: string): string | null => data.get(k) ?? null,
    setItem: (k: string, v: string): void => void data.set(k, v)
  }
}
const ID = 'abcdefghij0123456789_-'

describe('visitorIdFrom', () => {
  it('makes and stores an id when there is none', () => {
    const s = mem()
    expect(visitorIdFrom(s, () => ID)).toBe(ID)
    expect([...s.data.values()]).toEqual([ID])
  })

  it('reuses a stored valid id', () => {
    const s = mem()
    visitorIdFrom(s, () => ID)
    expect(visitorIdFrom(s, () => 'zzzzzzzzzzzzzzzzzzzzzz')).toBe(ID)
  })

  it('replaces a stored id of the wrong shape', () => {
    const [key] = (() => {
      const probe = mem()
      visitorIdFrom(probe, () => ID)
      return [...probe.data.keys()]
    })()
    const s = mem({ [key]: 'short' })
    expect(visitorIdFrom(s, () => ID)).toBe(ID)
    expect(s.data.get(key)).toBe(ID)
  })

  it('still gives an id when storage refuses (private mode)', () => {
    const broken = {
      getItem: (): string | null => {
        throw new Error('denied')
      },
      setItem: (): void => {
        throw new Error('denied')
      }
    }
    expect(visitorIdFrom(broken, () => ID)).toBe(ID)
  })
})
