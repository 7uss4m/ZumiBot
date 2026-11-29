import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PACK_LIMITS, PACK_TEXT, packExportUrl, type ExportRequest } from '@zumibot/shared/agentPack'
import type { PackReview } from '@zumibot/shared/agentPackReview'
import { UnknownAgentError } from '../../src/core/packs/exportPack'
import { PackService } from '../../src/core/packs/packService'
import { PackError, readZip, writeZip } from '../../src/core/packs/zipFormat'
import type { PackExportSource, PackStageSource } from '../../src/http/packs'
import { expectTooLarge } from '../support/chatTooLarge'
import { allowGate, startRig, type Rig } from './helpers'

const valid: ExportRequest = {
  agent: 'reviewer',
  name: 'dev-team',
  description: '',
  skills: ['pr-review'],
  workflows: [],
  routines: [],
  omitKeys: []
}

const zip = writeZip([{ name: 'manifest.json', data: Buffer.from('{}') }])
const seen: ExportRequest[] = []
const source = (fileName = 'dev-team.zumipack', fail?: Error): PackExportSource & PackStageSource => ({
  stage: async () => {
    throw new Error('not used by the export tests')
  },
  exportZip: async (r) => {
    seen.push(r)
    if (fail) throw fail
    return { fileName, data: zip }
  }
})

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
  seen.length = 0
})

describe('GET /api/packs/export', () => {
  it('needs the session', async () => {
    rig = await startRig({ gate: allowGate(false), packs: source() })
    const res = await fetch(`${rig.base}${packExportUrl(valid)}`)
    expect(res.status).toBe(401)
    expect(seen).toEqual([])
  })

  it('answers application/zip with no-store, nosniff and an attachment name', async () => {
    rig = await startRig({ packs: source('dev-team.zumipack') })
    const res = await fetch(`${rig.base}${packExportUrl(valid)}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/zip')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="dev-team.zumipack"; filename*=UTF-8''dev-team.zumipack`)
    const body = Buffer.from(await res.arrayBuffer())
    expect([...readZip(body).keys()]).toEqual(['manifest.json'])
    expect(seen).toEqual([valid])
  })

  it('encodes a non-ASCII pack name in the attachment name', async () => {
    rig = await startRig({ packs: source('Équipe "dev".zumipack') })
    const res = await fetch(`${rig.base}${packExportUrl(valid)}`)
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="_quipe _dev_.zumipack"; filename*=UTF-8''%C3%89quipe%20%22dev%22.zumipack`
    )
  })

  it('a bad query is 400 and builds nothing', async () => {
    rig = await startRig({ packs: source() })
    for (const q of [
      '',
      '?agent=reviewer',
      '?agent=Bad&name=x',
      '?agent=a&name=b&omitKey=1x',
      `?agent=a&name=b&description=${'x'.repeat(301)}`
    ]) {
      const res = await fetch(`${rig.base}/api/packs/export${q}`)
      expect(res.status, q).toBe(400)
    }
    expect(seen).toEqual([])
  })

  it('an unknown agent is 404, a pack that cannot be built is 422 with its sentence', async () => {
    rig = await startRig({ packs: source('x', new UnknownAgentError()) })
    expect((await fetch(`${rig.base}${packExportUrl(valid)}`)).status).toBe(404)
    await rig.close()
    rig = await startRig({ packs: source('x', new PackError(PACK_TEXT.secretInFile('agents/reviewer.md'))) })
    const res = await fetch(`${rig.base}${packExportUrl(valid)}`)
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: PACK_TEXT.secretInFile('agents/reviewer.md') })
  })

  it('is GET only, and a plain 404 when packs are not wired', async () => {
    rig = await startRig({ packs: source() })
    const post = await fetch(`${rig.base}${packExportUrl(valid)}`, { method: 'POST' })
    expect(post.status).toBe(405)
    expect(post.headers.get('allow')).toBe('GET')
    const head = await fetch(`${rig.base}${packExportUrl(valid)}`, { method: 'HEAD' })
    expect(head.status).toBe(405)
    await rig.close()
    rig = await startRig()
    expect((await fetch(`${rig.base}${packExportUrl(valid)}`)).status).toBe(404)
  })
})

describe('POST /api/packs/stage', () => {
  const bytes = (b: Buffer): Blob => new Blob([new Uint8Array(b)])
  const url = (r: Rig) => `${r.base}/api/packs/stage`
  const review = { token: 'tok', name: 'dev-team' } as unknown as PackReview
  const stager = (stage: (buf: Buffer) => Promise<PackReview>): PackExportSource & PackStageSource => ({ ...source(), stage })

  it('needs the session and our own origin', async () => {
    const seenBodies: number[] = []
    const packs = stager(async (b) => (seenBodies.push(b.length), review))
    rig = await startRig({ gate: allowGate(false), packs })
    expect((await fetch(url(rig), { method: 'POST', body: bytes(zip) })).status).toBe(401)
    await rig.close()
    rig = await startRig({
      gate: { authorize: async () => true, originOk: async () => false, handle: async () => false },
      packs
    })
    expect((await fetch(url(rig), { method: 'POST', body: bytes(zip) })).status).toBe(403)
    expect(seenBodies).toEqual([])
  })

  it('is POST only, and a plain 404 when packs are not wired', async () => {
    rig = await startRig({ packs: stager(async () => review) })
    const get = await fetch(url(rig))
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    await rig.close()
    rig = await startRig()
    expect((await fetch(url(rig), { method: 'POST', body: bytes(zip) })).status).toBe(404)
  })

  it('answers 200 with the review, handing the service the raw bytes', async () => {
    let got: Buffer | null = null
    rig = await startRig({ packs: stager(async (b) => ((got = b), review)) })
    const res = await fetch(url(rig), { method: 'POST', body: bytes(zip) })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(review)
    expect(got!.equals(zip)).toBe(true)
  })

  it('refuses a body over 25 MB with 413, a declared one without reading it', async () => {
    const calls: number[] = []
    rig = await startRig({ packs: stager(async (b) => (calls.push(b.length), review)) })
    const big = fetch(url(rig), { method: 'POST', body: bytes(Buffer.alloc(PACK_LIMITS.uploadBytes + 1)) })
    if (process.platform === 'linux') {
      const res = await big
      expect(res.status).toBe(413)
      expect(await res.json()).toEqual({ error: PACK_TEXT.tooBig })
    } else await expectTooLarge(big) // Windows and macOS may reset the socket instead of handing over the answer
    expect(calls).toEqual([])
    // Exactly at the cap is read.
    expect((await fetch(url(rig), { method: 'POST', body: bytes(Buffer.alloc(PACK_LIMITS.uploadBytes)) })).status).toBe(200)
  })

  it('a pack the guards refuse is 422 with the fixed sentence', async () => {
    rig = await startRig({
      packs: stager(async () => {
        throw new PackError(PACK_TEXT.notZip)
      })
    })
    const res = await fetch(url(rig), { method: 'POST', body: bytes(Buffer.from('not a zip')) })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: PACK_TEXT.notZip })
  })

  it('with the real service: 200 review, 422 on a bad zip, and nothing on disk', async () => {
    const root = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-packstage-'))
    try {
      const { AgentStore } = await import('../../src/core/agents/agentStore')
      const agents = new AgentStore(join(root, 'agents'), async () => {})
      const none = { list: () => [], save: async () => ({}) } as never
      const svc = new PackService({ agents } as never, {
        agents,
        workflows: none,
        routines: none,
        vault: none,
        chats: { list: async () => [] },
        skillsRoot: join(root, 'skills'),
        stashRoot: join(root, 'stash'),
        trash: async () => {},
        reservedNames: () => ['zumi-bot'],
        saveChecks: async () => null,
        log: () => {}
      })
      rig = await startRig({ packs: { ...source(), stage: (b) => svc.stage(b) } })
      const manifest = {
        format: 'zumibot-pack',
        version: 1,
        name: 'dev-team',
        description: '',
        createdWith: '0.1.4',
        createdAt: '2026-11-28T10:00:00Z',
        main: 'reviewer',
        agents: [{ name: 'reviewer', file: 'agents/reviewer.md' }],
        skills: [{ name: 'pr-review', dir: 'skills/pr-review', files: ['SKILL.md'], exec: [] }],
        workflows: [],
        routines: [],
        folders: [],
        keys: [],
        httpKeys: [],
        chats: [],
        emailAccounts: []
      }
      const good = writeZip([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest)) },
        {
          name: 'agents/reviewer.md',
          data: Buffer.from(
            '---\nname: reviewer\ndescription: d\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: ./x.sh\n---\nB\n'
          )
        },
        { name: 'skills/pr-review/SKILL.md', data: Buffer.from('---\nname: pr-review\ndescription: d\n---\nB\n') }
      ])
      const res = await fetch(url(rig), { method: 'POST', body: bytes(good) })
      expect(res.status).toBe(200)
      const body = (await res.json()) as PackReview
      expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(body.agents[0]!.hooks).toEqual([{ id: 'PreToolUse/0/0', event: 'PreToolUse', matcher: '', command: './x.sh' }])
      expect(body.skills.map((x) => x.name)).toEqual(['pr-review'])

      const bad = await fetch(url(rig), { method: 'POST', body: bytes(Buffer.from('nope')) })
      expect(bad.status).toBe(422)
      expect(await bad.json()).toEqual({ error: PACK_TEXT.notZip })
      // Nothing of the pack was written: no agents folder, no skills, no stash.
      expect(await fs.readdir(root)).toEqual([])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
