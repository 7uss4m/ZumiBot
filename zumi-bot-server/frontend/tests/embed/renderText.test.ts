import { describe, expect, it } from 'vitest'
import { parseInline, parseMarkdown, type Block, type Inline } from '../../src/embed/renderText'

const text = (value: string): Inline => ({ kind: 'text', value })
const p = (...children: Inline[]): Block => ({ kind: 'p', children })

/** Every text value in the tree, in order: what a visitor reads. */
function flat(nodes: Array<Inline | Block>): string {
  return nodes
    .map((n) => {
      if ('value' in n) return n.value
      if (n.kind === 'br') return '\n'
      if ('children' in n) return flat(n.children as Array<Inline | Block>)
      if (n.kind === 'list') return n.items.map(flat).join('\n')
      if (n.kind === 'table') return [n.head, ...n.rows].map((r) => r.map(flat).join('|')).join('\n')
      return ''
    })
    .join('')
}

describe('parseInline', () => {
  it('keeps html as plain text (it is set with textContent, never innerHTML)', () => {
    expect(parseInline('<img src=x onerror=1>')).toEqual([text('<img src=x onerror=1>')])
  })

  it('returns nothing for empty text', () => {
    expect(parseInline('')).toEqual([])
    expect(parseMarkdown('')).toEqual([])
  })

  it('reads bold, italic and strikethrough', () => {
    expect(parseInline('**Triggers** and *one* and __two__ and _three_ and ~~gone~~')).toEqual([
      { kind: 'strong', children: [text('Triggers')] },
      text(' and '),
      { kind: 'em', children: [text('one')] },
      text(' and '),
      { kind: 'strong', children: [text('two')] },
      text(' and '),
      { kind: 'em', children: [text('three')] },
      text(' and '),
      { kind: 'del', children: [text('gone')] }
    ])
  })

  it('nests emphasis', () => {
    expect(parseInline('**Schedule:** *a **b** c*')).toEqual([
      { kind: 'strong', children: [text('Schedule:')] },
      text(' '),
      { kind: 'em', children: [text('a '), { kind: 'strong', children: [text('b')] }, text(' c')] }
    ])
    expect(parseInline('***x***')).toEqual([{ kind: 'strong', children: [{ kind: 'em', children: [text('x')] }] }])
  })

  it('leaves snake_case, a lone star and spaced stars alone', () => {
    expect(parseInline('my_var_name')).toEqual([text('my_var_name')])
    expect(parseInline('2 * 3 * 4')).toEqual([text('2 * 3 * 4')])
    expect(parseInline('a ** b')).toEqual([text('a ** b')])
  })

  it('makes http and https URLs links and leaves the text around them', () => {
    expect(parseInline('See https://example.com/a?b=1 now')).toEqual([
      text('See '),
      { kind: 'link', href: 'https://example.com/a?b=1', children: [text('https://example.com/a?b=1')] },
      text(' now')
    ])
  })

  it('leaves trailing punctuation out of a link, keeping a balanced parenthesis', () => {
    expect(parseInline('Go to (https://example.com/x).')).toEqual([
      text('Go to ('),
      { kind: 'link', href: 'https://example.com/x', children: [text('https://example.com/x')] },
      text(').')
    ])
    expect(parseInline('see https://en.wikipedia.org/wiki/Foo_(bar) now')[1]).toMatchObject({
      href: 'https://en.wikipedia.org/wiki/Foo_(bar)'
    })
  })

  it('reads markdown links and autolinks', () => {
    expect(parseInline('Read [the **docs**](https://docs.zumibot.run/x "Docs").')).toEqual([
      text('Read '),
      { kind: 'link', href: 'https://docs.zumibot.run/x', children: [text('the '), { kind: 'strong', children: [text('docs')] }] },
      text('.')
    ])
    expect(parseInline('<https://e.com>')).toEqual([{ kind: 'link', href: 'https://e.com', children: [text('https://e.com')] }])
  })

  it('never links other schemes', () => {
    for (const s of ['javascript:alert(1)', '[x](javascript:alert(1))', '[x](data:text/html,hi)', '<javascript:alert(1)>', 'ftp://x.y/z']) {
      const nodes = parseInline(s)
      expect(nodes.some((n) => n.kind === 'link')).toBe(false)
      expect(flat(nodes)).toBe(s)
    }
  })

  it('makes inline code and reads nothing inside it', () => {
    expect(parseInline('run `npm test` first')).toEqual([text('run '), { kind: 'code', value: 'npm test' }, text(' first')])
    expect(parseInline('`**x** https://e.com`')).toEqual([{ kind: 'code', value: '**x** https://e.com' }])
    expect(parseInline('`` a ` b ``')).toEqual([{ kind: 'code', value: 'a ` b' }])
  })

  it('keeps an unmatched backtick as text', () => {
    expect(parseInline('a ` b')).toEqual([text('a ` b')])
  })

  it('honours backslash escapes', () => {
    expect(parseInline('\\*not em\\*')).toEqual([text('*not em*')])
  })

  it('turns newlines into line breaks', () => {
    expect(parseInline('a\nb')).toEqual([text('a'), { kind: 'br' }, text('b')])
  })

  it('handles long hostile runs fast', () => {
    const inputs = [
      'https://example.com/x' + '.'.repeat(100_000) + 'a',
      'https://example.com/x' + ').'.repeat(50_000),
      '*a '.repeat(30_000),
      '_a '.repeat(30_000),
      '**a '.repeat(30_000),
      '`'.repeat(1) + 'a`` '.repeat(30_000),
      '['.repeat(100_000) + ']',
      '[a](' + 'x'.repeat(100_000),
      '<'.repeat(100_000)
    ]
    for (const s of inputs) {
      const t0 = performance.now()
      parseInline(s)
      expect(performance.now() - t0).toBeLessThan(500)
    }
  })
})

describe('parseMarkdown', () => {
  it('reads paragraphs split by blank lines, keeping single newlines as breaks', () => {
    expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([p(text('one'), { kind: 'br' }, text('two')), p(text('three'))])
  })

  it('reads the reply from the bug report', () => {
    const reply = [
      'Yes, you can create routines in ZumiBot.',
      '',
      '**Triggers**',
      '- **Schedule:** Pick Once, Hourly. Custom takes `0 9 * * 1-5` for 9:00.',
      '- **Manual only:** press **Run now**.'
    ].join('\n')
    const blocks = parseMarkdown(reply)
    expect(blocks.map((b) => b.kind)).toEqual(['p', 'p', 'list'])
    expect(blocks[1]).toEqual(p({ kind: 'strong', children: [text('Triggers')] }))
    const list = blocks[2] as Block & { kind: 'list' }
    expect(list.ordered).toBe(false)
    expect(list.items).toHaveLength(2)
    expect(list.items[0][0]).toEqual(
      p(
        { kind: 'strong', children: [text('Schedule:')] },
        text(' Pick Once, Hourly. Custom takes '),
        { kind: 'code', value: '0 9 * * 1-5' },
        text(' for 9:00.')
      )
    )
  })

  it('reads headings, dropping a closing run of #', () => {
    expect(parseMarkdown('# Top\n### Sub ###')).toEqual([
      { kind: 'h', level: 1, children: [text('Top')] },
      { kind: 'h', level: 3, children: [text('Sub')] }
    ])
    expect(parseMarkdown('#nope')).toEqual([p(text('#nope'))])
  })

  it('reads ordered lists with their start, and nested lists', () => {
    const blocks = parseMarkdown('3. a\n4. b\n   - c\n   - d\n5. e')
    expect(blocks).toHaveLength(1)
    const list = blocks[0] as Block & { kind: 'list' }
    expect(list).toMatchObject({ kind: 'list', ordered: true, start: 3 })
    expect(list.items).toHaveLength(3)
    expect(list.items[1][1]).toMatchObject({ kind: 'list', ordered: false })
    expect((list.items[1][1] as Block & { kind: 'list' }).items).toHaveLength(2)
  })

  it('keeps a list item open across a blank line when the next text is indented', () => {
    const list = parseMarkdown('- a\n\n  more\n- b')[0] as Block & { kind: 'list' }
    expect(list.items).toHaveLength(2)
    expect(list.items[0]).toEqual([p(text('a')), p(text('more'))])
  })

  it('lets a list break a paragraph, but not a number that is not 1', () => {
    expect(parseMarkdown('Steps:\n- one').map((b) => b.kind)).toEqual(['p', 'list'])
    expect(parseMarkdown('In\n2023. it rained').map((b) => b.kind)).toEqual(['p'])
  })

  it('reads fenced code without the fence or language, and nothing inside it', () => {
    expect(parseMarkdown('Try:\n```js\nconst a = **1**\n\nhttps://e.com\n```\nDone')).toEqual([
      p(text('Try:')),
      { kind: 'pre', value: 'const a = **1**\n\nhttps://e.com' },
      p(text('Done'))
    ])
    expect(parseMarkdown('~~~\nx\n~~~')).toEqual([{ kind: 'pre', value: 'x' }])
  })

  it('runs an unclosed fence to the end', () => {
    expect(parseMarkdown('```\nnope\nstill')).toEqual([{ kind: 'pre', value: 'nope\nstill' }])
  })

  it('reads block quotes and rules', () => {
    expect(parseMarkdown('> **Note**\n> two\n\n---')).toEqual([
      { kind: 'quote', children: [p({ kind: 'strong', children: [text('Note')] }, { kind: 'br' }, text('two'))] },
      { kind: 'hr' }
    ])
  })

  it('reads tables with alignment, padding short rows', () => {
    expect(parseMarkdown('Plans:\n| Plan | Price |\n|:-----|------:|\n| Free | `$0` |\n| Pro |')).toEqual([
      p(text('Plans:')),
      {
        kind: 'table',
        align: ['left', 'right'],
        head: [[text('Plan')], [text('Price')]],
        rows: [
          [[text('Free')], [{ kind: 'code', value: '$0' }]],
          [[text('Pro')], []]
        ]
      }
    ])
  })

  it('does not split a table cell on a pipe in code or an escaped one', () => {
    const t = parseMarkdown('| a | b |\n|---|---|\n| `x|y` | c \\| d |')[0] as Block & { kind: 'table' }
    expect(t.rows[0]).toEqual([[{ kind: 'code', value: 'x|y' }], [text('c | d')]])
  })

  it('reads a line of pipes without a delimiter row as text', () => {
    expect(parseMarkdown('a | b')).toEqual([p(text('a | b'))])
  })

  it('keeps every word a visitor should read', () => {
    const src = 'Hi <b>there</b> & "you"\n\n- one\n- two https://e.com/p?x=1&y=2'
    expect(flat(parseMarkdown(src))).toBe('Hi <b>there</b> & "you"one\ntwo https://e.com/p?x=1&y=2')
  })

  it('caps nesting and stays fast on deep or long input', () => {
    const inputs = [
      '>'.repeat(10_000) + ' x',
      '- '.repeat(5_000) + 'x',
      '#'.repeat(100_000),
      ' '.repeat(100_000) + '#',
      '- - '.repeat(25_000) + 'x',
      '|'.repeat(100_000)
    ]
    for (const s of inputs) {
      const t0 = performance.now()
      parseMarkdown(s)
      expect(performance.now() - t0).toBeLessThan(500)
    }
    const deep = (s: string): number => {
      const b = parseMarkdown(s)[0]
      return b && b.kind === 'quote' ? 1 + (b.children.length ? deepOf(b.children[0]) : 0) : 0
    }
    const deepOf = (b: Block): number => (b.kind === 'quote' ? 1 + (b.children.length ? deepOf(b.children[0]) : 0) : 0)
    expect(deep('>'.repeat(50) + ' x')).toBeLessThanOrEqual(7)
  })
})
