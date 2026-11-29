import { describe, expect, it } from 'vitest'
import { HEADER_LINKS, NAV, PACKS_PATH, SPONSOR_PATH, linkFor } from '../src/siteLinks.ts'

describe('site links', () => {
  it('keeps section anchors in-page on the home page and sends them home from elsewhere', () => {
    expect(linkFor('#download', true)).toBe('#download')
    expect(linkFor('#download', false)).toBe('/#download')
  })

  it('leaves paths and other sites alone', () => {
    expect(linkFor(SPONSOR_PATH, false)).toBe('/sponsor')
    expect(linkFor('https://docs.zumibot.run', false)).toBe('https://docs.zumibot.run')
  })

  it('has only in-page anchors in the section nav', () => {
    expect(NAV.every((n) => n.href.startsWith('#'))).toBe(true)
  })

  it('lists the packs page in the header, as a real path', () => {
    expect(PACKS_PATH).toBe('/packs')
    expect(HEADER_LINKS).toContainEqual({ href: '/packs', label: 'Packs' })
    expect(linkFor('/packs', false)).toBe('/packs')
    expect(linkFor('/packs', true)).toBe('/packs')
  })
})
