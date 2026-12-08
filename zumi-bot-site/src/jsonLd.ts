// The home page's structured data for search engines (schema.org SoftwareApplication), written into its head at build
// time by vite.config.ts so it can carry the release version. An application/ld+json script is a data block the
// browser never runs, so the CSP's script-src does not apply to it. Pure, so tests/jsonLd.test.ts can check it.
import { PLATFORM_NAME } from './downloads.ts'
import { SITE } from './serverInstall.ts'
import { DOCS_URL, GITHUB_URL, PRODUCT_HUNT_URL } from './siteLinks.ts'

const DESCRIPTION = /<meta\s+name="description"\s+content="([^"]*)"/

const unescapeAttr = (s: string): string =>
  s.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')

/** The SoftwareApplication record. The description is the page's own, so search engines read one wording. */
export function softwareApplication(description: string, version: string | null): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'ZumiBot',
    url: `${SITE}/`,
    description,
    applicationCategory: 'DeveloperApplication',
    // The systems the download scene offers installers for; a server runs on Linux, and on a Mac through Docker.
    operatingSystem: Object.values(PLATFORM_NAME).join(', '),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    ...(version ? { softwareVersion: version } : {}),
    // The site links only to the repo's home page, never to a file in it, so the license points there.
    license: { '@type': 'CreativeWork', name: 'MIT License with the Commons Clause', url: GITHUB_URL },
    image: `${SITE}/og-image.png`,
    softwareHelp: { '@type': 'CreativeWork', url: DOCS_URL },
    sameAs: [GITHUB_URL, PRODUCT_HUNT_URL]
  }
}

/**
 * The page with its structured data before `</head>`. Throws, failing the build, when the page has no meta description
 * or no single `</head>`. `<` is escaped so no text can close the script element early.
 */
export function withJsonLd(html: string, version: string | null): string {
  const raw = DESCRIPTION.exec(html)?.[1]
  if (!raw) throw new Error('index.html: no meta description for the structured data')
  const at = html.indexOf('</head>')
  if (at < 0 || html.includes('</head>', at + 1)) throw new Error('index.html: needs exactly one </head>')
  const json = JSON.stringify(softwareApplication(unescapeAttr(raw), version)).replaceAll('<', '\\u003c')
  return `${html.slice(0, at)}  <script type="application/ld+json">${json}</script>\n  ${html.slice(at)}`
}

/** The version in release.json's text (written by the prebuild), or null when there is no release yet. */
export function releaseVersion(text: string | null): string | null {
  if (text === null) return null
  const v = (JSON.parse(text) as { version?: unknown } | null)?.version
  return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : null
}
