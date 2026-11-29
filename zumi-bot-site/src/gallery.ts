// Browser-safe: the bundle and the prerender import this, so no node: modules and only type imports from @zumibot/shared
// (a runtime import of frontmatter would pull yaml into the bundle; agentLook lives in galleryAgent.ts for that reason).
import type { BotShape } from '@zumibot/shared/frontmatter'
import type { PackReview } from '@zumibot/shared/agentPackReview'
import type { AgentColor } from './showcase.ts'

export const GALLERY_TAGS = ['coding', 'review', 'writing', 'research', 'automation', 'ops', 'data', 'personal'] as const
export type GalleryTag = (typeof GALLERY_TAGS)[number]

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SLUG_MAX = 60
export function validSlug(s: string): boolean {
  return s.length <= SLUG_MAX && SLUG_RE.test(s)
}

const AUTHOR_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const META_KEYS = ['author', 'tags', 'added']

export interface GalleryMeta {
  author: string
  tags: GalleryTag[]
  added: string
}

// Round trip through Date so 2026-02-30 is refused instead of rolling into March.
function realDate(s: string): boolean {
  const m = DATE_RE.exec(s)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === s
}

export function parseGalleryMeta(v: unknown): GalleryMeta | { error: string } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return { error: 'gallery.json must be an object' }
  const o = v as Record<string, unknown>
  const extra = Object.keys(o).find((k) => !META_KEYS.includes(k))
  if (extra) return { error: `gallery.json has an unknown key "${extra}"` }
  if (typeof o.author !== 'string' || !AUTHOR_RE.test(o.author)) return { error: 'author must be a GitHub handle' }
  const tags = o.tags
  if (!Array.isArray(tags) || tags.length < 1 || tags.length > 3) return { error: 'tags must list 1 to 3 tags' }
  for (const t of tags) {
    if (typeof t !== 'string' || !(GALLERY_TAGS as readonly string[]).includes(t)) {
      return { error: `unknown tag "${String(t)}" (use ${GALLERY_TAGS.join(', ')})` }
    }
  }
  if (new Set(tags).size !== tags.length) return { error: 'tags must not repeat' }
  if (typeof o.added !== 'string' || !realDate(o.added)) return { error: 'added must be a real date as YYYY-MM-DD' }
  return { author: o.author, tags: tags as GalleryTag[], added: o.added }
}

export interface GalleryAgent {
  name: string
  shape: BotShape
  color: AgentColor | null
}

export interface GalleryCard {
  slug: string
  name: string
  description: string
  main: GalleryAgent
  others: GalleryAgent[]
  counts: { agents: number; skills: number; workflows: number; routines: number }
  author: string
  tags: GalleryTag[]
  added: string
  size: number
  sha256: string
}

export interface GalleryPage {
  card: GalleryCard
  review: PackReview
}

export function matchesCard(card: GalleryCard, query: string, tag: GalleryTag | null): boolean {
  if (tag && !card.tags.includes(tag)) return false
  const q = query.trim().toLowerCase()
  if (q === '') return true
  const hay = [card.name, card.description, card.main.name, ...card.others.map((a) => a.name), card.author, ...card.tags]
  return hay.some((s) => s.toLowerCase().includes(q))
}

/** The /packs empty state: an invitation only when the gallery itself is empty, else the search came up with nothing. */
export function noPacksText(total: number): string {
  return total === 0 ? 'No packs yet. Be the first to share one.' : 'No packs match your search.'
}

// Code-unit compares, no locale: Node's prerender and the visitor's browser must order cards the same way or hydration breaks.
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export function sortCards(cards: GalleryCard[]): GalleryCard[] {
  return [...cards].sort((a, b) => cmp(b.added, a.added) || cmp(a.name, b.name) || cmp(a.slug, b.slug))
}

/** The page's JSON data block; null when it is not JSON or has no card. */
export function readPackData(text: string): GalleryPage | null {
  try {
    const v = JSON.parse(text) as { card?: { slug?: unknown }; review?: unknown } | null
    // A bad review would crash hydration; null shows the "could not be shown" page instead.
    if (!v || typeof v.card?.slug !== 'string') return null
    if (typeof v.review !== 'object' || v.review === null || Array.isArray(v.review)) return null
    return v as unknown as GalleryPage
  } catch {
    return null
  }
}

const UNITS = ['B', 'KB', 'MB', 'GB']

/** "4.2 KB". Plain arithmetic, no `toLocaleString`: the build's Node and the visitor's browser must print the same text. */
export function formatSize(bytes: number): string {
  let n = bytes
  let u = 0
  while (n >= 1024 && u < UNITS.length - 1) {
    n /= 1024
    u++
  }
  return u === 0 ? `${bytes} B` : `${n.toFixed(1)} ${UNITS[u]}`
}

/** Whether /packs shows how to submit a pack. Off until the gallery opens to pull requests; the steps stay in the code. */
export const SUBMISSIONS_OPEN = false

export const GALLERY_TEXT = {
  comingSoon: 'Coming soon',
  warning:
    'Community pack. ZumiBot checked its format, not its intent. Read what it does below; the app shows the same review again before installing.',
  license: "Packs are shared under ZumiBot's license (MIT + Commons Clause). Opening a pull request means you agree to it.",
  importSteps: [
    'Download the .zumipack file.',
    'In ZumiBot, open New → Import agent pack… and pick the file.',
    'Read the review, make your picks, then Install.'
  ]
}
