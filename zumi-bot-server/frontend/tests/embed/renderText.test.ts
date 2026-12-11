import { describe, expect, it } from 'vitest'
import { toParts } from '../../src/embed/renderText'

describe('toParts', () => {
  it('keeps html as one plain text part (it is set with textContent, never innerHTML)', () => {
    expect(toParts('<img src=x onerror=1>')).toEqual([{ kind: 'text', value: '<img src=x onerror=1>' }])
  })

  it('returns nothing for empty text', () => {
    expect(toParts('')).toEqual([])
  })

  it('makes http and https URLs links and leaves the text around them', () => {
    expect(toParts('See https://example.com/a?b=1 now')).toEqual([
      { kind: 'text', value: 'See ' },
      { kind: 'link', value: 'https://example.com/a?b=1' },
      { kind: 'text', value: ' now' }
    ])
    expect(toParts('http://example.com')).toEqual([{ kind: 'link', value: 'http://example.com' }])
  })

  it('leaves trailing punctuation out of a link', () => {
    expect(toParts('Go to (https://example.com/x).')).toEqual([
      { kind: 'text', value: 'Go to (' },
      { kind: 'link', value: 'https://example.com/x' },
      { kind: 'text', value: ').' }
    ])
  })

  it('never links other schemes', () => {
    expect(toParts('javascript:alert(1)')).toEqual([{ kind: 'text', value: 'javascript:alert(1)' }])
    expect(toParts('click data:text/html,hi or ftp://x.y/z')).toEqual([{ kind: 'text', value: 'click data:text/html,hi or ftp://x.y/z' }])
  })

  it('does not link a markdown label whose target is not http(s)', () => {
    const parts = toParts('[x](javascript:alert(1))')
    expect(parts.every((p) => p.kind === 'text')).toBe(true)
    expect(parts.map((p) => p.value).join('')).toBe('[x](javascript:alert(1))')
  })

  it('makes inline code', () => {
    expect(toParts('run `npm test` first')).toEqual([
      { kind: 'text', value: 'run ' },
      { kind: 'code', value: 'npm test' },
      { kind: 'text', value: ' first' }
    ])
  })

  it('does not read a link inside inline code', () => {
    expect(toParts('`https://example.com`')).toEqual([{ kind: 'code', value: 'https://example.com' }])
  })

  it('keeps an unmatched backtick as text', () => {
    expect(toParts('a ` b')).toEqual([{ kind: 'text', value: 'a ` b' }])
  })

  it('makes a fenced block, without the fence and the language line', () => {
    expect(toParts('Try:\n```js\nconst a = 1\nconst b = 2\n```\nDone')).toEqual([
      { kind: 'text', value: 'Try:\n' },
      { kind: 'block', value: 'const a = 1\nconst b = 2' },
      { kind: 'text', value: '\nDone' }
    ])
  })

  it('does not read links or inline code inside a block', () => {
    expect(toParts('```\nsee https://example.com `x`\n```')).toEqual([{ kind: 'block', value: 'see https://example.com `x`' }])
  })

  it('keeps an unclosed fence as text', () => {
    expect(toParts('```\nnope')).toEqual([{ kind: 'text', value: '```\nnope' }])
  })

  it('joins every part back to the text, minus the markup', () => {
    const text = 'a <b>x</b> & "q" https://e.com/p?x=1&y=2, `c` end'
    const back = toParts(text)
      .map((p) => (p.kind === 'code' ? `\`${p.value}\`` : p.value))
      .join('')
    expect(back).toBe(text)
  })

  it('keeps a closing parenthesis that balances one in the address', () => {
    expect(toParts('see https://en.wikipedia.org/wiki/Foo_(bar) now')).toEqual([
      { kind: 'text', value: 'see ' },
      { kind: 'link', value: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
      { kind: 'text', value: ' now' }
    ])
    expect(toParts('(see https://x.y/Foo_(bar)).')).toEqual([
      { kind: 'text', value: '(see ' },
      { kind: 'link', value: 'https://x.y/Foo_(bar)' },
      { kind: 'text', value: ').' }
    ])
  })

  it('handles a very long run of trailing punctuation fast', () => {
    for (const run of ['.', ')', ').']) {
      // Ending in a letter is the slow case for a "trim at the end" regex: it fails at every start of the run.
      for (const tail of ['', 'a']) {
        const text = 'https://example.com/x' + run.repeat(100_000) + tail
        const t0 = performance.now()
        const parts = toParts(text)
        expect(performance.now() - t0).toBeLessThan(200)
        expect(parts[0]?.kind).toBe('link')
        expect(parts.map((p) => p.value).join('')).toBe(text)
      }
    }
  })
})
