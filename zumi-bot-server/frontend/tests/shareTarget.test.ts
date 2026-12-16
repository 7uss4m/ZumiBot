import { describe, expect, it } from 'vitest'
import {
  SHARED_PARAM,
  SHARE_CACHE,
  SHARE_TARGET_PATH,
  fileKey,
  isSharedMeta,
  mergeSharedDraft,
  metaKey,
  sharedIdFrom,
  sharedText,
  withoutShared
} from '../src/state/shareTarget'

describe('shareTarget', () => {
  it('uses the expected path, cache and query param constants', () => {
    expect(SHARE_TARGET_PATH).toBe('/share-target')
    expect(SHARE_CACHE).toBe('zumibot-share')
    expect(SHARED_PARAM).toBe('shared')
  })

  describe('sharedText', () => {
    it('returns empty string when all fields are empty or blank', () => {
      expect(sharedText({})).toBe('')
      expect(sharedText({ title: '  ', text: '\n\t', url: '' })).toBe('')
      expect(sharedText({ title: null, text: null, url: null })).toBe('')
    })

    it('joins trimmed title, text and url with newlines when distinct', () => {
      expect(sharedText({ title: '  Report  ', text: '  Look at this ', url: ' https://example.com/a ' })).toBe(
        'Report\nLook at this\nhttps://example.com/a'
      )
    })

    it('does not repeat url when it already appears inside text', () => {
      expect(
        sharedText({
          title: 'Example',
          text: 'Check https://example.com/a out',
          url: 'https://example.com/a'
        })
      ).toBe('Example\nCheck https://example.com/a out')
    })

    it('drops title when text already contains it', () => {
      expect(sharedText({ title: 'Release notes', text: 'Release notes for v2', url: 'https://example.com' })).toBe(
        'Release notes for v2\nhttps://example.com'
      )
    })

    it('keeps title when text and url are both empty', () => {
      expect(sharedText({ title: 'Just a title' })).toBe('Just a title')
    })

    it('keeps title alongside url when text is empty and title differs from url', () => {
      expect(sharedText({ title: 'Example site', text: '', url: 'https://example.com' })).toBe('Example site\nhttps://example.com')
    })

    it('drops title when it duplicates url verbatim', () => {
      expect(sharedText({ title: 'https://example.com', text: '', url: 'https://example.com' })).toBe('https://example.com')
    })
  })

  describe('sharedIdFrom', () => {
    it('reads a safe alphanumeric/hyphen id from ?shared=', () => {
      expect(sharedIdFrom('?shared=abc-123-XYZ')).toBe('abc-123-XYZ')
      expect(sharedIdFrom('?foo=1&shared=550e8400-e29b-41d4-a716-446655440000&bar=2')).toBe('550e8400-e29b-41d4-a716-446655440000')
    })

    it('returns null when missing or unsafe', () => {
      const bad = [
        '',
        '?other=1',
        '?shared=',
        '?shared=../etc/passwd',
        '?shared=a/b',
        '?shared=a%2Fb',
        '?shared=has space',
        '?shared=bad_underscore',
        `?shared=${'a'.repeat(65)}`
      ]
      for (const s of bad) expect(sharedIdFrom(s)).toBeNull()
    })

    it('accepts an id right at the 64-character limit', () => {
      const max = 'a'.repeat(64)
      expect(sharedIdFrom(`?shared=${max}`)).toBe(max)
    })
  })

  describe('withoutShared', () => {
    it('strips the shared param and returns empty string when nothing else remains', () => {
      expect(withoutShared('?shared=abc-123')).toBe('')
      expect(withoutShared('')).toBe('')
    })

    it('preserves other query params', () => {
      expect(withoutShared('?shared=abc-123&foo=1')).toBe('?foo=1')
      expect(withoutShared('?a=1&shared=abc-123&b=2')).toBe('?a=1&b=2')
      expect(withoutShared('?a=1')).toBe('?a=1')
    })
  })

  describe('cache keys', () => {
    it('builds same-origin paths under SHARE_TARGET_PATH', () => {
      expect(metaKey('abc-1')).toBe('/share-target/abc-1/meta')
      expect(fileKey('abc-1', 0)).toBe('/share-target/abc-1/file/0')
      expect(fileKey('abc-1', 2)).toBe('/share-target/abc-1/file/2')
    })
  })

  describe('isSharedMeta', () => {
    it('accepts valid SharedMeta objects', () => {
      expect(isSharedMeta({ text: 'hello', files: [] })).toBe(true)
      expect(isSharedMeta({ text: '', files: [{ name: 'photo.jpg', type: 'image/jpeg' }] })).toBe(true)
    })

    it('rejects malformed values', () => {
      for (const bad of [
        null,
        undefined,
        'str',
        42,
        {},
        { text: 123, files: [] },
        { text: 'ok', files: 'nope' },
        { text: 'ok', files: [null] },
        { text: 'ok', files: [{ name: 'a.png' }] },
        { text: 'ok', files: [{ name: 1, type: 'image/png' }] }
      ]) {
        expect(isSharedMeta(bad)).toBe(false)
      }
    })
  })

  describe('mergeSharedDraft', () => {
    it('replaces blank existing text and appends with a newline otherwise', () => {
      expect(mergeSharedDraft('', 'hi')).toBe('hi')
      expect(mergeSharedDraft('   \n ', 'hi')).toBe('hi')
      expect(mergeSharedDraft('existing', 'hi')).toBe('existing\nhi')
      expect(mergeSharedDraft('existing', '')).toBe('existing')
    })
  })
})
