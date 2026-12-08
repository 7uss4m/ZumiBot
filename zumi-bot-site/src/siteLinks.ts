// Links every page of the site shares: the header and footer render them on the home page and on /sponsor.

/** The user docs, a separate site (zumi-bot-docs). */
export const DOCS_URL = 'https://docs.zumibot.run'
/** Its home page only: the site never links into the source or the releases. The docs site's header carries both too. */
export const GITHUB_URL = 'https://github.com/MhdAljuboori/ZumiBot'
/** Product Hunt product page and official featured badge assets. */
export const PRODUCT_HUNT_URL = 'https://www.producthunt.com/products/zumibot'
export const PRODUCT_HUNT_BADGE_URL =
  'https://www.producthunt.com/products/zumibot?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-zumibot'
export const PRODUCT_HUNT_BADGE_DARK =
  'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=dark&t=1796723148048'
export const PRODUCT_HUNT_BADGE_LIGHT =
  'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=light&t=1796723159890'
export const PRODUCT_HUNT_BADGE_ALT = 'ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt'
export const CONTACT_EMAIL = 'contact@zumibot.run'
/** This site's own page (sponsor.html; vercel.json's cleanUrls serves it without the extension). */
export const SPONSOR_PATH = '/sponsor'
/** The agent pack gallery (packs.html); each pack has its own page at /packs/<slug>. */
export const PACKS_PATH = '/packs'

export interface SiteLink {
  href: string
  label: string
}

export const NAV: readonly SiteLink[] = [
  { href: '#chat', label: 'Chat' },
  { href: '#room', label: 'Rooms' },
  { href: '#control', label: 'Control' },
  { href: '#automation', label: 'Automation' },
  { href: '#download', label: 'Download' }
]

/** The header's links: the home page's sections, then the gallery, a page of its own (a path, not an anchor). */
export const HEADER_LINKS: readonly SiteLink[] = [...NAV, { href: PACKS_PATH, label: 'Packs' }]

/** The section links are anchors on the home page; from any other page they go through `/`. */
export function linkFor(href: string, onHome: boolean): string {
  return !onHome && href.startsWith('#') ? `/${href}` : href
}
