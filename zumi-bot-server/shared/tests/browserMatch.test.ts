import { describe, expect, it } from 'vitest'
import { matchTarget, sameName } from '../src/browserMatch'

const del = (n: number) => ({ role: 'button', name: 'Delete', id: n })
const t = (o: Partial<{ role: string; name: string; frame: string; nth: number; of: number }> = {}) => ({
  role: 'button',
  name: 'Delete',
  nth: 0,
  ...o
})

describe('sameName', () => {
  it('collapses whitespace, trims and ignores case', () => {
    expect(sameName(' Sign   In ', 'sign in')).toBe(true)
    expect(sameName('Sign\n\tIn', 'SIGN IN')).toBe(true)
    expect(sameName('Sign in', 'Sign up')).toBe(false)
  })
})

describe('matchTarget', () => {
  const els = [del(0), del(1), del(2), { role: 'link', name: 'Delete', id: 3 }]
  it('takes the only match', () => {
    expect(matchTarget([del(0), { role: 'button', name: 'Save', id: 1 }], t())).toEqual({ el: del(0) })
  })
  it('takes the nth of several equal matches', () => {
    expect(matchTarget(els, t({ nth: 2 }))).toEqual({ el: del(2) })
    expect(matchTarget(els, t({ nth: 0 }))).toEqual({ el: del(0) })
  })
  it('is ambiguous when nth is past the matches, never the first silently', () => {
    expect(matchTarget(els, t({ nth: 3 }))).toEqual({ error: 'ambiguous' })
  })
  it('is ambiguous when the page now has a different number of equal matches than at record time', () => {
    // Recorded unique (of 1), now two: the first would be a guess.
    expect(matchTarget([del(0), del(1)], t({ of: 1 }))).toEqual({ error: 'ambiguous' })
    // Recorded as the 2nd of 3, now 4.
    expect(matchTarget([...els.slice(0, 3), del(9)], t({ nth: 1, of: 3 }))).toEqual({ error: 'ambiguous' })
    // Recorded as the 2nd of 2, now alone.
    expect(matchTarget([del(0)], t({ nth: 1, of: 2 }))).toEqual({ error: 'ambiguous' })
  })
  it('takes the match when the count is the same as at record time', () => {
    expect(matchTarget([del(0)], t({ of: 1 }))).toEqual({ el: del(0) })
    expect(matchTarget(els, t({ nth: 1, of: 3 }))).toEqual({ el: del(1) })
  })
  it('keeps the old rule for a target without a count', () => {
    expect(matchTarget([del(0), del(1)], t())).toEqual({ el: del(0) })
  })
  it('finds none when nothing matches role and name', () => {
    expect(matchTarget(els, t({ name: 'Remove' }))).toEqual({ error: 'none' })
    expect(matchTarget([], t())).toEqual({ error: 'none' })
    expect(matchTarget([], t({ of: 1 }))).toEqual({ error: 'none' })
  })
  it('needs the role to be exact', () => {
    expect(matchTarget([{ role: 'link', name: 'Delete' }], t())).toEqual({ error: 'none' })
  })
  it('matches a name by collapsed whitespace and case', () => {
    const el = { role: 'button', name: 'Sign In' }
    expect(matchTarget([el], t({ name: ' sign   in ' }))).toEqual({ el })
  })
  it('compares the frame host, and none on a mismatch', () => {
    const a = { role: 'button', name: 'Pay', frame: 'pay.test' }
    const b = { role: 'button', name: 'Pay' }
    expect(matchTarget([a, b], t({ name: 'Pay', frame: 'pay.test' }))).toEqual({ el: a })
    expect(matchTarget([a, b], t({ name: 'Pay' }))).toEqual({ el: b })
    expect(matchTarget([a], t({ name: 'Pay', frame: 'other.test' }))).toEqual({ error: 'none' })
    expect(matchTarget([a], t({ name: 'Pay' }))).toEqual({ error: 'none' })
  })
})
