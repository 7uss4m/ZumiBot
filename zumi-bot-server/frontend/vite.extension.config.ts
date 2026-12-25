import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { build, defineConfig } from 'vite'
import { WEB_PICK_ZIP } from '../shared/src/webPick.ts'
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

function pack() {
  return {
    name: 'zumibot-extension-pack',
    async closeBundle() {
      // An injected file must be one classic script, so it is built on its own.
      await build({
        configFile: false,
        root,
        publicDir: false,
        logLevel: 'warn',
        build: {
          outDir: out,
          emptyOutDir: false,
          lib: { entry: join(root, 'src/extension/pick.ts'), name: 'zumibotPickFile', formats: ['iife'], fileName: () => 'pick.js' }
        }
      })
      const manifest = JSON.parse(readFileSync(join(root, 'src/extension/manifest.json'), 'utf8')) as Record<string, unknown>
      writeFileSync(join(out, 'manifest.json'), JSON.stringify({ ...manifest, version }, null, 2))
      for (const icon of ['icon-192.png', 'icon-512.png']) writeFileSync(join(out, icon), readFileSync(join(root, 'public', icon)))
      const entries = Object.entries(files(out)).map(([name, bytes]) => [`zumibot-chrome-extension/${name}`, bytes])
      mkdirSync(join(root, 'dist'), { recursive: true })
      writeFileSync(join(root, 'dist', WEB_PICK_ZIP), zipStore(Object.fromEntries(entries) as Record<string, Uint8Array>))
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
