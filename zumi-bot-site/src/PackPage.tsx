import { Bot } from './Bot.tsx'
import { SiteFooter, SiteHeader } from './Chrome.tsx'
import { CopyButton } from './CopyButton.tsx'
import { GALLERY_TEXT, formatSize, type GalleryPage } from './gallery.ts'
import { Glyph } from './Glyph.tsx'
import { countsLine } from './PackCard.tsx'
import { PackReviewView } from './PackReviewView.tsx'
import { PACKS_PATH } from './siteLinks.ts'

/** One pack's page: who made it, the download, the warning, and the full review the importer will show again. */
export function PackPage({ page }: { page: GalleryPage }) {
  const { card, review } = page
  return (
    <div className="root">
      <SiteHeader onHome={false} current={PACKS_PATH} />

      <main id="top">
        <section className="packs-hero" aria-labelledby="pack-h">
          <div className="wrap col-20">
            <a className="pp-back small-14" href={PACKS_PATH}>
              ← All packs
            </a>

            <div className="pp-head">
              <span className="tile pp-icon">
                <Bot shape={card.main.shape} color={card.main.color ?? undefined} size={44} />
              </span>
              <div className="col-4 grow">
                <h1 className="packs-h1 pp-title" id="pack-h">
                  {card.name}
                </h1>
                <span className="muted small-14">
                  by @{card.author} · added {card.added}
                </span>
              </div>
              <a className="btn pri h34 pp-download" href={`/packs/${card.slug}.zumipack`} download>
                <Glyph name="download" size={15} weight={2} />
                Download
              </a>
            </div>

            <p className="lede">{card.description}</p>

            <div className="row wrap-row gap-6">
              {card.tags.map((t) => (
                <span key={t} className="chip muted">
                  {t}
                </span>
              ))}
              <span className="muted small-13">{countsLine(card.counts)}</span>
            </div>

            <div className="pp-file small-13">
              <span className="muted">{formatSize(card.size)}</span>
              <span className="pp-sha">
                <span className="muted">SHA-256</span>
                <code id="pack-sha">{card.sha256}</code>
                <CopyButton text={card.sha256} label="SHA-256 of the pack file" target="pack-sha" />
              </span>
            </div>

            <p className="pp-warn" role="note">
              {GALLERY_TEXT.warning}
            </p>

            <ol className="packs-steps">
              {GALLERY_TEXT.importSteps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
            <p className="muted small-14">{GALLERY_TEXT.license}</p>
          </div>
        </section>

        <section className="scene pp-review-band">
          <div className="wrap">
            <PackReviewView review={review} />
          </div>
        </section>
      </main>

      <SiteFooter current={PACKS_PATH} />
    </div>
  )
}
