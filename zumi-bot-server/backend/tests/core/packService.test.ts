import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { PACK_LIMITS, PACK_TEXT, assemblePack, type Pack } from '@zumibot/shared/agentPack'
import type { PackChoices } from '@zumibot/shared/agentPackReview'
import { AgentStore } from '../../src/core/agents/agentStore'
import type { InstallDeps } from '../../src/core/packs/installPack'
import { PackService } from '../../src/core/packs/packService'
import { StagedPacks } from '../../src/core/packs/stagedPacks'
import { PackError, writeZip } from '../../src/core/packs/zipFormat'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'

const pack = (): Pack => {
  const r = assemblePack(
    new Map([
      [
        'manifest.json',
        new TextEncoder().encode(
          JSON.stringify({
            format: 'zumibot-pack',
            version: 1,
            name: 'p',
            description: '',
            createdWith: '1',
            createdAt: 'x',
            main: 'a',
            agents: [{ name: 'a', file: 'agents/a.md' }],
            skills: [],
            workflows: [],
            routines: [],
            folders: [],
            keys: [],
            httpKeys: [],
            chats: [],
            emailAccounts: []
          })
        )
      ],
      ['agents/a.md', new TextEncoder().encode('---\nname: a\ndescription: d\n---\nB\n')]
    ])
  )
  if ('error' in r) throw new Error(r.error)
  return r
}

describe('StagedPacks', () => {
  it('hands out 32 random bytes as base64url, one token per pack', () => {
    const s = new StagedPacks()
    const a = s.add(pack())
    const b = s.add(pack())
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(a).not.toBe(b)
  })

  it('drops the oldest past 3 and expires after 30 minutes', () => {
    let now = 1_000
    const s = new StagedPacks({ now: () => now })
    const tokens = [1, 2, 3, 4].map(() => {
      now += 10
      return s.add(pack())
    })
    expect(tokens.map((t) => s.get(t) !== null)).toEqual([false, true, true, true])
    // A pack is there until its 30 minutes are up, and gone at the moment they are.
    now = 1_020 + PACK_LIMITS.stagedMs - 1
    expect(s.get(tokens[1]!)).not.toBeNull()
    now += 1
    expect(s.get(tokens[1]!)).toBeNull()
    expect(s.get(tokens[3]!)).not.toBeNull()
    now += 20
    expect(s.get(tokens[3]!)).toBeNull()
  })

  it('discard forgets one; an unknown token is simply null', () => {
    const s = new StagedPacks()
    const t = s.add(pack())
    s.discard(t)
    s.discard('never-existed')
    expect(s.get(t)).toBeNull()
    expect(s.get('never-existed')).toBeNull()
  })

  it('honours max and ttlMs', () => {
    let now = 0
    const s = new StagedPacks({ max: 1, ttlMs: 5, now: () => now })
    const a = s.add(pack())
    const b = s.add(pack())
    expect(s.get(a)).toBeNull()
    now = 5
    expect(s.get(b)).toBeNull()
  })
})

describe('PackService import', () => {
  let root: string
  let agents: AgentStore
  let saved: string[]
  let release: (() => void) | null
  let hold: Promise<void> | null
  let svc: PackService
  let now: number

  const manifest = (over: object = {}) => ({
    format: 'zumibot-pack',
    version: 1,
    name: 'p',
    description: '',
    createdWith: '1',
    createdAt: 'x',
    main: 'a',
    agents: [{ name: 'a', file: 'agents/a.md' }],
    skills: [],
    workflows: [],
    routines: [],
    folders: [],
    keys: [],
    httpKeys: [],
    chats: [],
    emailAccounts: [],
    ...over
  })
  const zip = () =>
    writeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest())) },
      {
        name: 'agents/a.md',
        data: Buffer.from(
          '---\nname: a\ndescription: d\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: ./x.sh\n---\nB\n'
        )
      }
    ])

  beforeEach(async () => {
    root = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-packsvc-'))
    saved = []
    release = null
    hold = null
    now = 0
    agents = new AgentStore(join(root, 'agents'), async () => {})
    const none = {} as never
    const deps: InstallDeps = {
      agents: {
        list: () => agents.list(),
        save: async (f, t) => {
          saved.push(t)
          if (hold) await hold
          return agents.save(f, t)
        },
        trash: (p) => agents.trash(p)
      },
      workflows: none,
      routines: none,
      vault: { list: () => [], save: none },
      chats: { list: async () => [] },
      skillsRoot: join(root, 'skills'),
      stashRoot: join(root, 'stash'),
      trash: async () => {},
      reservedNames: () => ['zumi-bot'],
      saveChecks: async () => null,
      log: () => {}
    }
    svc = new PackService({ agents } as never, { ...deps, staged: new StagedPacks({ now: () => now }) })
  })
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  it('stage reads the zip in memory: a review with a token, and nothing written', async () => {
    const review = await svc.stage(zip())
    expect(review.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(review.agents[0]).toMatchObject({ packName: 'a', hooks: [{ id: 'PreToolUse/0/0' }] })
    expect(await fs.readdir(root)).toEqual([])
    expect(saved).toEqual([])
  })

  it('stage refuses a bad zip and a bad manifest with a PackError sentence, and keeps nothing', async () => {
    await expect(svc.stage(Buffer.from('nope'))).rejects.toEqual(new PackError(PACK_TEXT.notZip))
    const noMain = writeZip([
      { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest({ main: 'ghost' }))) },
      { name: 'agents/a.md', data: Buffer.from('---\nname: a\n---\n') }
    ])
    await expect(svc.stage(noMain)).rejects.toBeInstanceOf(PackError)
    expect(await fs.readdir(root)).toEqual([])
  })

  it('install of the staged pack writes the choices, then forgets the pack', async () => {
    const review = await svc.stage(zip())
    const r = await svc.install(review.token, review.defaults)
    expect(r).toEqual({ ok: true, main: 'a', agents: ['a'], skills: [], workflows: [], routines: [] })
    expect(await fs.readdir(join(root, 'agents'))).toEqual(['a.md'])
    // The pack is gone; a repeat gets the held result of that install, not a second install.
    expect(await svc.install(review.token, review.defaults)).toBe(r)
    expect(saved).toHaveLength(1)
  })

  it('an unknown or expired token is `expired`, and nothing is written', async () => {
    expect(await svc.install('nope', {} as PackChoices)).toEqual({ ok: false, error: PACK_TEXT.expired })
    const review = await svc.stage(zip())
    now = PACK_LIMITS.stagedMs
    expect(await svc.install(review.token, review.defaults)).toEqual({ ok: false, error: PACK_TEXT.expired })
    expect(saved).toEqual([])
    expect(await fs.readdir(root)).toEqual([])
  })

  it('a refusal leaves the pack staged for another try; discard drops it', async () => {
    const review = await svc.stage(zip())
    const none = structuredClone(review.defaults)
    none.agents['a']!.install = false
    expect(await svc.install(review.token, none)).toEqual({ ok: false, error: PACK_TEXT.nothingToInstall })
    expect(await svc.install(review.token, review.defaults)).toMatchObject({ ok: true })
    const again = await svc.stage(zip())
    svc.discard(again.token)
    expect(await svc.install(again.token, again.defaults)).toEqual({ ok: false, error: PACK_TEXT.expired })
  })

  it('a double click: both callers get the identical successful result, and one agent is written', async () => {
    const review = await svc.stage(zip())
    hold = new Promise<void>((r) => (release = r))
    const first = svc.install(review.token, review.defaults)
    await new Promise((r) => setTimeout(r, 20))
    const second = svc.install(review.token, review.defaults)
    expect(second).toBe(first)
    release!()
    const [a, b] = [await first, await second]
    expect(a).toMatchObject({ ok: true, agents: ['a'] })
    expect(b).toBe(a)
    expect(saved).toHaveLength(1)
    // A repeat after it finished still gets the result while it is held; a token never installed is expired.
    expect(await svc.install(review.token, review.defaults)).toBe(a)
    expect(await svc.install('never-staged', review.defaults)).toEqual({ ok: false, error: PACK_TEXT.expired })
  })

  it('two tokens of one pack installed at once run one after the other: one succeeds, the other is refused, the file is the winner’s', async () => {
    const one = await svc.stage(zip())
    const two = await svc.stage(zip())
    expect(one.token).not.toBe(two.token)
    hold = new Promise<void>((r) => (release = r))
    const first = svc.install(one.token, one.defaults)
    const second = svc.install(two.token, two.defaults)
    await new Promise((r) => setTimeout(r, 30))
    // The second waits: its name check has not run, and nothing of it is written yet.
    expect(saved).toHaveLength(1)
    release!()
    expect(await first).toMatchObject({ ok: true, agents: ['a'] })
    expect(await second).toEqual({ ok: false, error: PACK_TEXT.nameTaken('a') })
    expect(saved).toHaveLength(1)
    expect(await fs.readdir(join(root, 'agents'))).toEqual(['a.md'])
    expect(await fs.readFile(join(root, 'agents', 'a.md'), 'utf8')).toBe(saved[0])
    // The refused pack stays staged for another try (with a free name it would install).
    const renamed = structuredClone(two.defaults)
    renamed.agents['a']!.name = 'a-2'
    expect(await svc.install(two.token, renamed)).toMatchObject({ ok: true, agents: ['a-2'] })
  })

  it('a failed install does not wedge the line', async () => {
    const one = await svc.stage(zip())
    const two = await svc.stage(zip())
    const bad = structuredClone(one.defaults)
    bad.agents['a']!.name = 'Not Valid'
    expect(await svc.install(one.token, bad)).toMatchObject({ ok: false })
    expect(await svc.install(two.token, two.defaults)).toMatchObject({ ok: true })
  })

  describe('choicesFor checks a client’s choices against the staged pack', () => {
    it('rebuilds good choices, and refuses an unknown id or the wrong type', async () => {
      const review = await svc.stage(zip())
      const good = structuredClone(review.defaults)
      expect(svc.choicesFor(review.token, { ...good, extra: 1 })).toBeNull()
      expect(svc.choicesFor(review.token, good)).toEqual(good)
      expect(svc.choicesFor('nope', good)).toBe('expired')
      const bad = [
        null,
        'x',
        [],
        { ...good, agents: { ghost: good.agents['a'] } },
        { ...good, agents: { a: { ...good.agents['a'], name: 7 } } },
        { ...good, agents: { a: { ...good.agents['a'], hooks: { 'Stop/0/0': true } } } },
        { ...good, agents: { a: { ...good.agents['a'], hooks: { 'PreToolUse/0/0': 'yes' } } } },
        { ...good, agents: { a: { ...good.agents['a'], name: 'x'.repeat(201) } } },
        { ...good, folders: { f1: 'x' } },
        { ...good, skills: { s: { install: true, replace: false } } }
      ]
      for (const b of bad) expect(svc.choicesFor(review.token, b), JSON.stringify(b)).toBeNull()
    })
  })

  it('installs an ACP agent through packs:install and records no launch trust', async () => {
    const launchTrust = { confirm: vi.fn(), rename: vi.fn(), remove: vi.fn(), confirmed: vi.fn() }
    const h = createHandlers({ packs: svc, launchTrust } as unknown as HandlerDeps)
    const acp = writeZip([
      {
        name: 'manifest.json',
        data: Buffer.from(JSON.stringify(manifest({ main: 'gem', agents: [{ name: 'gem', file: 'agents/gem.md' }] })))
      },
      {
        name: 'agents/gem.md',
        data: Buffer.from('---\nname: gem\ndescription: d\nprovider: acp\nacp:\n  command: gemini\n  args: ["--acp"]\n---\nB\n')
      }
    ])
    const review = await svc.stage(acp)
    expect(review.agents[0]!.acp).toEqual({ command: 'gemini', args: ['--acp'] })
    expect(await h['packs:install'](review.token, review.defaults)).toMatchObject({ ok: true, agents: ['gem'] })
    expect(await fs.readFile(join(root, 'agents', 'gem.md'), 'utf8')).toContain('command: gemini')
    // A launch the user never confirmed: neither the import nor the handlers touched launch trust.
    expect(Object.values(launchTrust).map((f) => f.mock.calls.length)).toEqual([0, 0, 0, 0])
  })

  it('is unavailable without the import wiring', async () => {
    const exportOnly = new PackService({} as never)
    await expect(exportOnly.stage(zip())).rejects.toThrow(/not available/)
  })
})
