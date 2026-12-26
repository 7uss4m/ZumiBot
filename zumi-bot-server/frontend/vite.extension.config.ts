import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build, defineConfig } from 'vite'
import { WEB_PICK_BUILD_FILE, WEB_PICK_ZIP } from '../shared/src/webPick.ts'
import { zipStore } from './src/state/xlsx.ts'

// A fifth build: the Chrome extension, unpacked in dist-extension/ and zipped beside the web app for Settings' Download link.
const root = dirname(fileURLToPath(import.meta.url))
const out = join(root, 'dist-extension')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }

function files(dir: string, under = ''): Record<string, Uint8Array> {
  const all: Record<string, Uint8Array> = {}
  for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isDirectory()) Object.assign(all, files(join(dir, e.name), `${under}${e.name}/`))
    else all[under + e.name] = readFileSync(join(dir, e.name))
  }
  return all
}

/** Of the contents alone, so a release that leaves the extension as it was asks nobody to download it again. */
function hashOf(all: Record<string, Uint8Array>): string {
  const h = createHash('sha256')
  for (const [name, bytes] of Object.entries(all)) h.update(`${name}\0${bytes.length}\0`).update(bytes)
  return h.digest('hex').slice(0, 12)
}

function pack() {
  return {
    name: 'zumibot-extension-pack',
    async closeBundle() {
      // An injected file must be one classic script, so each is built on its own.
      for (const file of ['pick', 'tab'])
        await build({
          configFile: false,
          root,
          publicDir: false,
          logLevel: 'warn',
          build: {
            outDir: out,
            emptyOutDir: false,
            lib: { entry: join(root, `src/extension/${file}.ts`), name: `zumibot_${file}`, formats: ['iife'], fileName: () => `${file}.js` }
          }
        })
      for (const icon of ['icon-192.png', 'icon-512.png']) writeFileSync(join(out, icon), readFileSync(join(root, 'public', icon)))
      // Hashed with the source manifest, before the version goes in.
      const source = readFileSync(join(root, 'src/extension/manifest.json'))
      const label = `${version} (${hashOf({ ...files(out), 'manifest.json': source })})`
      const manifest = JSON.parse(source.toString('utf8')) as Record<string, unknown>
      writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...manifest, version, version_name: label }, null, 2))
      const entries = Object.entries(files(out)).map(([name, bytes]) => [`zumibot-chrome-extension/${name}`, bytes])
      mkdirSync(join(root, 'dist'), { recursive: true })
      writeFileSync(join(root, 'dist', WEB_PICK_ZIP), zipStore(Object.fromEntries(entries) as Record<string, Uint8Array>))
      writeFileSync(join(root, 'dist', WEB_PICK_BUILD_FILE), JSON.stringify({ build: label }))
    }
  }
}

export default defineConfig({
  root: join(root, 'src/extension'),
  base: './',
  publicDir: false,
  plugins: [react(), pack()],
  build: {
    outDir: out,
    emptyOutDir: true,
    modulePreload: false,
    rolldownOptions: {
      input: { panel: join(root, 'src/extension/panel.html'), background: join(root, 'src/extension/background.ts') },
      output: { entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js', assetFileNames: '[name][extname]' }
    }
  }
})
