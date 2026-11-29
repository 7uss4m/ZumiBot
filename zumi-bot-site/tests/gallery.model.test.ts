import { describe, expect, it } from 'vitest'
import {
  GALLERY_TAGS,
  GALLERY_TEXT,
  matchesCard,
  noPacksText,
  parseGalleryMeta,
  readPackData,
  sortCards,
  validSlug,
  type GalleryCard
} from '../src/gallery.ts'

const ok = { author: 'octo-cat', tags: ['coding'], added: '2026-11-29' }

function card(over: Partial<GalleryCard> = {}): GalleryCard {
  return {
    slug: 'code-reviewer',
    name: 'Code Reviewer',
    description: 'Reads a diff and flags risks',
    main: { name: 'code-reviewer', shape: 'robot', color: null },
    others: [{ name: 'style-checker', shape: 'cat', color: 'red' }],
    counts: { agents: 2, skills: 1, workflows: 0, routines: 0 },
    author: 'octo-cat',
    tags: ['coding', 'review'],
    added: '2026-11-29',
    size: 1000,
    sha256: 'a'.repeat(64),
    ...over
  }
}

describe('parseGalleryMeta', () => {
  it('accepts valid metadata', () => {
    expect(parseGalleryMeta(ok)).toEqual(ok)
  })

  it.each([
    ['an extra key', { ...ok, license: 'MIT' }],
    ['0 tags', { ...ok, tags: [] }],
    ['4 tags', { ...ok, tags: ['coding', 'review', 'writing', 'data'] }],
    ['a duplicate tag', { ...ok, tags: ['coding', 'coding'] }],
    ['an unknown tag', { ...ok, tags: ['banana'] }],
    ['an impossible date', { ...ok, added: '2026-02-30' }],
    ['a bad author', { ...ok, author: '-x' }],
    ['a non-object', 'x'],
    ['a missing author', { tags: ['coding'], added: '2026-11-29' }]
  ])('refuses %s', (_, v) => {
    expect(parseGalleryMeta(v)).toHaveProperty('error')
  })

  it('refuses an author longer than 39 characters', () => {
    expect(parseGalleryMeta({ ...ok, author: 'a'.repeat(40) })).toHaveProperty('error')
    expect(parseGalleryMeta({ ...ok, author: 'a'.repeat(39) })).not.toHaveProperty('error')
  })

  it('knows the tag list', () => {
    expect(GALLERY_TAGS).toHaveLength(8)
  })
})

describe('validSlug', () => {
  it('accepts kebab-case and refuses the rest', () => {
    expect(validSlug('code-reviewer')).toBe(true)
    expect(validSlug('Code')).toBe(false)
    expect(validSlug('a--b')).toBe(false)
    expect(validSlug('a'.repeat(60))).toBe(true)
    expect(validSlug('a'.repeat(61))).toBe(false)
    expect(validSlug('')).toBe(false)
  })
})

describe('matchesCard', () => {
  it('finds by name, agent name, author, tag and description, ignoring case', () => {
    expect(matchesCard(card(), 'CODE rev', null)).toBe(true)
    expect(matchesCard(card(), 'STYLE-check', null)).toBe(true)
    expect(matchesCard(card(), 'OCTO', null)).toBe(true)
    expect(matchesCard(card(), 'review', null)).toBe(true)
    expect(matchesCard(card(), 'flags risks', null)).toBe(true)
    expect(matchesCard(card(), 'zzz', null)).toBe(false)
    expect(matchesCard(card(), '', null)).toBe(true)
  })

  it('filters by tag', () => {
    expect(matchesCard(card(), '', 'review')).toBe(true)
    expect(matchesCard(card(), '', 'ops')).toBe(false)
    expect(matchesCard(card(), 'octo', 'ops')).toBe(false)
  })
})

describe('noPacksText', () => {
  it('invites a first pack only when the gallery is empty, else says nothing matched', () => {
    expect(noPacksText(0)).toBe('No packs yet. Be the first to share one.')
    expect(noPacksText(3)).toBe('No packs match your search.')
  })
})

describe('sortCards', () => {
  it('puts newest first, then by name, without mutating', () => {
    const a = card({ slug: 'b', name: 'B', added: '2026-01-01' })
    const b = card({ slug: 'a', name: 'A', added: '2026-01-01' })
    const c = card({ slug: 'c', name: 'C', added: '2026-05-01' })
    const input = [a, b, c]
    expect(sortCards(input).map((x) => x.slug)).toEqual(['c', 'a', 'b'])
    expect(input.map((x) => x.slug)).toEqual(['b', 'a', 'c'])
  })

  it('orders by code unit, then slug, so equal names are stable', () => {
    const x = card({ slug: 'z-one', name: 'Same', added: '2026-01-01' })
    const y = card({ slug: 'a-two', name: 'Same', added: '2026-01-01' })
    expect(sortCards([x, y]).map((c) => c.slug)).toEqual(['a-two', 'z-one'])
    expect(sortCards([y, x]).map((c) => c.slug)).toEqual(['a-two', 'z-one'])
    const upper = card({ slug: 'u', name: 'Zed', added: '2026-01-01' })
    const lower = card({ slug: 'l', name: 'apple', added: '2026-01-01' })
    expect(sortCards([lower, upper]).map((c) => c.slug)).toEqual(['u', 'l'])
  })
})

describe('readPackData', () => {
  it('returns null on bad JSON or a missing slug', () => {
    expect(readPackData('{')).toBeNull()
    expect(readPackData('null')).toBeNull()
    expect(readPackData('{"card":{}}')).toBeNull()
    expect(readPackData('{"review":{}}')).toBeNull()
  })

  it('returns null when review is not an object, so a bad block shows the fallback', () => {
    const c = JSON.stringify(card())
    for (const review of ['null', '[]', '"x"', '3', 'true']) expect(readPackData(`{"card":${c},"review":${review}}`)).toBeNull()
    expect(readPackData(`{"card":${c}}`)).toBeNull()
  })

  it('returns the page when the card has a slug', () => {
    const page = { card: card(), review: {} }
    expect(readPackData(JSON.stringify(page))?.card.slug).toBe('code-reviewer')
  })
})

describe('GALLERY_TEXT', () => {
  it('holds the exact copy', () => {
    expect(GALLERY_TEXT.warning).toBe(
      'Community pack. ZumiBot checked its format, not its intent. Read what it does below; the app shows the same review again before installing.'
    )
    expect(GALLERY_TEXT.license).toBe(
      "Packs are shared under ZumiBot's license (MIT + Commons Clause). Opening a pull request means you agree to it."
    )
    expect(GALLERY_TEXT.importSteps).toHaveLength(3)
  })
})
