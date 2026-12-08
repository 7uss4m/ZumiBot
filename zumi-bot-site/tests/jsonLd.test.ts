import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { releaseVersion, softwareApplication, withJsonLd } from '../src/jsonLd.ts'
import { SITE } from '../src/serverInstall.ts'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(join(site, 'index.html'), 'utf8')
const blocks = (html: string): string[] => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1])

describe('withJsonLd', () => {
  it('adds one SoftwareApplication block to the home page head, as valid JSON with the page description', () => {
    const html = withJsonLd(index, null)
    const found = blocks(html)
    expect(found).toHaveLength(1)
    expect(html.indexOf(found[0])).toBeLessThan(html.indexOf('</head>'))
    const data = JSON.parse(found[0]) as Record<string, unknown>
    const description = /<meta\s+name="description"\s+content="([^"]*)"/.exec(index)?.[1]
    expect(data).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'ZumiBot',
      url: `${SITE}/`,
      description,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'macOS, Windows, Linux',
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }
    })
    expect(data).not.toHaveProperty('softwareVersion')
  })

  it('names the release version when there is one', () => {
    expect(JSON.parse(blocks(withJsonLd(index, '0.2.0'))[0])).toMatchObject({ softwareVersion: '0.2.0' })
  })

  it('escapes < so no text closes the script early', () => {
    const page = '<head><meta name="description" content="a &lt;/script&gt; b" /></head>'
    const html = withJsonLd(page, null)
    expect(html.match(/<\/script>/g)).toHaveLength(1)
    expect((JSON.parse(blocks(html)[0]) as { description: string }).description).toBe('a </script> b')
  })

  it('fails a page with no description or no single </head>', () => {
    expect(() => withJsonLd('<head></head>', null)).toThrow('no meta description')
    expect(() => withJsonLd('<meta name="description" content="x" />', null)).toThrow('exactly one </head>')
  })
})

describe('releaseVersion', () => {
  it('reads a plain x.y.z from release.json, else null', () => {
    expect(releaseVersion('{"version":"0.2.0","publishedAt":"","notes":""}')).toBe('0.2.0')
    expect(releaseVersion('null')).toBeNull()
    expect(releaseVersion(null)).toBeNull()
    expect(releaseVersion('{"version":"v0.2"}')).toBeNull()
  })
})

describe('softwareApplication', () => {
  it('links only to this site, the docs, the repo home page, and Product Hunt', () => {
    const app = softwareApplication('x', null)
    const urls = JSON.stringify(app).match(/https?:\/\/[^"]+/g) ?? []
    for (const u of urls)
      expect(u).toMatch(
        /^(https:\/\/zumibot\.run\/|https:\/\/docs\.zumibot\.run$|https:\/\/github\.com\/MhdAljuboori\/ZumiBot$|https:\/\/www\.producthunt\.com\/products\/zumibot$|https:\/\/schema\.org$)/
      )
  })

  it('includes the Product Hunt page in sameAs', () => {
    const app = softwareApplication('x', null)
    expect(app.sameAs).toContain('https://www.producthunt.com/products/zumibot')
    expect(app.sameAs).toContain('https://github.com/MhdAljuboori/ZumiBot')
  })
})
