import { chmodSync, cpSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { defineConfig } from 'vite'

const root = dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }

// node-pty picks its .node file by a computed require path, so it cannot be bundled; it travels as files instead. Only
// what runs: package.json, lib/ without tests and maps, the binary built on this machine (build/Release: Linux builds from
// source, there is no Linux prebuild) and the prebuilt macOS ones (a Mac server runs the one tarball built on Linux, so
// both Mac arches ride along; they are tens of KB). Windows prebuilds are left out: Local mode there runs the server in WSL.
function shipNodePty(outDir: string) {
  // An optional dependency: npm drops it when its node-gyp build fails (no make or g++), and the build must still pass.
  let src: string
  try {
    src = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  } catch {
    console.warn(
      'node-pty is not installed; the terminal will report itself unavailable. Install python3, make and g++, then `npm install`.'
    )
    return
  }
  const dest = join(outDir, 'node_modules', 'node-pty')
  const runtime = (name: string) => name === 'pty.node' || name === 'spawn-helper'
  cpSync(join(src, 'package.json'), join(dest, 'package.json'))
  cpSync(join(src, 'lib'), join(dest, 'lib'), {
    recursive: true,
    filter: (f) => !/\.(test\.js|map)$/.test(f)
  })
  const copyBinaries = (from: string, to: string) => {
    if (!existsSync(from)) return
    for (const name of readdirSync(from).filter(runtime)) {
      cpSync(join(from, name), join(to, name))
      // The npm tarball stores the prebuilt spawn-helper as 0644; a Mac then fails every spawn with "Permission denied".
      if (name === 'spawn-helper') chmodSync(join(to, name), 0o755)
    }
  }
  copyBinaries(join(src, 'build', 'Release'), join(dest, 'build', 'Release'))
  for (const arch of ['darwin-arm64', 'darwin-x64']) copyBinaries(join(src, 'prebuilds', arch), join(dest, 'prebuilds', arch))
  // A server with no binary for its own platform still starts; the terminal reports itself unavailable. Say so at build time.
  const own = [join(src, 'build', 'Release', 'pty.node'), join(src, 'prebuilds', `${process.platform}-${process.arch}`, 'pty.node')]
  if (!own.some(existsSync)) console.warn(`node-pty has no binary for ${process.platform}-${process.arch}; run \`npm rebuild node-pty\`.`)
}

// Ship runtime files beside every entry, including the complete pinned Playwright CLI/registry.
// Browser binaries live in the data dir and are downloaded only by browser-install.
function ship() {
  let outDir = ''
  return {
    name: 'zumibot-ship-assets',
    configResolved(c: { root: string; build: { outDir: string } }) {
      outDir = resolve(c.root, c.build.outDir)
    },
    closeBundle() {
      cpSync(join(root, 'src', 'http', 'login'), join(outDir, 'login'), { recursive: true })
      // The license must travel with every copy: the server tarball, the Docker image and the desktop app all ship dist.
      cpSync(join(root, '..', '..', 'LICENSE'), join(outDir, 'LICENSE'))
      const web = join(root, '..', 'frontend', 'dist')
      if (existsSync(web)) cpSync(web, join(outDir, 'web'), { recursive: true })
      const playwright = dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'))
      cpSync(playwright, join(outDir, 'node_modules', 'playwright-core'), { recursive: true })
      shipNodePty(outDir)
      chmodSync(join(outDir, 'server.mjs'), 0o755)
    }
  }
}

// Server/support bundles plus the complete optional browser runtime; no VPS npm install.
export default defineConfig({
  plugins: [ship()],
  // The version the self-update compares with the latest release (every workspace shares one number).
  define: { __SERVER_VERSION__: JSON.stringify(version) },
  ssr: { noExternal: true, external: ['playwright-core', 'node-pty'] },
  build: {
    ssr: true,
    outDir: 'dist',
    emptyOutDir: true,
    target: 'node22',
    rolldownOptions: {
      input: {
        browserBridge: join(root, 'src/core/browser/browserBridge.ts'),
        desktopBridge: join(root, 'src/core/desktop/desktopBridge.ts'),
        todoBridge: join(root, 'src/core/todos/todoBridge.ts'),
        processBridge: join(root, 'src/core/processes/processBridge.ts'),
        recallBridge: join(root, 'src/core/recall/recallBridge.ts'),
        memoryBridge: join(root, 'src/core/memory/memoryBridge.ts'),
        miniAppBridge: join(root, 'src/core/miniapps/miniAppMcpBridge.ts'),
        mem0Bridge: join(root, 'src/core/memory/mem0Bridge.ts'),
        vaultBridge: join(root, 'src/core/vault/vaultBridge.ts'),
        askBridge: join(root, 'src/core/asks/askBridge.ts'),
        inputHelper: join(root, 'src/core/terminalInput/inputHelper.ts'),
        screenBridge: join(root, 'src/core/screen/screenBridge.ts'),
        tabBridge: join(root, 'src/core/webtab/tabBridge.ts'),
        automationBridge: join(root, 'src/core/automations/automationBridge.ts'),
        pauseHook: join(root, 'src/core/chat/pauseHook.ts'),
        sandboxFileHook: join(root, 'src/core/isolation/sandboxFileHook.ts'),
        grokPathHook: join(root, 'src/core/grok/grokPathHook.ts'),
        containerEntry: join(root, 'src/core/isolation/containerEntry.ts'),
        server: join(root, 'src/main.ts'),
        browserWorker: join(root, 'src/core/browser/browserWorker.ts'),
        browserRuntime: join(root, 'src/core/browser/browserRuntime.ts'),
        workerAdapter: join(root, 'src/core/browser/workerAdapter.ts')
      },
      external: ['playwright-core', 'node-pty'],
      output: { format: 'esm', entryFileNames: '[name].mjs', chunkFileNames: '[name]-[hash].mjs', banner: '#!/usr/bin/env node' }
    }
  }
})
