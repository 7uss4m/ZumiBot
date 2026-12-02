// Vite side of the pack gallery (build and dev server only, Node): the cards as a virtual module, and the per-pack zip and
// page files. Pack loading and validation live in galleryPack.ts; a bad pack throws from buildStart, so the build fails.
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'
import { sortCards, validSlug } from './gallery.ts'
import { loadGallery, type LoadedPack } from './galleryPack.ts'
import { packPageHtml, packUrl } from './packPageHtml.ts'
import { pageUrl } from './sitemap.ts'

const VIRTUAL = 'virtual:gallery-cards'
const RESOLVED = `\0${VIRTUAL}`
// Vite names the built template after its path under the site root.
const TEMPLATE_FILE = 'templates/pack.html'

const cardsModule = (packs: LoadedPack[]): string => `export default ${JSON.stringify(sortCards(packs.map((p) => p.card)))}`

// Dev server: edits under the gallery folder reload the page, and the next request loads the packs again.
function watchGallery(root: string, server: ViteDevServer, onChange: () => void): void {
  server.watcher.add(root)
  const changed = (file: string): void => {
    const rel = relative(root, file)
    if (rel.startsWith('..') || rel === '') return
    onChange()
    const mod = server.moduleGraph.getModuleById(RESOLVED)
    if (mod) server.moduleGraph.invalidateModule(mod)
    server.ws.send({ type: 'full-reload' })
  }
  server.watcher.on('add', changed).on('change', changed).on('unlink', changed)
}

/** `virtual:gallery-cards`: the sorted cards. Used by both build passes (the SSR pass renders /packs from it) and the dev server. */
export function galleryCardsPlugin(galleryRoot: string): Plugin {
  let packs: LoadedPack[] | undefined
  let build = false
  const load = (): LoadedPack[] => (packs ??= loadGallery(galleryRoot))
  return {
    name: 'zumibot-gallery-cards',
    configResolved(config) {
      build = config.command === 'build'
    },
    // A bad pack fails a build right here; the dev server reports it where the module loads instead of refusing to start.
    buildStart() {
      packs = undefined
      if (build) load()
    },
    resolveId: (id) => (id === VIRTUAL ? RESOLVED : null),
    load: (id) => (id === RESOLVED ? cardsModule(load()) : null),
    configureServer(server) {
      watchGallery(galleryRoot, server, () => (packs = undefined))
    }
  }
}

export interface GalleryPages extends Plugin {
  /** The public URL of every pack page; filled by buildStart, so read it from generateBundle or later. */
  urls(): string[]
}

/**
 * Client build: `packs/<slug>.zumipack` for each pack, and one `packs/<slug>.html` per pack from the built template
 * (templates/pack.html is an extra build input so Vite rewrites its script and icons; the template itself is not shipped).
 * Dev server: serves the same two routes.
 */
export function galleryPagesPlugin(galleryRoot: string): GalleryPages {
  let packs: LoadedPack[] = []
  let templatePath = ''
  let build = false
  const read = (): string => readFileSync(templatePath, 'utf8')
  return {
    name: 'zumibot-gallery-pages',
    configResolved(config) {
      templatePath = join(config.root, ...TEMPLATE_FILE.split('/'))
      build = config.command === 'build'
    },
    buildStart() {
      if (!build) return
      packs = loadGallery(galleryRoot)
      // The source template through pageUrl now, so a missing token or a bad og:url fails before any file is written.
      for (const p of packs) pageUrl(`packs/${p.card.slug}.html`, packPageHtml(read(), p))
    },
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        const template = bundle[TEMPLATE_FILE]
        if (!template || template.type !== 'asset')
          throw new Error(`the build has no ${TEMPLATE_FILE} (vite.config.ts input pack-template)`)
        const html = String(template.source)
        for (const p of packs) {
          this.emitFile({ type: 'asset', fileName: `packs/${p.card.slug}.zumipack`, source: p.zip })
          this.emitFile({ type: 'asset', fileName: `packs/${p.card.slug}.html`, source: packPageHtml(html, p) })
        }
        delete bundle[TEMPLATE_FILE]
      }
    },
    configureServer(server) {
      watchGallery(galleryRoot, server, () => undefined)
      server.middlewares.use((req, res, next) => {
        const m = /^\/packs\/([^/?#]+?)(\.zumipack)?(?:[?#].*)?$/.exec(req.url ?? '')
        if (!m || !validSlug(m[1]!) || req.method !== 'GET') return next()
        void (async () => {
          const pack = loadGallery(galleryRoot).find((p) => p.card.slug === m[1])
          if (!pack) return next()
          if (m[2]) {
            res.setHeader('Content-Type', 'application/zip')
            res.setHeader('Content-Disposition', 'attachment')
            res.end(pack.zip)
            return
          }
          res.setHeader('Content-Type', 'text/html')
          res.end(await server.transformIndexHtml(req.url ?? '', packPageHtml(read(), pack)))
        })().catch(next)
      })
    },
    urls: () => packs.map((p) => packUrl(p.card.slug))
  }
}
