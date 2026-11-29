import { useState } from 'react'
import cards from 'virtual:gallery-cards'
import { SiteFooter, SiteHeader } from './Chrome.tsx'
import { GALLERY_TAGS, GALLERY_TEXT, SUBMISSIONS_OPEN, matchesCard, noPacksText, type GalleryCard, type GalleryTag } from './gallery.ts'
import { PackCard } from './PackCard.tsx'
import { PacksComingSoon } from './PacksComingSoon.tsx'
import { GITHUB_URL, PACKS_PATH } from './siteLinks.ts'

export function PacksPage() {
  return <PacksView cards={cards} />
}

/** The page for a given card list, so tests can render the grid without packs in the gallery folder. */
export function PacksView({ cards, submissions = SUBMISSIONS_OPEN }: { cards: readonly GalleryCard[]; submissions?: boolean }) {
  return (
    <div className="root">
      <SiteHeader onHome={false} current={PACKS_PATH} />

      <main id="top">
        {/* An empty gallery is not a dead end: it shows what is coming instead of a search with nothing to find. */}
        {cards.length === 0 ? <PacksComingSoon /> : <PackGrid cards={cards} />}
        {submissions && <ShareSteps />}
      </main>

      <SiteFooter current={PACKS_PATH} />
    </div>
  )
}

function PackGrid({ cards }: { cards: readonly GalleryCard[] }) {
  // Both start empty, so the prerender (every card) is the browser's first render too.
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState<GalleryTag | null>(null)
  const shown = cards.filter((c) => matchesCard(c, query, tag))

  return (
    <section className="packs-hero" aria-labelledby="packs-h">
      <div className="wrap col-20">
        <div className="col-10">
          <h1 className="packs-h1" id="packs-h">
            Agent packs
          </h1>
          <p className="lede">
            Ready agents with their skills, workflows and routines. Download, then New → Import agent pack… in ZumiBot. You review
            everything before it installs.
          </p>
        </div>

        <div className="packs-filter">
          <input
            type="search"
            className="text-input packs-search"
            placeholder="Search packs"
            aria-label="Search packs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="row wrap-row gap-6" role="group" aria-label="Filter by tag">
            {GALLERY_TAGS.map((t) => (
              <button
                key={t}
                type="button"
                className={tag === t ? 'chip h28 sel' : 'chip h28'}
                aria-pressed={tag === t}
                onClick={() => setTag(tag === t ? null : t)}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {shown.length > 0 ? (
          <div className="pack-grid">
            {shown.map((c) => (
              <PackCard key={c.slug} card={c} />
            ))}
          </div>
        ) : (
          <p className="packs-empty muted" role="status">
            {noPacksText(cards.length)}
          </p>
        )}
      </div>
    </section>
  )
}

function ShareSteps() {
  return (
    <section className="scene packs-share" aria-labelledby="share-h">
      <div className="wrap col-16">
        <h2 className="packs-h2" id="share-h">
          Share yours
        </h2>
        <ol className="packs-steps">
          <li>Export your agent pack from Agent Studio.</li>
          <li>
            Unzip it into <code>zumi-bot-gallery/packs/&lt;slug&gt;/pack/</code>.
          </li>
          <li>
            Add a <code>gallery.json</code> next to it with your GitHub handle, one to three tags and the date.
          </li>
          <li>
            Open a pull request on{' '}
            <a href={GITHUB_URL} rel="noopener noreferrer">
              the ZumiBot repository
            </a>
            . Nothing goes live until it is checked and merged.
          </li>
        </ol>
        <p className="muted small-14">{GALLERY_TEXT.license}</p>
      </div>
    </section>
  )
}
