import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PICK_ID_RE, PICK_RELOAD_WAIT_MS, PICK_SETTLE_MS, PICK_UNSENT_MS, pickShotName, type PickMark } from '@zumibot/shared/picks'
import { SHOTS_PER_CHAT_MAX } from '@zumibot/shared/browser'
import { BrowserShots, SHOT_REFUSALS } from '../../src/core/browser/browserShots'
import type { CleanPick } from '../../src/core/browser/browserPick'
import { PickService } from '../../src/core/picks/pickService'
import { PickStore } from '../../src/core/picks/pickStore'
import type { Attachment, ChatItem } from '@zumibot/shared/types'
import type { BrowserOwner, BrowserResult } from '../../src/core/browser/types'
import type { PickBrowser } from '../../src/core/picks/pickService'
import { FAKE_PNG } from '../support/fakeBrowser'

const CHAT = 'chat-1'
const element = (over: Partial<CleanPick> = {}): CleanPick => ({
  label: 'button.cta 100×20',
  selectors: ['#go', 'main > button'],
  box: { x: 1, y: 2, width: 100, height: 20, scrollX: 0, scrollY: 40, viewportWidth: 1280, viewportHeight: 720 },
  html: '<button id="go">Go</button>',
  style: { color: 'rgb(0, 0, 0)' },
  url: 'https://x.test/page?token=abc#top',
  title: 'Page',
  base64: FAKE_PNG,
  width: 100,
  height: 20,
  ...over
})

let tmp: string, store: PickStore, shots: BrowserShots, now: number, service: PickService
let staged: { name: string; bytes: Uint8Array }[], discarded: string[], stageFails: boolean
// The browser manager's two calls, as the after-shot makes them, and what the chat looks like to it.
type BrowserCall =
  { op: 'wait'; profileId: string; url: string; since: number; timeoutMs: number } | { op: 'shot'; owner: BrowserOwner; request: unknown }
let calls: BrowserCall[], waitResult: 'loaded' | 'timeout' | 'closed', shotResult: BrowserResult, shotGate: Promise<void> | null
let items: ChatItem[], runningNow: boolean, broadcasts: string[], chatGone: boolean, vaultSecrets: { values: string[]; cards: string[] }
const SHOT_B64 = Buffer.from('after-shot-bytes').toString('base64')
const makeBrowser = (): PickBrowser => ({
  waitForLoad: async (profileId, url, since, timeoutMs) => {
    calls.push({ op: 'wait', profileId, url, since, timeoutMs })
    return waitResult
  },
  pickShot: async (owner, request) => {
    calls.push({ op: 'shot', owner, request })
    await shotGate
    return shotResult
  }
})
let fakeBrowser: PickBrowser = makeBrowser()
beforeEach(async () => {
  tmp = await fs.mkdtemp(join(tmpdir(), 'pick-service-'))
  const root = join(tmp, 'browser-shots')
  store = new PickStore(root)
  shots = new BrowserShots(root)
  now = 1_000_000
  staged = []
  discarded = []
  stageFails = false
  fakeBrowser = makeBrowser()
  calls = []
  waitResult = 'loaded'
  shotResult = { ok: true, data: { base64: SHOT_B64, width: 100, height: 20, matched: 'selector', reopened: false } }
  shotGate = null
  items = []
  runningNow = false
  broadcasts = []
  chatGone = false
  vaultSecrets = { values: [], cards: [] }
  service = new PickService({
    store,
    shots,
    attachments: {
      stageBytes: async (name, bytes) => {
        if (stageFails) return { ok: false, name, error: 'too big' }
        staged.push({ name, bytes })
        const attachment: Attachment = { id: `att-${staged.length}`, name, mime: 'image/png', size: bytes.length, kind: 'image' }
        return { ok: true, attachment }
      },
      discard: async (id) => {
        discarded.push(id)
      }
    },
    browser: () => fakeBrowser,
    items: async () => items,
    running: () => runningNow,
    broadcast: (chatId) => broadcasts.push(chatId),
    chatExists: async () => !chatGone,
    secrets: () => vaultSecrets,
    now: () => now
  })
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

describe('PickService.record', () => {
  it('saves the crop, records the pick and answers a chip with origin and path only', async () => {
    const chip = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    expect(chip).toEqual({ id: expect.stringMatching(PICK_ID_RE), role: 'target', label: 'button.cta 100×20', page: 'https://x.test/page' })
    const path = await shots.pathOf(CHAT, pickShotName(chip.id, 'before'))
    expect(path).not.toBeNull()
    expect((await fs.readFile(path!)).toString('base64')).toBe(FAKE_PNG)
    // The full URL lives in the record only.
    expect(await store.get(CHAT, chip.id)).toMatchObject({
      chatId: CHAT,
      profileId: 'p1',
      agent: 'a',
      url: 'https://x.test/page?token=abc#top',
      title: 'Page',
      label: 'button.cta 100×20',
      selectors: ['#go', 'main > button'],
      createdAt: now
    })
    expect(JSON.stringify(chip)).not.toContain('token')
  })

  it('refuses a chat that is gone, writing nothing (its folder is never made again)', async () => {
    chatGone = true
    await expect(service.record(CHAT, { id: 'p1', agent: 'a' }, element())).rejects.toThrow('no_chat')
    await expect(fs.stat(join(tmp, 'browser-shots', CHAT))).rejects.toThrow()
  })

  it('never keeps the image in the record', async () => {
    const chip = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    expect(JSON.stringify(await store.get(CHAT, chip.id))).not.toContain(FAKE_PNG)
  })

  it('gives every pick its own id', async () => {
    const a = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    const b = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    expect(a.id).not.toBe(b.id)
    expect(await store.list(CHAT)).toHaveLength(2)
  })

  it('prunes unsent picks older than a day first, with their shots, and keeps the rest', async () => {
    const old = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    await shots.save(CHAT, pickShotName(old.id, 'after'), Buffer.from(FAKE_PNG, 'base64'))
    now += PICK_UNSENT_MS / 2
    const kept = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    now += PICK_UNSENT_MS / 2 + 1
    const fresh = await service.record(CHAT, { id: 'p1', agent: 'a' }, element())
    expect((await store.list(CHAT)).map((r) => r.id).sort()).toEqual([kept.id, fresh.id].sort())
    expect(await shots.pathOf(CHAT, pickShotName(old.id, 'before'))).toBeNull()
    expect(await shots.pathOf(CHAT, pickShotName(old.id, 'after'))).toBeNull()
    expect(await shots.pathOf(CHAT, pickShotName(kept.id, 'before'))).not.toBeNull()
  })

  it('passes a shot refusal on unchanged and records nothing at the cap', async () => {
    for (let i = 0; i < SHOTS_PER_CHAT_MAX; i++) await shots.save(CHAT, `s${i}`, Buffer.from(FAKE_PNG, 'base64'))
    await expect(service.record(CHAT, { id: 'p1', agent: 'a' }, element())).rejects.toThrow(SHOT_REFUSALS.many)
    expect(await store.list(CHAT)).toEqual([])
  })

  it('removes the crop again when the record cannot be written', async () => {
    store.add = async () => {
      throw new Error('disk full')
    }
    await expect(service.record(CHAT, { id: 'p1', agent: 'a' }, element())).rejects.toThrow('disk full')
    const dir = join(tmp, 'browser-shots', CHAT)
    expect((await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.png'))).toEqual([])
  })
})

describe('PickService.forSend', () => {
  const pickOne = async (over: Partial<CleanPick> = {}) => (await service.record(CHAT, { id: 'p1', agent: 'a' }, element(over))).id

  it('stages one crop per pick as target-1.png, reference-1.png and freezes a block for each', async () => {
    const a = await pickOne()
    const b = await pickOne({ label: 'div.card 50×50' })
    const c = await pickOne({ label: 'a.link 5×5' })
    const out = await service.forSend(
      CHAT,
      'm1',
      'make it like the card',
      [
        { id: a, role: 'target' },
        { id: b, role: 'reference' },
        { id: c, role: 'target' }
      ],
      true
    )
    expect(staged.map((s) => s.name)).toEqual(['target-1.png', 'reference-1.png', 'target-2.png'])
    expect(Buffer.from(staged[0].bytes).toString('base64')).toBe(FAKE_PNG)
    expect(out.staged).toEqual(['att-1', 'att-2', 'att-3'])
    expect(out.marks).toHaveLength(3)
    expect(out.marks[0]).toEqual<PickMark>({
      id: a,
      role: 'target',
      label: 'button.cta 100×20',
      page: 'https://x.test/page',
      attachmentId: 'att-1',
      block: expect.stringContaining('Target 1: button.cta 100×20 on https://x.test/page (image: target-1.png)')
    })
    expect(out.marks[1].block).toContain('Reference 1: div.card 50×50 on https://x.test/page (image: reference-1.png)')
    expect(out.marks[2].block).toContain('Target 2:')
    // The full URL never reaches the block.
    expect(out.marks.map((m) => m.block).join('')).not.toContain('token')
  })

  it('scrubs the page text again at send, with the secrets the vault holds now', async () => {
    const id = await pickOne({
      label: 'input.hunter2 1×1',
      selectors: ['#hunter2'],
      html: '<input value="hunter2">',
      style: { color: 'hunter2' },
      url: 'https://x.test/hunter2'
    })
    // The secret was added to the vault after the pick was taken.
    vaultSecrets = { values: ['hunter2'], cards: [] }
    const out = await service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], true)
    expect(out.marks[0].block).not.toContain('hunter2')
    expect(out.marks[0].block).toContain('[hidden by vault]')
    expect(JSON.stringify(out.marks[0])).not.toContain('hunter2')
  })

  it('writes the message id, its first 200 characters and the role onto the record', async () => {
    const id = await pickOne()
    await service.forSend(CHAT, 'm1', 'x'.repeat(300), [{ id, role: 'reference' }], true)
    expect(await store.get(CHAT, id)).toMatchObject({ messageId: 'm1', messageText: 'x'.repeat(200), role: 'reference' })
  })

  it('stages nothing and says so in the block when the engine takes no images', async () => {
    const id = await pickOne()
    const out = await service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], false)
    expect(staged).toEqual([])
    expect(out.staged).toEqual([])
    expect(out.marks[0]).toMatchObject({ noImage: true, block: expect.stringContaining('image not sent: this agent cannot take images') })
    expect(out.marks[0].attachmentId).toBeUndefined()
  })

  it('falls back to the text block when a crop cannot be staged', async () => {
    const id = await pickOne()
    stageFails = true
    const out = await service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], true)
    expect(out.marks[0]).toMatchObject({ noImage: true })
    expect(out.staged).toEqual([])
  })

  it('refuses a pick of another chat, an unknown one and one already sent with another message, staging nothing', async () => {
    const id = await pickOne()
    const other = await service.record('chat-2', { id: 'p1', agent: 'a' }, element())
    const gone = 'Picked element is no longer available'
    await expect(service.forSend(CHAT, 'm1', 'go', [{ id: other.id, role: 'target' }], true)).rejects.toThrow(gone)
    await expect(service.forSend(CHAT, 'm1', 'go', [{ id: 'aaaaaaaaaaaa', role: 'target' }], true)).rejects.toThrow(gone)
    await service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], true)
    const second = await pickOne()
    staged.length = 0
    await expect(
      service.forSend(
        CHAT,
        'm2',
        'go',
        [
          { id: second, role: 'target' },
          { id, role: 'target' }
        ],
        true
      )
    ).rejects.toThrow(gone)
    expect(staged).toEqual([])
    expect((await store.get(CHAT, second))?.messageId).toBeUndefined()
  })

  it('lets the same message ask again (a send that failed before it was stored)', async () => {
    const id = await pickOne()
    await service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], false)
    await expect(service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], false)).resolves.toMatchObject({ marks: [{ id }] })
  })

  it('is all or nothing: when a later record cannot be updated, the ones already marked are released and the crops discarded', async () => {
    const a = await pickOne()
    const b = await pickOne()
    const real = store.update.bind(store)
    let calls = 0
    store.update = async (chatId, id, patch) => {
      if (patch.messageId !== undefined && ++calls === 2) throw new Error('disk full')
      return real(chatId, id, patch)
    }
    await expect(
      service.forSend(
        CHAT,
        'm1',
        'go',
        [
          { id: a, role: 'target' },
          { id: b, role: 'target' }
        ],
        true
      )
    ).rejects.toThrow('disk full')
    expect((await store.get(CHAT, a))?.messageId).toBeUndefined()
    expect((await store.get(CHAT, b))?.messageId).toBeUndefined()
    expect(discarded).toEqual(['att-1', 'att-2'])
    store.update = real
    await expect(service.forSend(CHAT, 'm2', 'go', [{ id: a, role: 'target' }], false)).resolves.toMatchObject({ marks: [{ id: a }] })
  })

  it('release frees the picks of a send that never stored its message and discards its crops, leaving other messages alone', async () => {
    const a = await pickOne()
    const b = await pickOne()
    const sent = await service.forSend(CHAT, 'm1', 'go', [{ id: a, role: 'target' }], true)
    await service.forSend(CHAT, 'm0', 'older', [{ id: b, role: 'target' }], false)
    await service.release(CHAT, 'm1', [a, b], sent.staged)
    expect(await store.get(CHAT, a)).not.toHaveProperty('messageId')
    expect(await store.get(CHAT, a)).not.toHaveProperty('messageText')
    expect(await store.get(CHAT, a)).not.toHaveProperty('role')
    // b belongs to another message: untouched.
    expect((await store.get(CHAT, b))?.messageId).toBe('m0')
    expect(discarded).toEqual(sent.staged)
    await expect(service.forSend(CHAT, 'm2', 'go', [{ id: a, role: 'target' }], false)).resolves.toBeDefined()
  })

  it('discards the crops it staged when the record cannot be updated', async () => {
    const id = await pickOne()
    store.update = async () => {
      throw new Error('disk full')
    }
    await expect(service.forSend(CHAT, 'm1', 'go', [{ id, role: 'target' }], true)).rejects.toThrow('disk full')
    expect(discarded).toEqual(['att-1'])
  })
})

describe('PickService after-shot', () => {
  const USER_TS = 500
  const user = (id = 'm1', ts = USER_TS): ChatItem => ({ type: 'user', id, text: 'make it blue', ts })
  const write = (id: string, ts: number, doneTs?: number): ChatItem => ({
    type: 'tool',
    id,
    name: 'Edit',
    input: {},
    result: 'ok',
    isError: false,
    blocked: false,
    ts,
    ...(doneTs !== undefined ? { doneTs } : {}),
    changes: [{ id: `c-${id}`, ts, path: 'a.ts', op: 'update', patch: null, before: null, after: null }]
  })
  const read = (id: string, ts: number): ChatItem => ({
    type: 'tool',
    id,
    name: 'Read',
    input: {},
    result: 'ok',
    isError: false,
    blocked: false,
    ts,
    doneTs: ts + 5
  })
  /** A target sent with message m1; the chat has the message and one file write. */
  const sentTarget = async (over: Partial<CleanPick> = {}, role: 'target' | 'reference' = 'target') => {
    const { id } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element(over))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id, role }], true)
    items = [user(), write('t1', 600, 700)]
    return id
  }
  const afterOf = async (id: string) => (await store.get(CHAT, id))?.after
  const doneOrFailed = (id: string) =>
    vi.waitFor(async () => expect(['done', 'failed']).toContain((await afterOf(id))?.state), { timeout: 2000 })
  const afterBytes = async (id: string) => {
    const path = await shots.pathOf(CHAT, pickShotName(id, 'after'))
    return path === null ? null : (await fs.readFile(path)).toString()
  }

  it('idle waits for a reload after the last write, then shoots', async () => {
    const id = await sentTarget()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    fakeBrowser.waitForLoad = async (...args) => {
      calls.push({ op: 'wait', profileId: args[0], url: args[1], since: args[2], timeoutMs: args[3] })
      await gate
      return 'loaded'
    }
    service.idle(CHAT)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0]).toEqual({
      op: 'wait',
      profileId: 'p1',
      url: 'https://x.test/page?token=abc#top',
      since: 700,
      timeoutMs: PICK_RELOAD_WAIT_MS
    })
    expect((await afterOf(id))?.state).toBe('waiting')
    release()
    await doneOrFailed(id)
    expect(calls[1]).toEqual({
      op: 'shot',
      owner: { profileId: 'p1', chatId: CHAT, turnId: `pick-${id}` },
      request: {
        url: 'https://x.test/page?token=abc#top',
        selectors: ['#go', 'main > button'],
        box: element().box,
        settleMs: PICK_SETTLE_MS
      }
    })
    expect(await afterOf(id)).toMatchObject({ state: 'done', notes: [], at: now })
    expect(await afterBytes(id)).toBe('after-shot-bytes')
    expect(broadcasts.length).toBeGreaterThanOrEqual(3)
    expect(new Set(broadcasts)).toEqual(new Set([CHAT]))
  })

  it('a reload already seen after the last write shoots at once', async () => {
    const id = await sentTarget()
    // Two writes and a read: the latest write counts, by its end time when it has one, else its start.
    items = [user(), write('t1', 600, 900), write('t2', 950), read('t3', 990)]
    waitResult = 'loaded'
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(calls.map((c) => c.op)).toEqual(['wait', 'shot'])
    expect(calls[0]).toMatchObject({ since: 950 })
    expect((await afterOf(id))?.notes).toEqual([])
  })

  it('no reload in 60 s shoots with noReload', async () => {
    const id = await sentTarget()
    waitResult = 'timeout'
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(calls.map((c) => c.op)).toEqual(['wait', 'shot'])
    expect(await afterOf(id)).toMatchObject({ state: 'done', notes: ['noReload'] })
  })

  it('no file writes shoots with noWrites and never waits for a reload', async () => {
    const id = await sentTarget()
    items = [write('older', 100, 200), user(), read('t1', 600)]
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(calls.map((c) => c.op)).toEqual(['shot'])
    expect(await afterOf(id)).toMatchObject({ state: 'done', notes: ['noWrites'] })
  })

  it('closed browser reopens with reopened', async () => {
    const id = await sentTarget()
    waitResult = 'closed'
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(calls.map((c) => c.op)).toEqual(['wait', 'shot'])
    expect(await afterOf(id)).toMatchObject({ state: 'done', notes: ['reopened'] })
  })

  it('notes a box match, a tab the shot had to open, and a later turn that was running', async () => {
    const id = await sentTarget()
    shotResult = { ok: true, data: { base64: SHOT_B64, width: 100, height: 20, matched: 'box', reopened: true } }
    shotGate = (async () => {
      runningNow = true
    })()
    service.idle(CHAT)
    await doneOrFailed(id)
    expect((await afterOf(id))?.notes.sort()).toEqual(['byBox', 'laterTurn', 'reopened'])
  })

  it('lease not granted in 30 s fails with Browser busy and keeps no shot', async () => {
    const id = await sentTarget()
    shotResult = { ok: false, code: 'busy', message: 'Browser busy' }
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(await afterOf(id)).toMatchObject({ state: 'failed', error: 'Browser busy' })
    expect(await afterBytes(id)).toBeNull()
  })

  it('answers any other failure with a fixed sentence, never the browser message', async () => {
    const id = await sentTarget()
    shotResult = { ok: false, code: 'command_failed', message: 'secret page text https://x.test/?token=abc' }
    service.idle(CHAT)
    await doneOrFailed(id)
    const after = await afterOf(id)
    expect(after?.state).toBe('failed')
    expect(after?.error).toBeTruthy()
    expect(JSON.stringify(after)).not.toContain('token')
    // A thrown error is the same.
    const other = await sentTarget()
    items = [user('m1'), write('t1', 600, 700)]
    fakeBrowser.pickShot = async () => {
      throw new Error('boom https://x.test/?token=abc')
    }
    await service.reshoot(CHAT, other)
    expect(JSON.stringify(await afterOf(other))).not.toContain('token')
    expect((await afterOf(other))?.state).toBe('failed')
  })

  it('does not take references, unsent picks, picks that already have a shot, or picks of a message that is gone', async () => {
    const ref = await sentTarget({}, 'reference')
    const unsent = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    const done = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    await service.forSend(CHAT, 'm1', 'again', [{ id: done, role: 'target' }], true)
    await store.update(CHAT, done, { after: { state: 'done', notes: [] } })
    const orphan = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    await service.forSend(CHAT, 'm-gone', 'old', [{ id: orphan, role: 'target' }], true)
    items = [user('m1'), write('t1', 600, 700)]
    service.idle(CHAT)
    await new Promise((r) => setTimeout(r, 50))
    expect(calls).toEqual([])
    expect(await afterOf(ref)).toBeUndefined()
    expect(await afterOf(unsent)).toBeUndefined()
    expect(await afterOf(orphan)).toBeUndefined()
  })

  it('shoots every target in order, one run at a time, and a second idle during a run adds no second shot', async () => {
    const a = await sentTarget()
    const { id: b } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'div.b 1×1' }))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id: b, role: 'target' }], true)
    let release!: () => void
    shotGate = new Promise<void>((r) => (release = r))
    service.idle(CHAT)
    service.idle(CHAT)
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'shot')).toHaveLength(1))
    release()
    await vi.waitFor(async () => expect([(await afterOf(a))?.state, (await afterOf(b))?.state]).toEqual(['done', 'done']))
    expect(calls.filter((c) => c.op === 'shot').map((c) => (c as { owner: BrowserOwner }).owner.turnId)).toEqual([`pick-${a}`, `pick-${b}`])
  })

  it('reshoot skips the reload wait and overwrites the shot', async () => {
    const id = await sentTarget()
    service.idle(CHAT)
    await doneOrFailed(id)
    calls.length = 0
    shotResult = {
      ok: true,
      data: { base64: Buffer.from('second').toString('base64'), width: 1, height: 1, matched: 'selector', reopened: false }
    }
    now += 5000
    await service.reshoot(CHAT, id)
    expect(calls.map((c) => c.op)).toEqual(['shot'])
    expect(await afterBytes(id)).toBe('second')
    expect(await afterOf(id)).toMatchObject({ state: 'done', notes: [], at: now })
  })

  it('reshoot refuses a pick that is not a sent target of this chat', async () => {
    const unsent = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    await expect(service.reshoot(CHAT, unsent)).rejects.toThrow('Picked element is no longer available')
    await expect(service.reshoot(CHAT, 'aaaaaaaaaaaa')).rejects.toThrow('Picked element is no longer available')
    const other = await service.record('chat-2', { id: 'p1', agent: 'a' }, element())
    await expect(service.reshoot(CHAT, other.id)).rejects.toThrow('Picked element is no longer available')
    expect(calls).toEqual([])
  })

  it('replace moves the new pick onto the card and reshoots', async () => {
    const id = await sentTarget()
    service.idle(CHAT)
    await doneOrFailed(id)
    calls.length = 0
    const fresh = await service.record(
      CHAT,
      { id: 'p2', agent: 'b' },
      element({
        label: 'a.new 9×9',
        selectors: ['#new'],
        url: 'https://y.test/other#h',
        title: 'Other',
        base64: Buffer.from('new-before').toString('base64')
      })
    )
    await service.replace(CHAT, id, fresh.id)
    expect(await store.get(CHAT, fresh.id)).toBeNull()
    expect(await shots.pathOf(CHAT, pickShotName(fresh.id, 'before'))).toBeNull()
    expect(await store.get(CHAT, id)).toMatchObject({
      profileId: 'p2',
      agent: 'b',
      url: 'https://y.test/other#h',
      label: 'a.new 9×9',
      selectors: ['#new'],
      messageId: 'm1',
      role: 'target'
    })
    expect((await fs.readFile((await shots.pathOf(CHAT, pickShotName(id, 'before')))!)).toString()).toBe('new-before')
    // Shot at once, on the new page.
    expect(calls.map((c) => c.op)).toEqual(['shot'])
    expect(calls[0]).toMatchObject({
      owner: { profileId: 'p2', turnId: `pick-${id}` },
      request: { url: 'https://y.test/other#h', selectors: ['#new'] }
    })
    expect((await afterOf(id))?.state).toBe('done')
  })

  it('replace refuses a new pick that was sent already, one of another chat, and a card that is not a sent target', async () => {
    const id = await sentTarget()
    const sent = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    await service.forSend(CHAT, 'm2', 'x', [{ id: sent, role: 'target' }], false)
    const other = await service.record('chat-2', { id: 'p1', agent: 'a' }, element())
    const unsent = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    const gone = 'Picked element is no longer available'
    await expect(service.replace(CHAT, id, sent)).rejects.toThrow(gone)
    await expect(service.replace(CHAT, id, other.id)).rejects.toThrow(gone)
    await expect(service.replace(CHAT, unsent, unsent)).rejects.toThrow(gone)
    await expect(service.replace(CHAT, 'aaaaaaaaaaaa', unsent)).rejects.toThrow(gone)
    expect(await store.get(CHAT, unsent)).not.toBeNull()
    expect(calls).toEqual([])
  })

  it('list hides cards whose message is gone', async () => {
    const id = await sentTarget()
    expect(await service.list(CHAT)).toHaveLength(1)
    items = [write('t1', 600, 700)]
    expect(await service.list(CHAT)).toEqual([])
    items = [user('m1'), write('t1', 600, 700)]
    expect((await service.list(CHAT)).map((c) => c.pickId)).toEqual([id])
  })

  it('list answers a card per sent target, newest message first, with origin and path only', async () => {
    const ref = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'div.ref 5×5' }))).id
    const a = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element())).id
    await service.forSend(
      CHAT,
      'm1',
      'first',
      [
        { id: a, role: 'target' },
        { id: ref, role: 'reference' }
      ],
      true
    )
    const b = (await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'p.b 1×1' }))).id
    await service.forSend(CHAT, 'm2', 'second', [{ id: b, role: 'target' }], true)
    await store.update(CHAT, a, { after: { state: 'done', notes: ['byBox'], at: 9 } })
    await store.update(CHAT, b, { after: { state: 'failed', notes: [], error: 'Browser busy' } })
    items = [user('m1', 100), user('m2', 200)]
    const cards = await service.list(CHAT)
    expect(cards.map((c) => c.pickId)).toEqual([b, a])
    expect(cards[1]).toEqual({
      pickId: a,
      messageId: 'm1',
      messageText: 'first',
      label: 'button.cta 100×20',
      page: 'https://x.test/page',
      references: [{ pickId: ref, label: 'div.ref 5×5' }],
      before: `/api/browser-shots/${CHAT}/pick-${a}.png`,
      after: `/api/browser-shots/${CHAT}/pick-${a}-after.png`,
      state: 'done',
      notes: ['byBox'],
      agent: 'a',
      afterAt: 9,
      ts: 100
    })
    expect(cards[0]).toMatchObject({ state: 'failed', error: 'Browser busy', after: null, references: [] })
    expect(JSON.stringify(cards)).not.toContain('token')
    // A target not shot yet is waiting.
    await store.update(CHAT, b, { after: undefined })
    expect((await service.list(CHAT))[0]).toMatchObject({ state: 'waiting', notes: [], after: null })
  })

  it("shotPath serves only the before and after shots of this chat's records", async () => {
    const id = await sentTarget()
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(await service.shotPath(CHAT, pickShotName(id, 'before'))).toBe(await shots.pathOf(CHAT, pickShotName(id, 'before')))
    expect(await service.shotPath(CHAT, pickShotName(id, 'after'))).toBe(await shots.pathOf(CHAT, pickShotName(id, 'after')))
    // A shot an agent kept, a name of the pick shape with no record, another chat's record, and a bad name.
    await shots.save(CHAT, 'home', Buffer.from('x'))
    await shots.save(CHAT, 'pick-aaaaaaaaaaaa', Buffer.from('x'))
    expect(await service.shotPath(CHAT, 'home')).toBeNull()
    expect(await service.shotPath(CHAT, 'pick-aaaaaaaaaaaa')).toBeNull()
    expect(await service.shotPath('chat-2', pickShotName(id, 'before'))).toBeNull()
    expect(await service.shotPath(CHAT, '../pick-x')).toBeNull()
  })

  it('after-shot of a removed chat writes nothing', async () => {
    const id = await sentTarget()
    let release!: () => void
    shotGate = new Promise<void>((r) => (release = r))
    service.idle(CHAT)
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'shot')).toHaveLength(1))
    // The chat is deleted while the browser is shooting.
    await shots.removeChat(CHAT)
    release()
    await new Promise((r) => setTimeout(r, 100))
    await expect(fs.stat(join(tmp, 'browser-shots', CHAT))).rejects.toThrow()
    expect(await store.list(CHAT)).toEqual([])
    expect(id).toBeTruthy()
  })

  it('turns a record left waiting or shooting with no live shot into a failed card, kept, and lets it be shot again', async () => {
    const a = await sentTarget()
    const { id: b } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'div.b 1×1' }))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id: b, role: 'target' }], true)
    // A restart or a kill mid-shot left these behind.
    await store.update(CHAT, a, { after: { state: 'shooting', notes: [] } })
    await store.update(CHAT, b, { after: { state: 'waiting', notes: [] } })
    const cards = await service.list(CHAT)
    expect(cards.map((c) => c.state)).toEqual(['failed', 'failed'])
    expect(cards[0].error).toBe('The after-shot was interrupted')
    expect((await afterOf(a))?.state).toBe('failed')
    expect((await afterOf(b))?.error).toBe('The after-shot was interrupted')
    expect(calls).toEqual([])
    await service.reshoot(CHAT, a)
    expect((await afterOf(a))?.state).toBe('done')
  })

  it('idle settles an interrupted record too, and leaves a shot in flight alone', async () => {
    const stale = await sentTarget()
    await store.update(CHAT, stale, { after: { state: 'shooting', notes: [] } })
    const { id: live } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'div.live 1×1' }))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id: live, role: 'target' }], true)
    let release!: () => void
    shotGate = new Promise<void>((r) => (release = r))
    service.idle(CHAT)
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'shot')).toHaveLength(1))
    expect((await afterOf(stale))?.error).toBe('The after-shot was interrupted')
    // The live one is mid-shot: listing the cards never fails it.
    expect((await service.list(CHAT)).find((c) => c.pickId === live)?.state).toBe('shooting')
    release()
    await vi.waitFor(async () => expect((await afterOf(live))?.state).toBe('done'))
  })

  it('reshoot of a card whose shot is truly in flight does nothing and settles', async () => {
    const id = await sentTarget()
    let release!: () => void
    shotGate = new Promise<void>((r) => (release = r))
    service.idle(CHAT)
    await vi.waitFor(() => expect(calls.filter((c) => c.op === 'shot')).toHaveLength(1))
    await service.reshoot(CHAT, id)
    expect(calls.filter((c) => c.op === 'shot')).toHaveLength(1)
    release()
    await doneOrFailed(id)
  })

  it('waits for the reload once for targets on the same page and the same write, and notes noReload on all', async () => {
    const ids = [await sentTarget()]
    for (const label of ['div.b 1×1', 'div.c 1×1']) {
      const { id } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label }))
      await service.forSend(CHAT, 'm1', 'make it blue', [{ id, role: 'target' }], true)
      ids.push(id)
    }
    waitResult = 'timeout'
    service.idle(CHAT)
    await vi.waitFor(async () => expect((await Promise.all(ids.map(afterOf))).map((a) => a?.state)).toEqual(['done', 'done', 'done']))
    expect(calls.filter((c) => c.op === 'wait')).toHaveLength(1)
    expect(calls.filter((c) => c.op === 'shot')).toHaveLength(3)
    for (const id of ids) expect((await afterOf(id))?.notes).toEqual(['noReload'])
  })

  it('waits again for a target on another page', async () => {
    const a = await sentTarget()
    const { id: b } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ url: 'https://x.test/other' }))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id: b, role: 'target' }], true)
    service.idle(CHAT)
    await vi.waitFor(async () => expect([(await afterOf(a))?.state, (await afterOf(b))?.state]).toEqual(['done', 'done']))
    expect(calls.filter((c) => c.op === 'wait')).toHaveLength(2)
  })

  it('answers a stale profile with a fixed sentence, and a code that names an object property with the general one', async () => {
    const id = await sentTarget()
    shotResult = { ok: false, code: 'stale_profile', message: 'Browser profile no longer exists' }
    service.idle(CHAT)
    await doneOrFailed(id)
    expect((await afterOf(id))?.error).toBe('The browser profile is gone')
    shotResult = { ok: false, code: 'constructor', message: 'x' }
    await service.reshoot(CHAT, id)
    expect((await afterOf(id))?.error).toBe('The after-shot could not be taken')
    shotResult = { ok: false, code: 'toString', message: 'x' }
    await service.reshoot(CHAT, id)
    expect((await afterOf(id))?.error).toBe('The after-shot could not be taken')
  })

  it('keeps its comparison when a message is edited or resent: rebind moves the records to the new message and shoots again', async () => {
    const id = await sentTarget()
    const { id: refId } = await service.record(CHAT, { id: 'p1', agent: 'a' }, element({ label: 'div.ref 2×2' }))
    await service.forSend(CHAT, 'm1', 'make it blue', [{ id: refId, role: 'reference' }], true)
    service.idle(CHAT)
    await doneOrFailed(id)
    // Resend: the message gets a new id, and the old one leaves the visible items.
    items = [user('m2', 800), write('t2', 900, 950)]
    expect(await service.list(CHAT)).toEqual([])
    await service.rebind(CHAT, 'm1', 'm2', 'make it red')
    expect(await store.get(CHAT, id)).toMatchObject({ messageId: 'm2', messageText: 'make it red', role: 'target' })
    expect((await store.get(CHAT, id))?.after).toBeUndefined()
    expect(await store.get(CHAT, refId)).toMatchObject({ messageId: 'm2', role: 'reference' })
    const cards = await service.list(CHAT)
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ pickId: id, messageId: 'm2', messageText: 'make it red', state: 'waiting', after: null })
    expect(cards[0].references.map((r) => r.pickId)).toEqual([refId])
    // The next idle takes the after-shot for the new message.
    calls.length = 0
    service.idle(CHAT)
    await doneOrFailed(id)
    expect(calls.map((c) => c.op)).toEqual(['wait', 'shot'])
    expect(calls[0]).toMatchObject({ since: 950 })
    expect((await afterOf(id))?.state).toBe('done')
    expect(broadcasts.length).toBeGreaterThan(0)
  })

  it('rebind leaves the records of other messages alone and is quiet when the message had none', async () => {
    const id = await sentTarget()
    await service.rebind(CHAT, 'nobody', 'm9')
    await service.rebind(CHAT, 'm1', 'm1')
    expect(await store.get(CHAT, id)).toMatchObject({ messageId: 'm1' })
  })

  it('stops shooting when closed', async () => {
    const id = await sentTarget()
    service.close()
    service.idle(CHAT)
    await new Promise((r) => setTimeout(r, 30))
    expect(calls).toEqual([])
    expect(await afterOf(id)).toBeUndefined()
  })
})
