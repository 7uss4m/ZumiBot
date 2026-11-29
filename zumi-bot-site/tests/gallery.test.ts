import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadGallery } from '../src/galleryPack.ts'

const gallery = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'zumi-bot-gallery')

// The CI gate a contributor runs: every pack in the folder passes the importer's own parser and the leak scan.
// It names no pack and counts none, so taking one down (deleting its folder) never turns it red for other pull requests.
describe('zumi-bot-gallery', () => {
  it('holds only packs the app would take (none is fine: the gallery says coming soon)', () => {
    expect(Array.isArray(loadGallery(gallery))).toBe(true)
  })
})
