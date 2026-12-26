import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatMeta } from '@zumibot/shared/types'
import { WEB_PICK_BUILD_FILE, WEB_PICK_CAPS, WEB_PICK_V, type WebPickElement } from '@zumibot/shared/webPick'
import { createLimiter } from '../../src/auth/rateLimit'
import { BrowserShots } from '../../src/core/browser/browserShots'
import { PickService } from '../../src/core/picks/pickService'
import { PickStore } from '../../src/core/picks/pickStore'
import { PanelAccess } from '../../src/core/webpick/panelAccess'
import { WEB_PICK_TEXT, WebPickRecorder } from '../../src/core/webpick/webPickRecorder'
import { WebPickStore } from '../../src/core/webpick/webPickStore'
import { createWebPickHandler } from '../../src/http/webPick'
import { FAKE_PNG } from '../support/fakeBrowser'
import { allowGate, startRig, type Rig } from './helpers'

const SECRET = 'hunter2-vault-secret'
const chat = (id: string, o: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id, agentName: 'bob', title: `Chat ${id}`, cwd: '/w', createdAt: 1, updatedAt: 1, inFlight: false, sessionId: null, ...o }) as ChatMeta

let root: string, file: string, clock: number, rig: Rig, store: WebPickStore, chats: ChatMeta[]
let picks: PickService, recorder: WebPickRecorder, access: PanelAccess, views: number

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), 'cb-webpick-'))
  file = join(root, 'web-pick.json')
  clock = 1_000_000
  chats = [chat('c1', { updatedAt: 5 }), chat('c2', { updatedAt: 9 })]
  views = 0
  store = new WebPickStore({ file, now: () => clock, changed: () => views++ })
  let n = 0
  picks = new PickService({
    store: new PickStore(join(root, 'shots')),
    shots: new BrowserShots(join(root, 'shots')),
    attachments: {
      stageBytes: async (name, bytes) => ({
        ok: true,
        attachment: { id: `att-${++n}`, name, mime: 'image/png', size: bytes.length, kind: 'image' }
      }),
      discard: async () => undefined
    },
    browser: () => {
      throw new Error('the agent browser must never open a page of the user’s own')
    },
    items: async () => [],
    running: () => false,
    broadcast: () => undefined,
    chatExists: async (id) => chats.some((c) => c.id === id),
    now: () => clock
  })
  recorder = new WebPickRecorder({
    chats: { get: async (id) => chats.find((c) => c.id === id) ?? null },
    picks,
    secrets: () => ({ values: [SECRET], cards: [] })
  })
  access = new PanelAccess(() => clock)
  const handler = createWebPickHandler({ store, access, limiter: createLimiter({ now: () => clock }), webDir: root })
  // The gate refuses everyone, so what answers here answers on the token alone.
  rig = await startRig({ gate: allowGate(false), webPick: handler })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rig.close()
  await fs.rm(root, { recursive: true, force: true })
})

const call = (
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<Response> =>
  fetch(`${rig.base}/api/webpick/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  })
const pair = async (): Promise<string> => {
  const { secret } = await store.code()
  const res = await call('POST', 'pair', null, { v: WEB_PICK_V, secret, name: 'Chrome on Linux' })
  expect(res.status).toBe(200)
  return ((await res.json()) as { token: string }).token
}
const element = (o: Partial<WebPickElement> = {}): WebPickElement => ({
  role: 'target',
  tag: 'button',
  className: 'cta big',
  selectors: ['#go'],
  box: { x: 1, y: 2, width: 100, height: 20, scrollX: 0, scrollY: 0, viewportWidth: 1280, viewportHeight: 720 },
  html: '<button>Go</button>',
  style: { color: 'rgb(0, 0, 0)', evil: 'x' },
  page: 'https://bank.test/account?session=abc#top',
  image: FAKE_PNG,
  ...o
})
describe('pairing', () => {
  it('takes a code once, keeps only hashes, and tells the open tabs', async () => {
    const { secret } = await store.code()
    const body = { v: WEB_PICK_V, secret, name: 'My\n Chrome' }
    const res = await call('POST', 'pair', null, body)
    const { token } = (await res.json()) as { token: string }
    expect(views).toBe(1)
    expect((await call('POST', 'pair', null, body)).status).toBe(401)
    const raw = await fs.readFile(file, 'utf8')
    expect(raw).not.toContain(token)
    expect(raw).not.toContain(secret)
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    expect((await store.view()).browsers.map((b) => b.name)).toEqual(['My Chrome'])
    // Another process reads the same pairing back.
    expect(await new WebPickStore({ file }).byToken(token)).not.toBeNull()
  })
  it('refuses an expired code and a different version', async () => {
    const { secret } = await store.code()
    expect((await call('POST', 'pair', null, { v: 99, secret, name: 'x' })).status).toBe(409)
    clock += WEB_PICK_CAPS.codeMs
    expect((await call('POST', 'pair', null, { v: WEB_PICK_V, secret, name: 'x' })).status).toBe(401)
  })
  it('removes a browser at once, from Settings or from the extension', async () => {
    const a = await pair()
    const b = await pair()
    await store.remove((await store.view()).browsers[0]!.id)
    expect((await call('POST', 'open', a)).status).toBe(401)
    expect((await call('POST', 'unpair', b)).status).toBe(200)
    expect((await call('POST', 'open', b)).status).toBe(401)
    expect((await store.view()).browsers).toEqual([])
  })
})

describe('the extension this server offers', () => {
  const opened = async (token: string): Promise<unknown> => (await call('POST', 'open', token)).json()
  it('names its build at every open, read afresh', async () => {
    const token = await pair()
    await fs.writeFile(join(root, WEB_PICK_BUILD_FILE), JSON.stringify({ build: '0.9.1 (abc)' }))
    expect(await opened(token)).toMatchObject({ v: WEB_PICK_V, build: '0.9.1 (abc)' })
    await fs.writeFile(join(root, WEB_PICK_BUILD_FILE), JSON.stringify({ build: '0.9.2 (def)' }))
    expect(await opened(token)).toMatchObject({ build: '0.9.2 (def)' })
  })
  it('still opens when the build is missing or unreadable', async () => {
    const token = await pair()
    expect(await opened(token)).toEqual({ v: WEB_PICK_V, code: expect.any(String) })
    for (const bad of ['{', 'null', '{"build":7}']) {
      await fs.writeFile(join(root, WEB_PICK_BUILD_FILE), bad)
      expect(await opened(token)).toEqual({ v: WEB_PICK_V, code: expect.any(String) })
    }
  })
})

describe('who may call', () => {
  it('slows down guessing', async () => {
    for (let i = 0; i < 3; i++) expect((await call('POST', 'open', 'x'.repeat(43))).status).toBe(401)
    expect((await call('POST', 'open', 'x'.repeat(43))).status).toBe(429)
  })
  it('refuses a website, and a website cannot lock the extension out', async () => {
    const token = await pair()
    for (let i = 0; i < 12; i++) {
      expect((await call('POST', 'pair', null, {}, { Origin: 'https://evil.test' })).status).toBe(403)
      expect((await call('POST', 'pair', null, {}, { 'Content-Type': 'text/plain' })).status).toBe(400)
      expect((await call('POST', 'open', null)).status).toBe(401)
    }
    expect((await call('POST', 'open', token, undefined, { Origin: 'chrome-extension://abc' })).status).toBe(200)
  })
  it('opens nothing else', async () => {
    const token = await pair()
    expect((await call('GET', 'chats', token)).status).toBe(404)
    expect((await fetch(`${rig.base}/api/attachments/stage`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401)
  })
})

describe('opening the panel', () => {
  it('gives a code that works once, for this browser', async () => {
    const res = await call('POST', 'open', await pair())
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    const { code } = (await res.json()) as { code: string }
    const session = access.redeem(code)
    expect(access.browserOf(session)).toBe((await store.view()).browsers[0]!.id)
    expect(access.redeem(code)).toBeNull()
  })
})

describe('a picked element', () => {
  const block = async (ids: { id: string }[]): Promise<{ block?: string; noImage?: true; withheld?: true }> =>
    (
      await picks.forSend(
        'c1',
        'm1',
        'Fix this',
        ids.map(({ id }) => ({ id, role: 'target' as const })),
        true
      )
    ).marks[0]!
  it('is kept with its address cut, and only known styles', async () => {
    const mark = await block([await recorder.record('c1', element())])
    expect(mark.block).toContain(
      "Target 1: button.cta 100×20 on https://bank.test/account (in the user's own browser, image: target-1.png)"
    )
    expect(mark.block).not.toContain('session=abc')
    expect(mark.block).not.toContain('evil')
  })
  it('never makes the agent browser open the page again', async () => {
    await block([await recorder.record('c1', element())])
    picks.idle('c1')
    expect(await picks.list('c1')).toEqual([])
  })
  it('is scrubbed of the vault’s secrets, and says a left-out picture is the user’s choice', async () => {
    const mark = await block([await recorder.record('c1', element({ html: `<p>${SECRET}</p>`, image: null }))])
    expect(mark.block).not.toContain(SECRET)
    expect(mark.block).toContain('image left out by the user')
    expect(mark).toMatchObject({ noImage: true, withheld: true })
  })
  it('leaves nothing behind when its message was refused, unless it went with one', async () => {
    const kept = await recorder.record('c1', element())
    await block([kept])
    const dropped = await recorder.record('c1', element())
    await recorder.discard('c1', [kept.id, dropped.id])
    const pngs = (await fs.readdir(join(root, 'shots', 'c1'))).filter((f) => f.endsWith('.png'))
    expect(pngs).toHaveLength(1)
    expect(pngs[0]).toContain(kept.id)
    await expect(recorder.discard('c1', ['../../etc'])).rejects.toThrow()
  })
  it('is refused in a chat that takes none, and when it is malformed', async () => {
    chats.push(
      chat('site', { embed: { embedId: 'e', visitorId: 'v' } }),
      chat('asked', { asked: {} as never }),
      chat('old', { archivedAt: 5 })
    )
    for (const id of ['site', 'asked', 'old', 'none']) await expect(recorder.record(id, element()), id).rejects.toThrow(WEB_PICK_TEXT.chat)
    const bad = [
      null,
      {},
      element({ page: 'file:///etc/passwd' }),
      element({ image: Buffer.from('<svg/>').toString('base64') }),
      { ...element(), extra: 1 }
    ]
    for (const e of bad) await expect(recorder.record('c1', e)).rejects.toThrow(WEB_PICK_TEXT.element)
  })
})
