import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSummary } from '@zumibot/shared/types'
import { EmbedAdmin, type EmbedAdminDeps } from '../../../src/core/embeds/embedAdmin'
import { EmbedStore } from '../../../src/core/embeds/embedStore'

const BAD_FOLDER = 'Pick a folder that holds only what visitors may read'
const ORIGIN = 'https://docs.example.com'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...extra
})

let root: string
let home: string
let data: string
let site: string
let store: EmbedStore
let agents: AgentSummary[]
let mode: 'vps' | 'local'
let origin: string
let httpLocalhost: boolean
let noProxy: boolean
let spent: Record<string, { spentUsd: number; tripped: boolean }>
let keys: number
let keyN: number
let steps: string[]
let chatsOf: Record<string, string[]>
let failing: Set<string>
let logged: string[]

const input = (o: Record<string, unknown> = {}) => ({
  name: 'Docs',
  agent: 'helper',
  folder: site,
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  ...o
})

const make = (extra: Partial<EmbedAdminDeps> = {}): EmbedAdmin =>
  new EmbedAdmin({
    store,
    service: {
      today: async (id) => spent[id] ?? { spentUsd: 0, tripped: false },
      dropQueued: async (id, keep) => void steps.push(`drop:${id}:${keep}`)
    },
    chats: {
      ofEmbed: async (id) => chatsOf[id] ?? [],
      archive: async (id) => {
        steps.push(`archive:${id}`)
        if (failing.has(id)) throw new Error('disk')
      }
    },
    log: (l) => void logged.push(l),
    agents: { list: async () => agents },
    mode,
    origin: () => origin,
    httpLocalhost: () => httpLocalhost,
    noProxyIp: () => noProxy,
    paths: { home, dataDir: data, keyDir: join(home, '.config', 'zumibot-vault'), claudeDir: join(home, '.claude') },
    ...extra
  })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'embed-admin-'))
  home = join(root, 'home')
  data = join(home, '.local', 'share', 'zumibot')
  site = join(home, 'site-docs')
  await mkdir(site, { recursive: true })
  await mkdir(data, { recursive: true })
  agents = [agent('helper'), agent('codex-bot', { provider: 'codex' })]
  mode = 'vps'
  origin = ORIGIN
  httpLocalhost = false
  noProxy = false
  spent = {}
  keys = 0
  keyN = 0
  steps = []
  chatsOf = {}
  failing = new Set()
  logged = []
  store = new EmbedStore({
    file: join(data, 'embeds.json'),
    now: () => 1000,
    newId: () => `e${++keys}`,
    randomKey: () => `pk_${String(++keyN).padStart(22, 'k')}`
  })
  await store.load()
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))

describe('EmbedAdmin.save', () => {
  it('makes an embed with the defaults and gives back the tag to paste', async () => {
    const v = await make().save(null, input())
    expect(v).toMatchObject({ id: 'e1', name: 'Docs', agent: 'helper', visitorDailyCapUsd: 0.5, visitorDailyMessages: 30, enabled: true })
    expect(v.scriptTag).toBe(`<script src="${ORIGIN}/embed.js" data-embed="${v.publicKey}" async></script>`)
    expect(v).toMatchObject({ spentTodayUsd: 0, trippedToday: false })
    expect(store.list()).toHaveLength(1)
  })

  it('changes an embed and keeps its key', async () => {
    const a = make()
    const first = await a.save(null, input())
    const again = await a.save(first.id, input({ name: 'Renamed', origins: ['https://a.example', 'https://b.example'] }))
    expect(again).toMatchObject({ id: first.id, publicKey: first.publicKey, name: 'Renamed' })
    expect(again.origins).toEqual(['https://a.example', 'https://b.example'])
  })

  it('refuses an id that is not an embed', async () => {
    await expect(make().save('nope', input())).rejects.toThrow('embed not found')
  })

  it('refuses bad input with the field named, before anything else', async () => {
    await expect(make().save(null, input({ origins: ['http://example.com'] }))).rejects.toThrow(
      'Allowed sites must be exact https addresses'
    )
    await expect(make().save(null, input({ dailyCapUsd: 0 }))).rejects.toThrow('daily spend cap')
    expect(store.list()).toEqual([])
  })

  it('takes http://localhost only under the dev hook', async () => {
    const o = input({ origins: ['http://localhost:5173'] })
    await expect(make().save(null, o)).rejects.toThrow('Allowed sites must be exact https addresses')
    httpLocalhost = true
    expect((await make().save(null, o)).origins).toEqual(['http://localhost:5173'])
  })

  it('refuses a non-Claude agent', async () => {
    await expect(make().save(null, input({ agent: 'codex-bot' }))).rejects.toThrow('Website embeds need a Claude agent')
    expect(store.list()).toEqual([])
  })

  it('refuses an agent that is not there, one that cannot load, and the built-in', async () => {
    agents.push(agent('broken', { error: 'bad yaml' }), agent('zumi-bot', { builtIn: true }))
    for (const name of ['ghost', 'broken', 'zumi-bot'])
      await expect(make().save(null, input({ agent: name }))).rejects.toThrow('Website embeds need a Claude agent')
  })

  it('refuses on Local, where visitors cannot reach it', async () => {
    mode = 'local'
    await expect(make().save(null, input())).rejects.toThrow('Needs a VPS or Tailscale-served server')
    expect(store.list()).toEqual([])
  })

  it('is what guards turning an embed back on after its agent was deleted', async () => {
    const a = make()
    const v = await a.save(null, input())
    await store.markAgentMissing('helper')
    expect(store.get(v.id)).toMatchObject({ enabled: false, agentMissing: true })
    agents = [agent('other')]
    await expect(a.save(v.id, input({ enabled: true }))).rejects.toThrow('Website embeds need a Claude agent')
    expect(store.get(v.id)).toMatchObject({ enabled: false, agentMissing: true })
    agents = [agent('helper'), agent('other')]
    const back = await a.save(v.id, input({ agent: 'other', enabled: true }))
    expect(back.enabled).toBe(true)
    expect(back.agentMissing).toBeUndefined()
  })

  it('refuses a folder that is gone or is a file', async () => {
    await expect(make().save(null, input({ folder: join(root, 'missing') }))).rejects.toThrow('That folder does not exist')
    const file = join(root, 'a.txt')
    await writeFile(file, 'x')
    await expect(make().save(null, input({ folder: file }))).rejects.toThrow('That path is not a folder')
  })

  it('refuses /, the home folder, the data folder, a parent of it, and anything inside it', async () => {
    for (const folder of ['/', home, data, join(home, '.local'), join(home, '.local', 'share')])
      await expect(make().save(null, input({ folder }))).rejects.toThrow(BAD_FOLDER)
    await mkdir(join(data, 'chats'))
    await expect(make().save(null, input({ folder: join(data, 'chats') }))).rejects.toThrow(BAD_FOLDER)
    expect(store.list()).toEqual([])
  })

  it('refuses the vault key folder and its parents, and the Claude config folder', async () => {
    await mkdir(join(home, '.config', 'zumibot-vault'), { recursive: true })
    await mkdir(join(home, '.claude'), { recursive: true })
    for (const folder of [join(home, '.config', 'zumibot-vault'), join(home, '.claude'), join(home, '.config')])
      await expect(make().save(null, input({ folder }))).rejects.toThrow(BAD_FOLDER)
  })

  it('compares real paths: a link to the data folder or home is refused too', async () => {
    const toData = join(root, 'link-to-data')
    const toHome = join(root, 'link-to-home')
    await symlink(data, toData)
    await symlink(home, toHome)
    await expect(make().save(null, input({ folder: toData }))).rejects.toThrow(BAD_FOLDER)
    await expect(make().save(null, input({ folder: toHome }))).rejects.toThrow(BAD_FOLDER)
    await expect(make().save(null, input({ folder: `${data}/../zumibot` }))).rejects.toThrow(BAD_FOLDER)
  })

  it('refuses every parent of home, even when the data, key and Claude folders are all outside home', async () => {
    // Their own temp folder, outside root: no private place sits under the parents of home.
    const out = await mkdtemp(join(tmpdir(), 'embed-admin-priv-'))
    for (const d of ['data', 'vault', 'claude']) await mkdir(join(out, d), { recursive: true })
    const paths = { home, dataDir: join(out, 'data'), keyDir: join(out, 'vault'), claudeDir: join(out, 'claude') }
    // root holds home (the stand-in for /home): every user's ~/.ssh is under it.
    for (const folder of [root, home, '/']) await expect(make({ paths }).save(null, input({ folder }))).rejects.toThrow(BAD_FOLDER)
    expect((await make({ paths }).save(null, input())).folder).toBe(site)
    await rm(out, { recursive: true, force: true })
  })

  it('does not take a child named like ..x for a way out of a private folder', async () => {
    const odd = join(data, '..x')
    await mkdir(odd)
    await expect(make().save(null, input({ folder: odd }))).rejects.toThrow(BAD_FOLDER)
    // And a plain neighbour named like one is still fine.
    const fine = join(home, '..x')
    await mkdir(fine)
    expect((await make().save(null, input({ folder: fine }))).folder).toBe(fine)
  })

  it('takes a folder under home that holds nothing private, even through a link', async () => {
    const link = join(root, 'link-to-site')
    await symlink(site, link)
    expect((await make().save(null, input({ folder: link }))).folder).toBe(link)
  })
})

describe('EmbedAdmin.list / remove / rotateKey', () => {
  it('lists with each embed spend today and whether its cap stopped it', async () => {
    const a = make()
    const v = await a.save(null, input())
    spent[v.id] = { spentUsd: 1.5, tripped: true }
    expect(await a.list()).toMatchObject([{ id: v.id, spentTodayUsd: 1.5, trippedToday: true, scriptTag: v.scriptTag }])
  })

  it('notes a folder that holds a symlink, however deep, and none for a folder without one', async () => {
    const a = make()
    const v = await a.save(null, input())
    expect((await a.list())[0]).not.toHaveProperty('linkedFolder')
    await mkdir(join(site, 'a', 'b'), { recursive: true })
    await symlink(data, join(site, 'a', 'b', 'out'))
    expect((await a.list())[0]).toMatchObject({ id: v.id, linkedFolder: true })
  })

  it('removes, and says nothing for one already gone', async () => {
    const a = make()
    const v = await a.save(null, input())
    await a.remove(v.id)
    expect(store.list()).toEqual([])
    await expect(a.remove(v.id)).resolves.toBeUndefined()
  })

  it("deleting archives the embed's chats first (queued messages kept as lines), then removes it", async () => {
    const a = make()
    const v = await a.save(null, input())
    chatsOf[v.id] = ['c1', 'c2']
    store.onChange((_e, id) => void steps.push(`removed:${id}`))
    await a.remove(v.id)
    expect(steps).toEqual(['drop:c1:true', 'archive:c1', 'drop:c2:true', 'archive:c2', `removed:${v.id}`])
    expect(store.list()).toEqual([])
  })

  it('a chat that cannot be archived is logged without its error text, and the others and the delete still go through', async () => {
    const a = make()
    const v = await a.save(null, input())
    chatsOf[v.id] = ['c1', 'c2']
    failing.add('c1')
    await a.remove(v.id)
    expect(steps).toContain('archive:c2')
    expect(logged).toEqual(['embed chat not archived: error'])
    expect(store.list()).toEqual([])
  })

  it('rotates the key: the tag changes and the old key is gone', async () => {
    const a = make()
    const v = await a.save(null, input())
    const r = await a.rotateKey(v.id)
    expect(r.publicKey).not.toBe(v.publicKey)
    expect(r.scriptTag).toContain(`data-embed="${r.publicKey}"`)
    expect(store.byKey(v.publicKey)).toBeNull()
    await expect(a.rotateKey('nope')).rejects.toThrow('embed not found')
  })
})

describe('EmbedAdmin.status', () => {
  it('warns for a tailnet host', async () => {
    origin = 'https://box.tail1234.ts.net:8443'
    expect(await make().status()).toEqual({ mode: 'vps', origin, warnings: ['tailnet'] })
  })

  it('warns that a loopback origin is signed by Caddy’s own CA', async () => {
    origin = 'https://localhost:8443'
    expect((await make().status()).warnings).toEqual(['internalTls'])
  })

  it('warns when requests reach the server with no visitor address behind the proxy', async () => {
    noProxy = true
    expect(await make().status()).toEqual({ mode: 'vps', origin: ORIGIN, warnings: ['noProxyIp'] })
  })

  it('has no warnings for a plain public host, and lists each that applies', async () => {
    expect((await make().status()).warnings).toEqual([])
    origin = 'https://a.b.ts.net'
    noProxy = true
    expect((await make().status()).warnings).toEqual(['tailnet', 'noProxyIp'])
  })

  it('on Local has no origin and nothing to warn about', async () => {
    mode = 'local'
    origin = 'http://127.0.0.1:5000'
    noProxy = true
    expect(await make().status()).toEqual({ mode: 'local', origin: null, warnings: [] })
  })
})
