// Stands in for the build's `virtual:gallery-cards` (galleryCardsPlugin) in tests: the same cards, from the real gallery folder.
// The plugin itself cannot go in vitest.config.ts, which Node loads before its extensionless pack imports can resolve.
import { fileURLToPath } from 'node:url'
import { sortCards } from '../../src/gallery.ts'
import { loadGallery } from '../../src/galleryPack.ts'

export default sortCards(loadGallery(fileURLToPath(new URL('../../../zumi-bot-gallery', import.meta.url))).map((p) => p.card))
