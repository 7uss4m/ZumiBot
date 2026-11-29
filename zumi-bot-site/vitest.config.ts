import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // The prerender test renders /packs, which imports the gallery's cards from the build's virtual module.
    alias: { 'virtual:gallery-cards': fileURLToPath(new URL('./tests/support/galleryCards.ts', import.meta.url)) }
  },
  test: {
    name: 'zumi-bot-site',
    environment: 'node',
    include: ['tests/**/*.test.ts']
  }
})
