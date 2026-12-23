import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ProofStore } from '../../src/core/proof/proofStore'
import { parseProofPath } from '../../src/http/proofs'
import { allowGate, startRig, type Rig } from './helpers'

let dir: string
let store: ProofStore
let rig: Rig | null = null
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-proofs-'))
  store = new ProofStore(dir)
  const folder = await store.begin('card', 'proof')
  await writeFile(join(folder, 'clip.mp4'), '0123456789abcdef')
  await writeFile(join(folder, 'step-1.jpg'), 'jpg')
  await writeFile(join(folder, 'notes.txt'), 'private')
  await mkdir(join(folder, 'poster.jpg'))
})
afterEach(async () => {
  await rig?.close()
  rig = null
  await rm(dir, { recursive: true, force: true })
})

it('serves the clip, whole and in ranges, privately', async () => {
  rig = await startRig({ proofs: store })
  const res = await fetch(`${rig.base}/api/proofs/card/proof/clip.mp4`)
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toBe('video/mp4')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('cache-control')).toContain('private')
  expect(await res.text()).toBe('0123456789abcdef')
  const part = await fetch(`${rig.base}/api/proofs/card/proof/clip.mp4`, { headers: { Range: 'bytes=0-9' } })
  expect(part.status).toBe(206)
  expect(await part.text()).toBe('0123456789')
  expect((await fetch(`${rig.base}/api/proofs/card/proof/step-1.jpg`)).headers.get('content-type')).toBe('image/jpeg')
})

it('is a 404 for any other name, card or folder', async () => {
  rig = await startRig({ proofs: store })
  for (const p of [
    'card/proof/notes.txt',
    'card/proof/step-9.jpg',
    'card/proof/poster.jpg',
    'card/other/clip.mp4',
    'card/..%2fproof/clip.mp4',
    'card/proof/..%2fclip.mp4',
    'host'
  ])
    expect((await fetch(`${rig.base}/api/proofs/${p}`)).status, p).toBe(404)
  expect(parseProofPath('/api/proofs/../x/clip.mp4')).toBeNull()
})

it('needs a session', async () => {
  rig = await startRig({ proofs: store, gate: allowGate(false) })
  expect((await fetch(`${rig.base}/api/proofs/card/proof/clip.mp4`)).status).toBe(401)
})
