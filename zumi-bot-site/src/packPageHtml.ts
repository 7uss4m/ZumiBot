// Pure parts of the pack pages: fills templates/pack.html for one pack. Browser-safe imports only (types), so tests and the
// build plugin share it.
import type { GalleryPage } from './gallery.ts'
import { SITE } from './serverInstall.ts'

export const PACK_TOKENS = { title: '__PACK_TITLE__', description: '__PACK_DESCRIPTION__', url: '__PACK_URL__', data: '__PACK_DATA__' }

export const packUrl = (slug: string): string => `${SITE}/packs/${slug}`

const DATA_BLOCK = /<script type="application\/json" id="pack-data">([\s\S]*?)<\/script>/

/** The text of the page's `#pack-data` block (what `readPackData` parses); null when the page has none. */
export function packDataOf(html: string): string | null {
  return DATA_BLOCK.exec(html)?.[1] ?? null
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

// `<` and `>` end a script early, `&` can start an entity in some parsers, and U+2028/2029 broke JSON-in-JS before ES2019;
// \uXXXX keeps the text valid JSON, so JSON.parse reads back exactly the input.
const escapeJson = (s: string): string =>
  s.replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

/**
 * The pack's page: the template with its tokens replaced. One pass over the template, so a token-like string inside a
 * pack's own text is never substituted again. Only `card` and `review` go into the data: callers pass a LoadedPack, whose zip must not. Throws, failing the build, when the template lacks a token.
 */
export function packPageHtml(template: string, page: GalleryPage): string {
  for (const token of Object.values(PACK_TOKENS)) {
    if (!template.includes(token)) throw new Error(`templates/pack.html has no ${token}`)
  }
  const values: Record<string, string> = {
    [PACK_TOKENS.title]: escapeHtml(page.card.name),
    [PACK_TOKENS.description]: escapeHtml(page.card.description),
    [PACK_TOKENS.url]: packUrl(page.card.slug),
    [PACK_TOKENS.data]: escapeJson(JSON.stringify({ card: page.card, review: page.review }))
  }
  return template.replace(/__PACK_(?:TITLE|DESCRIPTION|URL|DATA)__/g, (t) => values[t] ?? t)
}
