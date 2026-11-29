// Entry of every /packs/<slug> page. The page model sits in the page's own `#pack-data` block (templates/pack.html), so one
// bundle serves all packs; the build prerenders the same model into the root (scripts/prerender.mjs).
// Bundled like the home page's: the CSP (vercel.json) allows fonts from this site only.
import '@fontsource-variable/bricolage-grotesque/opsz.css'
import { SiteFooter, SiteHeader } from './Chrome.tsx'
import { readPackData } from './gallery.ts'
import { mount } from './mount.ts'
import { PackPage } from './PackPage.tsx'
import { PACKS_PATH } from './siteLinks.ts'
import './styles.css'

// Read once, outside the component: the DOM never changes between the first render and hydration.
const page = readPackData(document.getElementById('pack-data')?.textContent ?? '')

function PackMissing() {
  return (
    <div className="root">
      <SiteHeader onHome={false} current={PACKS_PATH} />
      <main id="top">
        <section className="packs-hero">
          <div className="wrap col-16">
            <h1 className="packs-h1">This pack could not be shown.</h1>
            <p>
              <a href={PACKS_PATH}>Back to all packs</a>
            </p>
          </div>
        </section>
      </main>
      <SiteFooter current={PACKS_PATH} />
    </div>
  )
}

mount(() => (page ? <PackPage page={page} /> : <PackMissing />))
