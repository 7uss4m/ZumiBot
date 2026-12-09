import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { MINIAPP_APPS_MAX, MINIAPP_CODE_MAX, MINIAPP_DATA_MAX, MINIAPP_STATE_MAX, MINIAPP_TITLE_MAX } from '@zumibot/shared/miniApps'
import { MiniAppStore } from '../../../src/core/miniapps/miniAppStore'

let dir: string
let clock: number
let seq: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapps-'))
  clock = 1000
  seq = 0
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const makeStore = () =>
  new MiniAppStore(
    dir,
    () => ++clock,
    () => `app-${++seq}`
  )

describe('MiniAppStore', () => {
  it('pin persists to <dataDir>/miniapps.json and round-trips through list/get', async () => {
    const store = makeStore()
    const pinned = await store.pin({
      title: '  Sales CSV Explorer  ',
      format: 'html',
      code: '<h1>Hello</h1>',
      chatId: 'chat-1',
      messageId: 'msg-1',
      cwd: '/work/project'
    })

    expect(pinned).toEqual({
      id: 'app-1',
      title: 'Sales CSV Explorer',
      format: 'html',
      code: '<h1>Hello</h1>',
      chatId: 'chat-1',
      messageId: 'msg-1',
      cwd: '/work/project',
      trust: {},
      createdAt: 1001,
      updatedAt: 1001,
      lastOpenedAt: null
    })

    const raw = JSON.parse(await fs.readFile(join(dir, 'miniapps.json'), 'utf8'))
    expect(raw).toEqual([pinned])

    const reopened = new MiniAppStore(dir)
    expect(await reopened.list()).toEqual([pinned])
    expect(await reopened.get('app-1')).toEqual(pinned)
    expect(await reopened.get('missing')).toBeNull()
  })

  it('pin enforces MINIAPP_CODE_MAX, MINIAPP_TITLE_MAX, and MINIAPP_APPS_MAX', async () => {
    const store = makeStore()
    await expect(store.pin({ title: '   ', format: 'html', code: '<p>x</p>' })).rejects.toThrow(/title/i)
    await expect(store.pin({ title: 'Too Big', format: 'html', code: 'x'.repeat(MINIAPP_CODE_MAX + 1) })).rejects.toThrow(/code/i)
    // Multi-byte UTF-8 over byte limit also fails even if char count <= MINIAPP_CODE_MAX.
    await expect(store.pin({ title: 'UTF8 Big', format: 'html', code: '€'.repeat(Math.ceil((MINIAPP_CODE_MAX + 1) / 3)) })).rejects.toThrow(
      /code/i
    )

    const longTitleApp = await store.pin({
      title: 'A'.repeat(MINIAPP_TITLE_MAX + 25),
      format: 'tsx',
      code: 'x'.repeat(MINIAPP_CODE_MAX)
    })
    expect(longTitleApp.title).toHaveLength(MINIAPP_TITLE_MAX)

    for (let i = 1; i < MINIAPP_APPS_MAX; i++) {
      await store.pin({ title: `App ${i}`, format: 'html', code: `<p>${i}</p>` })
    }
    expect(await store.list()).toHaveLength(MINIAPP_APPS_MAX)
    await expect(store.pin({ title: 'Overflow', format: 'html', code: '<p>101</p>' })).rejects.toThrow(/limit|max/i)

    expect(await store.remove(longTitleApp.id)).toBe(true)
    const replacement = await store.pin({ title: 'Replacement', format: 'jsx', code: 'export default () => null' })
    expect(replacement.title).toBe('Replacement')
  })

  it('update preserves trust for title/trust/unchanged code and resets trust to {} when code changes', async () => {
    const store = makeStore()
    const app = await store.pin({ title: 'Runner', format: 'html', code: '<button>Go</button>' })

    const trusted = await store.update(app.id, {
      trust: { sendPromptChatIds: ['chat-1'], runWorkflowIds: ['wf-1'] }
    })
    expect(trusted?.trust).toEqual({ sendPromptChatIds: ['chat-1'], runWorkflowIds: ['wf-1'] })

    const renamed = await store.update(app.id, { title: 'Runner v2', lastOpenedAt: 5000 })
    expect(renamed?.title).toBe('Runner v2')
    expect(renamed?.lastOpenedAt).toBe(5000)
    expect(renamed?.trust).toEqual({ sendPromptChatIds: ['chat-1'], runWorkflowIds: ['wf-1'] })

    // Passing identical code keeps trust intact.
    const sameCode = await store.update(app.id, { code: '<button>Go</button>' })
    expect(sameCode?.trust).toEqual({ sendPromptChatIds: ['chat-1'], runWorkflowIds: ['wf-1'] })

    // Changing code resets trust to {}, even if a trust patch is supplied alongside it.
    const changedCode = await store.update(app.id, {
      code: '<button>Steal</button>',
      trust: { sendPromptChatIds: ['chat-1'] }
    })
    expect(changedCode?.code).toBe('<button>Steal</button>')
    expect(changedCode?.trust).toEqual({})
    expect((await store.get(app.id))?.trust).toEqual({})

    await expect(store.update(app.id, { code: 'x'.repeat(MINIAPP_CODE_MAX + 1) })).rejects.toThrow(/code/i)
    expect((await store.get(app.id))?.code).toBe('<button>Steal</button>')
    expect(await store.update('missing', { title: 'Nope' })).toBeNull()
  })

  it('setState/getState persists JSON to <dataDir>/miniapps-state/<id>.json, enforces MINIAPP_STATE_MAX, and remove cleans up both', async () => {
    const store = makeStore()
    const app = await store.pin({ title: 'Counter', format: 'html', code: '<div>0</div>' })

    expect(await store.getState(app.id)).toBeNull()

    const state = { count: 42, filters: ['active', 'open'] }
    await store.setState(app.id, state)
    const stateFile = join(dir, 'miniapps-state', `${app.id}.json`)
    expect(JSON.parse(await fs.readFile(stateFile, 'utf8'))).toEqual(state)
    expect(await new MiniAppStore(dir).getState(app.id)).toEqual(state)

    // Enforce MINIAPP_STATE_MAX
    await expect(store.setState(app.id, { big: 'x'.repeat(MINIAPP_STATE_MAX) })).rejects.toThrow(/state/i)
    expect(await store.getState(app.id)).toEqual(state)

    // Unsafe id is rejected
    await expect(store.setState('../escape', { a: 1 })).rejects.toThrow(/id/i)
    expect(await store.getState('../escape')).toBeNull()

    // remove deletes both the app entry and its state file
    expect(await store.remove(app.id)).toBe(true)
    expect(await store.get(app.id)).toBeNull()
    expect(await store.list()).toEqual([])
    await expect(fs.access(stateFile)).rejects.toThrow()
    expect(await store.remove(app.id)).toBe(false)
  })

  it('handles concurrent pins without losing entries and recovers from corrupt JSON', async () => {
    const store = makeStore()
    const pinned = await Promise.all(
      Array.from({ length: 10 }, (_, i) => store.pin({ title: `Concurrent ${i}`, format: 'html', code: `<p>${i}</p>` }))
    )
    expect(pinned).toHaveLength(10)
    expect(await store.list()).toHaveLength(10)

    await fs.writeFile(join(dir, 'miniapps.json'), '{not-json')
    expect(await store.list()).toEqual([])
    const files = await fs.readdir(dir)
    expect(files.some((f) => f.startsWith('miniapps.json.corrupt-'))).toBe(true)
  })

  it('setData/getData persists data feed to <dataDir>/miniapps-data/<id>.json, enforces MINIAPP_DATA_MAX, handles corrupt JSON, and cleans up on clear/remove', async () => {
    const store = makeStore()
    const app = await store.pin({ title: 'Feed App', format: 'html', code: '<div>feed</div>' })

    expect(await store.getData(app.id)).toBeNull()

    const feed = await store.setData(app.id, { items: [1, 2, 3], ok: true })
    expect(feed).toEqual({ value: { items: [1, 2, 3], ok: true }, updatedAt: 1002 })

    const dataFile = join(dir, 'miniapps-data', `${app.id}.json`)
    expect(JSON.parse(await fs.readFile(dataFile, 'utf8'))).toEqual(feed)
    expect(await new MiniAppStore(dir).getData(app.id)).toEqual(feed)

    // Separate from user state
    await store.setState(app.id, { filter: 'all' })
    expect(await store.getState(app.id)).toEqual({ filter: 'all' })
    expect(await store.getData(app.id)).toEqual(feed)

    // Enforce MINIAPP_DATA_MAX (512 KiB)
    expect(MINIAPP_DATA_MAX).toBe(512 * 1024)
    await expect(store.setData(app.id, { big: 'x'.repeat(MINIAPP_DATA_MAX) })).rejects.toThrow(/data/i)
    expect(await store.getData(app.id)).toEqual(feed)

    // Unsafe id is rejected
    await expect(store.setData('../escape', { a: 1 })).rejects.toThrow(/id/i)
    expect(await store.getData('../escape')).toBeNull()

    // Corrupt data file is moved aside and returns null
    await fs.writeFile(dataFile, '{broken')
    expect(await store.getData(app.id)).toBeNull()
    const dataFiles = await fs.readdir(join(dir, 'miniapps-data'))
    expect(dataFiles.some((f) => f.startsWith(`${app.id}.json.corrupt-`))).toBe(true)

    // Re-write then clear with null removes data file
    await store.setData(app.id, { count: 9 })
    expect(await store.setData(app.id, null)).toBeNull()
    expect(await store.getData(app.id)).toBeNull()
    await expect(fs.access(dataFile)).rejects.toThrow()

    // remove deletes app entry, state file, and data file
    await store.setData(app.id, { count: 10 })
    expect(await store.remove(app.id)).toBe(true)
    await expect(fs.access(dataFile)).rejects.toThrow()

    // setData on a missing app rejects with not-found and writes no orphan data file
    await expect(store.setData('missing-app', { orphan: true })).rejects.toThrow(/not found/i)
    await expect(fs.access(join(dir, 'miniapps-data', 'missing-app.json'))).rejects.toThrow()

    // Concurrent remove + setData race leaves no orphan data file
    const app2 = await store.pin({ title: 'Race App', format: 'html', code: '<div>r</div>' })
    const raceFile = join(dir, 'miniapps-data', `${app2.id}.json`)
    const results = await Promise.allSettled([store.remove(app2.id), store.setData(app2.id, { raced: true })])
    expect(results[0]!.status).toBe('fulfilled')
    expect(results[1]!.status).toBe('rejected')
    await expect(fs.access(raceFile)).rejects.toThrow()
  })
})
