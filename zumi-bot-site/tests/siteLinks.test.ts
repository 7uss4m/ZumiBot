import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  HEADER_LINKS,
  NAV,
  PACKS_PATH,
  PRODUCT_HUNT_BADGE_ALT,
  PRODUCT_HUNT_BADGE_DARK,
  PRODUCT_HUNT_BADGE_LIGHT,
  PRODUCT_HUNT_BADGE_URL,
  PRODUCT_HUNT_URL,
  SPONSOR_PATH,
  linkFor
} from '../src/siteLinks.ts'

const siteDir = join(dirname(fileURLToPath(import.meta.url)), '..')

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

  it('exports the Product Hunt URLs and badge alt text', () => {
    expect(PRODUCT_HUNT_URL).toBe('https://www.producthunt.com/products/zumibot')
    expect(PRODUCT_HUNT_BADGE_URL).toBe(
      'https://www.producthunt.com/products/zumibot?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-zumibot'
    )
    expect(PRODUCT_HUNT_BADGE_DARK).toBe(
      'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=dark&t=1796723148048'
    )
    expect(PRODUCT_HUNT_BADGE_LIGHT).toBe(
      'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=light&t=1796723159890'
    )
    expect(PRODUCT_HUNT_BADGE_ALT).toBe('ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt')
  })

  // The site's support chat (Website embed) loads its widget from, and talks only to, this ZumiBot server.
  const EMBED_SERVER = 'https://zumibot-server.mhdaljuboori.me'

  it('allows Product Hunt badge images and only the website embed server in vercel.json CSP', () => {
    const vercel = JSON.parse(readFileSync(join(siteDir, 'vercel.json'), 'utf8')) as {
      headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>
    }
    const rootRule = vercel.headers.find((h) => h.source === '/(.*)')
    const csp = rootRule?.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? ''
    expect(csp).toContain(`img-src 'self' data: https://api.producthunt.com ${EMBED_SERVER};`)
    expect(csp).toContain(`script-src 'self' ${EMBED_SERVER};`)
    expect(csp).toContain(`connect-src ${EMBED_SERVER};`)
  })
})
