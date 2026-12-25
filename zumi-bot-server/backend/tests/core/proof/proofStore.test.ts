import { afterEach, beforeEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProofStore } from '../../../src/core/proof/proofStore'
import type { ProofManifest } from '@zumibot/shared/proof'
import { isWindows } from '../../support/platform'
let dir: string
let store: ProofStore
const manifest: ProofManifest = { v: 1, width: 800, height: 600, durationMs: 0, pointer: [], skips: [] }
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'proof-store-'))
  store = new ProofStore(dir)
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})
it('keeps a stable host and private folders and files', async () => {
  expect(await store.host()).toBe(await new ProofStore(dir).host())
  const folder = await store.begin('card', 'one')
  await store.keep('card', 'one', manifest)
  // Windows has no mode bits.
  if (isWindows) return
  expect((await fs.stat(folder)).mode & 0o777).toBe(0o700)
  expect((await fs.stat(join(folder, 'manifest.json'))).mode & 0o777).toBe(0o600)
})
it('replaces old proofs only after the manifest is written; failure preserves the old clip', async () => {
  const old = await store.begin('card', 'old')
  await fs.writeFile(join(old, 'clip.mp4'), 'old')
  await store.keep('card', 'old', manifest)
  const next = await store.begin('card', 'next')
  await fs.mkdir(join(next, 'manifest.json'))
  await expect(store.keep('card', 'next', manifest)).rejects.toThrow()
  expect(await store.file('card', 'old', 'clip.mp4')).toBe(join(old, 'clip.mp4'))
  await fs.rm(join(next, 'manifest.json'), { recursive: true })
  await store.keep('card', 'next', manifest)
  expect(await store.file('card', 'old', 'clip.mp4')).toBeNull()
})
it('refuses traversal, unknown files, and symlinks including parent folders', async () => {
  const folder = await store.begin('card', 'one')
  await fs.symlink(join(dir, 'outside'), join(folder, 'poster.jpg'))
  for (const name of ['../x', 'manifest.json.bak', 'poster.jpg']) expect(await store.file('card', 'one', name)).toBeNull()
  await fs.symlink(folder, join(dir, 'proofs', 'link'))
  expect(await store.file('link', 'one', 'clip.mp4')).toBeNull()
})
it('sweeps unknown cards and unfinished proofs while retaining the finished proof', async () => {
  await store.begin('gone', 'one')
  await store.begin('card', 'unfinished')
  await store.begin('card', 'finished')
  await store.keep('card', 'finished', manifest)
  await store.begin('card', 'unfinished')
  await store.sweep(new Map([['card', 'finished']]))
  expect(await fs.readdir(join(dir, 'proofs', 'card'))).toEqual(['finished'])
  await expect(fs.stat(join(dir, 'proofs', 'gone'))).rejects.toThrow()
})

it('never writes a manifest through a symlink', async () => {
  const folder = await store.begin('card', 'one')
  const outside = join(dir, 'outside.json')
  await fs.writeFile(outside, 'untouched')
  await fs.symlink(outside, join(folder, 'manifest.json'))
  await expect(store.keep('card', 'one', manifest)).rejects.toThrow()
  expect(await fs.readFile(outside, 'utf8')).toBe('untouched')
})
