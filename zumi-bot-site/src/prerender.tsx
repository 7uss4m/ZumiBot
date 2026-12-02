// Entry of the build's server-side pass (package.json `build`), run by scripts/prerender.mjs. Server code only: it is
// never part of a browser bundle, so it alone may list every page.
import type { ComponentType } from 'react'
import { renderToString } from 'react-dom/server'
import { App } from './App.tsx'
import { readPackData, type GalleryPage } from './gallery.ts'
import { packDataOf } from './packPageHtml.ts'
import { PackPage } from './PackPage.tsx'
import { PacksPage } from './PacksPage.tsx'
import { pageTree } from './pageTree.tsx'
import { fillRoot } from './prerenderHtml.ts'
import { SponsorPage } from './SponsorPage.tsx'

export { fillRoot } from './prerenderHtml.ts'

// Every root *.html page and the component its entry mounts (main.tsx, sponsorMain.tsx, packsMain.tsx). tests/prerender.test.ts
// fails when a page is missing here.
export const PAGES: Readonly<Record<string, ComponentType>> = {
  'index.html': App,
  'packs.html': PacksPage,
  'sponsor.html': SponsorPage
}

/** A page's body HTML, as its entry hydrates it. Browser-only values (system, theme) start neutral, see useVisitor. */
export function renderPage(file: string): string {
  const Page = PAGES[file]
  if (!Page) throw new Error(`${file}: no component in PAGES (src/prerender.tsx)`)
  return renderToString(pageTree(Page))
}

/** A pack page's body HTML (dist/packs/<slug>.html), from the page model its `#pack-data` block holds. */
export function renderPackPage(page: GalleryPage): string {
  return renderToString(pageTree(() => <PackPage page={page} />))
}

/**
 * A built pack page (dist/packs/<file>) with its body rendered from its own `#pack-data`. Throws, failing the build, when
 * the data is missing, unreadable or has no review: an empty root would ship a page crawlers and noscript visitors read as blank.
 */
export function fillPackPage(file: string, html: string): string {
  const data = readPackData(packDataOf(html) ?? '')
  if (!data) throw new Error(`prerender: packs/${file} has no readable #pack-data`)
  if (typeof data.review !== 'object' || data.review === null || Array.isArray(data.review))
    throw new Error(`prerender: packs/${file} has no review in #pack-data`)
  return fillRoot(`packs/${file}`, html, renderPackPage(data))
}
