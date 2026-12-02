import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readPackData } from '../src/gallery.ts'
import { galleryCardsPlugin, galleryPagesPlugin } from '../src/galleryPlugin.ts'
import { packDataOf, packUrl } from '../src/packPageHtml.ts'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const template = readFileSync(join(site, 'templates', 'pack.html'), 'utf8')

// The smallest valid pack: one agent. galleryPack.test.ts has the full fixtures; this only needs a loadable folder.
function put(root: string, slug: string, added = '2026-11-29'): void {
  const dir = join(root, 'packs', slug)
  mkdirSync(join(dir, 'pack', 'agents'), { recursive: true })
  writeFileSync(join(dir, 'gallery.json'), JSON.stringify({ author: 'alice', tags: ['coding'], added }))
  writeFileSync(
    join(dir, 'pack', 'manifest.json'),
    JSON.stringify({
      format: 'zumibot-pack',
      version: 1,
      name: slug,
      description: `The ${slug} pack`,
      createdWith: '0.2.0',
      createdAt: '2026-11-29T00:00:00.000Z',
      main: 'helper',
      agents: [{ name: 'helper', file: 'agents/helper.md' }],
      skills: [],
      workflows: [],
      routines: [],
      folders: [],
      keys: [],
      httpKeys: [],
      chats: [],
      emailAccounts: [],
      droppedFilters: []
    })
  )
  writeFileSync(
    join(dir, 'pack', 'agents', 'helper.md'),
    '---\nname: helper\ndescription: Helps out\nicon: cat\ncolor: red\n---\nBe helpful.\n'
  )
}

// Vite hooks are a function or { handler }; the plugins under test use both.
const fn = <T>(hook: unknown): T => ((hook as { handler?: unknown }).handler ?? hook) as T
type Hook = (this: unknown, ...a: unknown[]) => unknown

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gallery-plugin-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const resolved = { root: site, command: 'build' }

describe('galleryCardsPlugin', () => {
  it('serves the cards, newest first, as the default export of its virtual module', async () => {
    put(root, 'older', '2026-01-01')
    put(root, 'newer', '2026-06-01')
    const plugin = galleryCardsPlugin(root)
    fn<Hook>(plugin.configResolved)(resolved)
    fn<Hook>(plugin.buildStart)()
    const id = fn<Hook>(plugin.resolveId)('virtual:gallery-cards') as string
    expect(id).toBe('\0virtual:gallery-cards')
    expect(fn<Hook>(plugin.resolveId)('other')).toBeNull()
    const code = fn<Hook>(plugin.load)(id) as string
    const cards = (await import(`data:text/javascript,${encodeURIComponent(code)}`)).default as { slug: string }[]
    expect(cards.map((c) => c.slug)).toEqual(['newer', 'older'])
  })

  it('has no cards without a gallery folder', () => {
    const plugin = galleryCardsPlugin(join(root, 'missing'))
    fn<Hook>(plugin.configResolved)(resolved)
    fn<Hook>(plugin.buildStart)()
    expect(fn<Hook>(plugin.load)('\0virtual:gallery-cards')).toBe('export default []')
  })

  it('fails the build on a bad pack', () => {
    mkdirSync(join(root, 'packs', 'broken'), { recursive: true })
    const plugin = galleryCardsPlugin(root)
    fn<Hook>(plugin.configResolved)(resolved)
    expect(() => fn<Hook>(plugin.buildStart)()).toThrow('broken:')
  })
})

describe('galleryPagesPlugin', () => {
  function run(
    plugin = galleryPagesPlugin(root),
    bundle: Record<string, unknown> = { 'templates/pack.html': { type: 'asset', source: template } }
  ) {
    const emitted: { fileName: string; source: string | Uint8Array }[] = []
    fn<Hook>(plugin.configResolved)(resolved)
    fn<Hook>(plugin.buildStart).call({})
    fn<Hook>(plugin.generateBundle).call(
      { emitFile: (f: { fileName: string; source: string | Uint8Array }) => emitted.push(f) },
      {},
      bundle
    )
    return { emitted, bundle }
  }

  it('emits a zip and a page per pack, and drops the template', () => {
    put(root, 'alpha')
    put(root, 'beta')
    const plugin = galleryPagesPlugin(root)
    const { emitted, bundle } = run(plugin)
    expect(emitted.map((f) => f.fileName).sort()).toEqual([
      'packs/alpha.html',
      'packs/alpha.zumipack',
      'packs/beta.html',
      'packs/beta.zumipack'
    ])
    expect(bundle).not.toHaveProperty(['templates/pack.html'])
    const html = String(emitted.find((f) => f.fileName === 'packs/beta.html')!.source)
    expect(readPackData(packDataOf(html)!)?.card.slug).toBe('beta')
    expect(html).toContain(`<link rel="canonical" href="${packUrl('beta')}" />`)
    expect(
      Buffer.from(emitted.find((f) => f.fileName === 'packs/beta.zumipack')!.source as Uint8Array)
        .subarray(0, 2)
        .toString()
    ).toBe('PK')
    expect(plugin.urls().sort()).toEqual([packUrl('alpha'), packUrl('beta')])
  })

  it('emits nothing for an empty gallery but still drops the template', () => {
    const { emitted, bundle } = run(galleryPagesPlugin(join(root, 'missing')))
    expect(emitted).toEqual([])
    expect(Object.keys(bundle)).toEqual([])
  })

  it('fails when the build has no template', () => {
    expect(() => run(galleryPagesPlugin(root), {})).toThrow('templates/pack.html')
  })

  it('fails the build on a bad pack', () => {
    mkdirSync(join(root, 'packs', 'broken'), { recursive: true })
    expect(() => run(galleryPagesPlugin(root))).toThrow('broken:')
  })

  describe('dev server', () => {
    function serve() {
      put(root, 'alpha')
      const plugin = galleryPagesPlugin(root)
      fn<Hook>(plugin.configResolved)({ root: site, command: 'serve' })
      let mw!: (req: unknown, res: unknown, next: (e?: unknown) => void) => void
      fn<Hook>(plugin.configureServer)({
        watcher: { add: vi.fn(), on: vi.fn().mockReturnThis() },
        middlewares: { use: (f: typeof mw) => (mw = f) },
        transformIndexHtml: async (_url: string, html: string) => `${html}<!--transformed-->`
      })
      const call = async (url: string) => {
        const headers: Record<string, string> = {}
        let body: unknown
        const next = vi.fn()
        await new Promise<void>((done) => {
          mw(
            { url, method: 'GET' },
            {
              setHeader: (k: string, v: string) => (headers[k] = v),
              end: (b: unknown) => {
                body = b
                done()
              }
            },
            (e) => {
              next(e)
              done()
            }
          )
        })
        return { headers, body, next }
      }
      return call
    }

    it('serves the page through transformIndexHtml and the zip as an attachment', async () => {
      const call = serve()
      const page = await call('/packs/alpha')
      expect(String(page.body)).toContain('<!--transformed-->')
      expect(readPackData(packDataOf(String(page.body))!)?.card.slug).toBe('alpha')
      const zip = await call('/packs/alpha.zumipack?x=1')
      expect(zip.headers['Content-Type']).toBe('application/zip')
      expect(zip.headers['Content-Disposition']).toBe('attachment')
      expect(
        Buffer.from(zip.body as Uint8Array)
          .subarray(0, 2)
          .toString()
      ).toBe('PK')
    })

    it('leaves other URLs and unknown packs to the dev server', async () => {
      const call = serve()
      for (const url of ['/', '/packs', '/packs/none', '/packs/..%2fx', '/packs/Bad_Slug'])
        expect((await call(url)).next).toHaveBeenCalledWith(undefined)
    })
  })
})
