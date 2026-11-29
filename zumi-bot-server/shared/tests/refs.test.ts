import { describe, expect, it } from 'vitest'
import { refFileName, sameRef } from '../src/refs'

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

describe('refFileName', () => {
  it('prefixes the kind and adds .md', () => {
    expect(refFileName('chat', 'Fix login')).toBe('Chat - Fix login.md')
  })
  it('turns slashes and control characters into spaces', () => {
    expect(refFileName('card', 'a/b\\c\u0007d')).toBe('Card - a b c d.md')
  })
  it('falls back to Untitled when the title is blank', () => {
    expect(refFileName('chat', '   ')).toBe('Chat - Untitled.md')
  })
  it('cuts long titles', () => {
    expect(refFileName('chat', 'x'.repeat(300))).toBe(`Chat - ${'x'.repeat(100)}.md`)
  })
  it('cuts by code point, never inside a surrogate pair', () => {
    // The emoji's two UTF-16 units straddle unit 100.
    const name = refFileName('chat', `${'x'.repeat(99)}😀tail`)
    expect(name).not.toMatch(LONE_SURROGATE)
    expect(name).toBe(`Chat - ${'x'.repeat(99)}😀.md`)
    expect([...refFileName('card', '😀'.repeat(150))].length).toBe('Card - '.length + 100 + '.md'.length)
  })
  it('collapses and trims whitespace', () => {
    expect(refFileName('chat', '  two   spaces ')).toBe('Chat - two spaces.md')
  })
})

describe('sameRef', () => {
  it('matches on kind and id', () => {
    expect(sameRef({ kind: 'chat', id: 'a' }, { kind: 'chat', id: 'a' })).toBe(true)
    expect(sameRef({ kind: 'chat', id: 'a' }, { kind: 'card', id: 'a' })).toBe(false)
  })
})
