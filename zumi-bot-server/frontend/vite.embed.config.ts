import { defineConfig } from 'vite'

// A fourth build: the website widget is one classic file at a fixed, unhashed URL (/embed.js) that any page loads with a script tag.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    lib: { entry: 'src/embed/main.ts', name: 'zumibotEmbed', formats: ['iife'], fileName: () => 'embed.js' }
  }
})
