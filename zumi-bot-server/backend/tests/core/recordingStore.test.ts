import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { RECORDINGS_MAX, RECORDING_STEPS_MAX, type BrowserAction, type BrowserRecording } from '@zumibot/shared/browserRecording'
import { RecordingStore, recordingTitle, isEmptyDraft } from '../../src/core/browser/recordingStore'

let dir: string
let file: string
let clock: number
let n: number
let logs: string[]
let store: RecordingStore

const click = (name: string): BrowserAction => ({ op: 'click', target: { role: 'button', name, nth: 0 } })
const draft = (agent = 'a', over: Partial<Omit<BrowserRecording, 'id' | 'createdAt'>> = {}) => ({
  agent,
  title: 'T',
  startUrl: 'https://shop.test/',
  steps: [click('Save')],
  ...over
})
const raw = async () => JSON.parse(await fs.readFile(file, 'utf8')) as { v: number; recordings: BrowserRecording[] }

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-recordings-'))
  file = join(dir, 'browser-recordings.json')
  clock = 1_000
  n = 0
  logs = []
  store = new RecordingStore(file, { now: () => ++clock, newId: () => `r${++n}`, log: (m) => void logs.push(m) })
})
afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

describe('RecordingStore', () => {
  it('reads a missing file as empty', async () => {
    expect(await store.list()).toEqual([])
    expect(await store.get('x')).toBeNull()
  })

  it('adds with an id and a time, lists newest first, writes 0600', async () => {
    const a = await store.add(draft('a', { title: 'one' }))
    const b = await store.add(draft('a', { title: 'two' }))
    expect(a).toMatchObject({ id: 'r1', title: 'one', agent: 'a' })
    expect(typeof a.createdAt).toBe('number')
    expect((await store.list()).map((r) => r.id)).toEqual([b.id, a.id])
    expect(await store.get('r1')).toEqual(a)
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
  })

  it('the 21st add drops the oldest', async () => {
    for (let i = 0; i < RECORDINGS_MAX + 1; i++) await store.add(draft('a', { title: `t${i}` }))
    const list = await store.list()
    expect(list).toHaveLength(RECORDINGS_MAX)
    expect(list.at(-1)!.title).toBe('t1')
    expect(await store.get('r1')).toBeNull()
  })

  it('refuses a draft over 200 steps, or with a step that is not an action', async () => {
    await expect(store.add(draft('a', { steps: Array.from({ length: RECORDING_STEPS_MAX + 1 }, () => click('x')) }))).rejects.toThrow()
    await expect(
      store.add(draft('a', { steps: [{ op: 'type', target: { role: 'textbox', name: 'x', nth: 0 }, text: 't', value: 's' } as never] }))
    ).rejects.toThrow()
    expect(await store.list()).toEqual([])
  })

  it('skips an entry with a stray key in a step on read, and logs its id only', async () => {
    const good = await store.add(draft('a'))
    const f = await raw()
    f.recordings.push({
      ...good,
      id: 'bad',
      steps: [{ op: 'type', target: { role: 'textbox', name: 'P', nth: 0 }, text: 'x', value: 'hunter22' } as never]
    })
    await fs.writeFile(file, JSON.stringify(f))
    expect((await store.list()).map((r) => r.id)).toEqual([good.id])
    expect(logs.join('\n')).toContain('bad')
    expect(logs.join('\n')).not.toContain('hunter22')
  })

  it('skips an entry with unusable fields and survives garbage', async () => {
    await fs.writeFile(
      file,
      JSON.stringify({
        v: 1,
        recordings: [{ id: 5 }, null, 'x', { id: 'a', agent: 'a', createdAt: 1, title: 'T', startUrl: 'u', steps: 'no' }]
      })
    )
    expect(await store.list()).toEqual([])
    await fs.writeFile(file, 'not json')
    expect(await store.list()).toEqual([])
    expect((await fs.readdir(dir)).some((n) => n.startsWith('browser-recordings.json.corrupt-'))).toBe(true)
  })

  it('a file that is not JSON is moved aside, named in the log, and the next add keeps that copy', async () => {
    await fs.writeFile(file, 'hunter22 {not json')
    const r = await store.add(draft('a'))
    const aside = (await fs.readdir(dir)).filter((n) => n.startsWith('browser-recordings.json.corrupt-'))
    expect(aside).toHaveLength(1)
    expect(await fs.readFile(join(dir, aside[0]), 'utf8')).toBe('hunter22 {not json')
    expect((await store.list()).map((x) => x.id)).toEqual([r.id])
    expect(logs.join('\n')).toContain(aside[0])
    expect(logs.join('\n')).not.toContain('hunter22')
    // A JSON file of the wrong shape is moved aside too.
    await fs.writeFile(file, JSON.stringify({ v: 1, recordings: 'no' }))
    await store.add(draft('a'))
    expect((await fs.readdir(dir)).filter((n) => n.startsWith('browser-recordings.json.corrupt-'))).toHaveLength(2)
  })

  it('a file that cannot be read throws and nothing is written over it', async () => {
    // A folder in its place reads as EISDIR: neither empty nor corrupt.
    await fs.mkdir(file)
    await expect(store.list()).rejects.toThrow()
    await expect(store.add(draft('a'))).rejects.toThrow()
    await expect(store.remove('x')).rejects.toThrow()
    await expect(store.renameAgent('a', 'b')).rejects.toThrow()
    await expect(store.removeAgents(['a'])).rejects.toThrow()
    expect((await fs.stat(file)).isDirectory()).toBe(true)
    expect((await fs.readdir(dir)).filter((n) => n !== 'browser-recordings.json')).toEqual([])
    // Once it can be read again, the queue works.
    await fs.rm(file, { recursive: true })
    await expect(store.add(draft('a'))).resolves.toBeDefined()
  })

  it('update replaces steps and title, re-parsing every step', async () => {
    const r = await store.add(draft('a'))
    const u = await store.update(r.id, [click('Other')], '  New title ')
    expect(u).toMatchObject({ id: r.id, title: 'New title', steps: [click('Other')], createdAt: r.createdAt })
    expect((await raw()).recordings[0].title).toBe('New title')
    await expect(store.update(r.id, [{ op: 'nope' } as never], 'x')).rejects.toThrow()
    await expect(store.update(r.id, [], '   ')).rejects.toThrow()
    await expect(store.update('missing', [], 'x')).rejects.toThrow('Recording not found')
    expect((await store.get(r.id))!.title).toBe('New title')
  })

  it('remove deletes one and ignores an unknown id', async () => {
    const a = await store.add(draft('a'))
    const b = await store.add(draft('a'))
    await store.remove(a.id)
    await store.remove('missing')
    expect((await store.list()).map((r) => r.id)).toEqual([b.id])
  })

  it('renameAgent moves every recording of the agent', async () => {
    await store.add(draft('old'))
    await store.add(draft('other'))
    await store.renameAgent('old', 'new')
    expect((await store.list()).map((r) => r.agent).sort()).toEqual(['new', 'other'])
    expect(store.agents().sort()).toEqual(['new', 'other'])
  })

  it('removeAgents deletes their recordings', async () => {
    await store.add(draft('a'))
    await store.add(draft('b'))
    await store.add(draft('c'))
    await store.removeAgents(['a', 'c'])
    expect((await store.list()).map((r) => r.agent)).toEqual(['b'])
    await store.removeAgents([])
  })

  it('serialises writes: concurrent adds all land', async () => {
    await Promise.all([store.add(draft('a')), store.add(draft('a')), store.add(draft('a'))])
    expect(new Set((await store.list()).map((r) => r.id)).size).toBe(3)
  })

  it('a failed write leaves the queue usable', async () => {
    const spy = vi.spyOn(fs, 'mkdir').mockRejectedValueOnce(new Error('disk'))
    await expect(store.add(draft('a'))).rejects.toThrow('disk')
    spy.mockRestore()
    await expect(store.add(draft('a'))).resolves.toBeDefined()
  })
})

describe('recordingTitle / isEmptyDraft', () => {
  const at = Date.UTC(2026, 10, 29, 12)
  it('is the page title and the date', () => {
    expect(recordingTitle('Shop · Login', 'https://shop.test/x', at)).toBe('Shop · Login · 2026-11-29')
  })
  it('falls back to the start URL host, then to a plain word', () => {
    expect(recordingTitle('', 'https://shop.test/x', at)).toBe('shop.test · 2026-11-29')
    expect(recordingTitle(undefined, 'about:blank', at)).toBe('Browser recording · 2026-11-29')
  })
  it('caps a long page title', () => {
    expect(recordingTitle('x'.repeat(500), '', at).length).toBeLessThanOrEqual(120)
  })
  it('a draft with no steps, or only an open, is empty', () => {
    expect(isEmptyDraft([])).toBe(true)
    expect(isEmptyDraft([{ op: 'open', url: 'https://x.test/' }])).toBe(true)
    expect(isEmptyDraft([{ op: 'open', url: 'https://x.test/' }, click('a')])).toBe(false)
    expect(isEmptyDraft([{ op: 'reload' }])).toBe(false)
  })
})
