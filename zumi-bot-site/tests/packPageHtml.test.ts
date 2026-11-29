import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { PackReview } from '@zumibot/shared/agentPackReview'
import { readPackData, type GalleryCard, type GalleryPage } from '../src/gallery.ts'
import { PACK_TOKENS, packDataOf, packPageHtml, packUrl } from '../src/packPageHtml.ts'
import { pageUrl } from '../src/sitemap.ts'

const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'pack.html'), 'utf8')

const card = (over: Partial<GalleryCard> = {}): GalleryCard => ({
  slug: 'x',
  name: 'plain name',
  description: 'plain description',
  main: { name: 'helper', shape: 'cat', color: null },
  others: [],
  counts: { agents: 1, skills: 0, workflows: 0, routines: 0 },
  author: 'alice',
  tags: ['coding'],
  added: '2026-11-29',
  size: 10,
  sha256: 'ab'.repeat(32),
  ...over
})
// Only the fields the page data needs; the cast keeps the fixture short.
const review = (instructions: string): PackReview =>
  ({ name: 'plain name', agents: [{ packName: 'helper', instructions }], skills: [] }) as unknown as PackReview
const page = (c: Partial<GalleryCard> = {}, instructions = 'Be helpful.'): GalleryPage => ({ card: card(c), review: review(instructions) })

describe('packPageHtml', () => {
  it('escapes script breakouts in the data block and the text', () => {
    const p = page({ name: '<b>x</b>', description: 'a & "b"' }, '</script><script>alert(1)</script>')
    const html = packPageHtml(template, p)
    const opener = '<script type="application/json" id="pack-data">'
    const rest = html.slice(html.indexOf(opener) + opener.length)
    expect(rest.slice(0, rest.indexOf('</script>'))).not.toContain('<')
    expect(html).not.toContain('<script>alert(1)')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('a &amp; &quot;b&quot;')
    expect(readPackData(packDataOf(html)!)).toEqual(p)
  })

  it('round-trips U+2028 and U+2029 and ampersands', () => {
    const p = page({}, 'line\u2028sep\u2029 & <tag>')
    const html = packPageHtml(template, p)
    expect(html).not.toContain('\u2028')
    expect(html).not.toContain('\u2029')
    expect(readPackData(packDataOf(html)!)).toEqual(p)
  })

  it('fills every token and keeps one empty root outside the data block', () => {
    const html = packPageHtml(template, page())
    for (const t of Object.values(PACK_TOKENS)) expect(html).not.toContain(t)
    expect(html.match(/<div id="root"><\/div>/g)).toHaveLength(1)
    expect(html.indexOf('id="pack-data"')).toBeGreaterThan(html.indexOf('<div id="root"></div>'))
    expect(html).toContain(`<link rel="canonical" href="${packUrl('x')}" />`)
  })

  it('throws when the template lacks a token', () => {
    expect(() => packPageHtml(template.replaceAll(PACK_TOKENS.url, 'https://zumibot.run/packs/fixed'), page())).toThrow(PACK_TOKENS.url)
    expect(() => packPageHtml('<html></html>', page())).toThrow('__PACK_')
  })

  it('keeps a LoadedPack\'s zip out of the data block', () => {
    const p = page()
    const html = packPageHtml(template, { ...p, zip: Buffer.from('PK-secret-bytes') } as GalleryPage)
    expect(html).not.toContain('zip')
    expect(readPackData(packDataOf(html)!)).toEqual(p)
  })

  it('packDataOf is null without a data block', () => {
    expect(packDataOf('<html></html>')).toBeNull()
  })

  it('gives pageUrl the pack URL', () => {
    expect(pageUrl('packs/x.html', packPageHtml(template, page()))).toBe(packUrl('x'))
    expect(packUrl('x')).toBe('https://zumibot.run/packs/x')
  })
})
