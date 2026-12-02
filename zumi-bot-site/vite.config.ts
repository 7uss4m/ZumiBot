import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { releaseVersion, withJsonLd } from './src/jsonLd.ts'
import { galleryCardsPlugin, galleryPagesPlugin } from './src/galleryPlugin.ts'
import { pageUrl, sitemapXml } from './src/sitemap.ts'

const root = fileURLToPath(new URL('.', import.meta.url))

// Every root *.html is a page (vercel.json's cleanUrls drops the .html), so a new page needs no entry here. The home
// page keeps the input name `main`, which names its chunks.
const pages = readdirSync(root)
  .filter((f) => f.endsWith('.html'))
  .sort()
const input = {
  ...Object.fromEntries(pages.map((f) => [f === 'index.html' ? 'main' : f.slice(0, -'.html'.length), join(root, f)])),
  // Not a page: the pack pages' template, built so Vite rewrites its script and icons; galleryPagesPlugin turns it into
  // dist/packs/<slug>.html and drops it. It lives outside the root so the sitemap and prerender never see it.
  'pack-template': join(root, 'templates', 'pack.html')
}
const galleryRoot = join(root, '..', 'zumi-bot-gallery')

// sitemap.xml lists the same pages by their og:url; a page without one, or with a canonical that differs, fails the build.
// `extra` are the generated pages' URLs (the pack pages), known once the gallery plugin's buildStart has run.
const sitemap = (extra: () => string[]): Plugin => ({
  name: 'zumibot-sitemap',
  apply: 'build',
  generateBundle() {
    const urls = [...pages.map((f) => pageUrl(f, readFileSync(join(root, f), 'utf8'))), ...extra()]
    this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: sitemapXml(urls) })
  }
})

// The home page's structured data, with the version from release.json (the prebuild writes it; absent in a fresh checkout).
const structuredData = (): Plugin => ({
  name: 'zumibot-json-ld',
  apply: 'build',
  transformIndexHtml(html, ctx) {
    if (basename(ctx.filename) !== 'index.html') return html
    const release = join(root, 'src', 'release.json')
    return withJsonLd(html, releaseVersion(existsSync(release) ? readFileSync(release, 'utf8') : null))
  }
})

// The live CSP from vercel.json, so `vite preview` blocks what production would (an inline script, say).
const csp = (
  JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')) as { headers: { headers: { key: string; value: string }[] }[] }
).headers
  .flatMap((h) => h.headers)
  .find((h) => h.key === 'Content-Security-Policy')?.value

// `vite build --ssr src/prerender.tsx` is the build's second pass (package.json `build`, scripts/prerender.mjs): it only
// renders the pages, so it needs no sitemap or structured data, and public/ holds the release files, far too big to copy a second time.
export default defineConfig(({ isSsrBuild }) => {
  const gallery = galleryPagesPlugin(galleryRoot)
  return {
    // /packs is rendered from the cards in the SSR pass too, so that pass gets the virtual module but no pack files.
    plugins: isSsrBuild
      ? [react(), galleryCardsPlugin(galleryRoot)]
      : [react(), galleryCardsPlugin(galleryRoot), gallery, sitemap(() => gallery.urls()), structuredData()],
    build: isSsrBuild ? { copyPublicDir: false } : { rolldownOptions: { input } },
    preview: { headers: csp ? { 'Content-Security-Policy': csp } : {} }
  }
})
