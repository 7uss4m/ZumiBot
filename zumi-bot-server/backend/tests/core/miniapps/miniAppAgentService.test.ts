import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import {
  MINIAPP_CREATE_TOOL,
  MINIAPP_DATA_MAX,
  MINIAPP_GET_TOOL,
  MINIAPP_LIST_TOOL,
  MINIAPP_PROBE_REFUSAL,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_SET_REFRESH_TOOL,
  MINIAPP_UPDATE_TOOL,
  isMiniAppConfirmOnly,
  withMiniAppTools,
  type MiniAppDataChanged
} from '@zumibot/shared/miniApps'
import { MiniAppAgentService } from '../../../src/core/miniapps/miniAppAgentService'
import { MiniAppIpcClient, serveMiniAppIpc } from '../../../src/core/miniapps/miniAppIpc'
import { MINIAPP_ASK_SETTINGS, parseMiniAppCall } from '../../../src/core/miniapps/miniAppTools'
import { MINIAPP_SYSTEM } from '../../../src/core/miniapps/miniAppPrompt'
import { MiniAppStore } from '../../../src/core/miniapps/miniAppStore'
import { ChatStore } from '../../../src/core/store/chatStore'

let dir: string
let store: MiniAppStore
let chats: ChatStore
let appsChanged: ReturnType<typeof vi.fn<() => void>>
let dataChanged: ReturnType<typeof vi.fn<(e: MiniAppDataChanged) => void>>
let service: MiniAppAgentService
let clock: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-agent-'))
  clock = 2000
  let seq = 0
  store = new MiniAppStore(
    dir,
    () => ++clock,
    () => `app-${++seq}`
  )
  chats = new ChatStore(dir, () => ++clock)
  appsChanged = vi.fn<() => void>()
  dataChanged = vi.fn<(e: MiniAppDataChanged) => void>()
  service = new MiniAppAgentService({
    apps: store,
    chats,
    miniAppsChanged: appsChanged,
    miniAppDataChanged: dataChanged
  })
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('miniAppTools & shared helpers', () => {
  it('parses valid calls and rejects malformed arguments', () => {
    expect(parseMiniAppCall('miniapps_list', {})).toEqual({ op: 'miniapps_list' })
    expect(() => parseMiniAppCall('miniapps_list', { extra: 1 })).toThrow(/Invalid mini-app call/i)

    expect(parseMiniAppCall('miniapps_get', { id: 'app-1' })).toEqual({ op: 'miniapps_get', id: 'app-1' })
    expect(() => parseMiniAppCall('miniapps_get', { id: '../bad' })).toThrow(/Invalid mini-app call/i)

    expect(parseMiniAppCall('miniapps_set_data', { id: 'app-1', json: { a: 1 } })).toEqual({
      op: 'miniapps_set_data',
      id: 'app-1',
      json: { a: 1 }
    })
    expect(() => parseMiniAppCall('miniapps_set_data', { id: 'app-1' })).toThrow(/Invalid mini-app call/i)

    expect(parseMiniAppCall('miniapps_update', { id: 'app-1', code: '<div>v2</div>', title: 'V2' })).toEqual({
      op: 'miniapps_update',
      id: 'app-1',
      code: '<div>v2</div>',
      title: 'V2'
    })
    expect(() => parseMiniAppCall('miniapps_update', { id: 'app-1' })).toThrow(/Invalid mini-app call/i)
  })

  it('marks miniapps_update and miniapps_set_refresh as confirm-only and appends tools via withMiniAppTools', () => {
    expect(isMiniAppConfirmOnly(MINIAPP_UPDATE_TOOL)).toBe(true)
    expect(isMiniAppConfirmOnly(MINIAPP_SET_REFRESH_TOOL)).toBe(true)
    expect(isMiniAppConfirmOnly(MINIAPP_CREATE_TOOL)).toBe(false)
    expect(isMiniAppConfirmOnly(MINIAPP_SET_DATA_TOOL)).toBe(false)
    expect(isMiniAppConfirmOnly(MINIAPP_LIST_TOOL)).toBe(false)
    expect(isMiniAppConfirmOnly(MINIAPP_GET_TOOL)).toBe(false)

    expect(withMiniAppTools(null)).toBeNull()
    expect(withMiniAppTools(['Read'])).toEqual(['Read', MINIAPP_LIST_TOOL, MINIAPP_GET_TOOL])
    expect(withMiniAppTools(['Read', 'Edit'])).toEqual([
      'Read',
      'Edit',
      MINIAPP_LIST_TOOL,
      MINIAPP_GET_TOOL,
      MINIAPP_CREATE_TOOL,
      MINIAPP_SET_DATA_TOOL,
      MINIAPP_UPDATE_TOOL,
      MINIAPP_SET_REFRESH_TOOL
    ])
    expect(MINIAPP_ASK_SETTINGS).toBe(
      JSON.stringify({ permissions: { ask: [MINIAPP_CREATE_TOOL, MINIAPP_SET_DATA_TOOL, MINIAPP_UPDATE_TOOL, MINIAPP_SET_REFRESH_TOOL] } })
    )
    expect(MINIAPP_SYSTEM).toContain('zumibot_miniapps')
    // The exact bridge shapes cost words: without them agents guessed data.get's shape and built blank apps.
    for (const part of ['{value, updatedAt}', 'miniapps_create', 'miniapps_set_refresh', 'lastError', 'default-export']) {
      expect(MINIAPP_SYSTEM).toContain(part)
    }
    expect(MINIAPP_SYSTEM.length).toBeLessThan(1800)
  })
})

describe('MiniAppAgentService', () => {
  it('lists apps with dataUpdatedAt, gets code+data without user state, sets data and updates code with audit and trust reset', async () => {
    const chat = await chats.create('alice', '/work', { title: 'Alice Chat' })
    const app = await store.pin({ title: 'Dashboard', format: 'html', code: '<div>v1</div>', chatId: chat.id, cwd: '/work' })
    await store.setState(app.id, { secretUserPref: 'dark' })
    await store.update(app.id, { trust: { sendPromptChatIds: [chat.id], askChatIds: [chat.id] } })

    const list1 = JSON.parse(await service.agentList())
    expect(list1).toEqual([
      {
        id: app.id,
        title: 'Dashboard',
        format: 'html',
        chat: chat.id,
        updatedAt: expect.any(Number),
        dataUpdatedAt: null
      }
    ])

    const setRes = JSON.parse(await service.agentSetData({ chatId: chat.id, agent: 'alice' }, app.id, { sales: 42 }))
    expect(setRes).toMatchObject({ ok: true, id: app.id, updatedAt: expect.any(Number) })
    expect(dataChanged).toHaveBeenCalledWith({ id: app.id, updatedAt: setRes.updatedAt })

    const got = JSON.parse(await service.agentGet(app.id))
    expect(got).toEqual({
      id: app.id,
      title: 'Dashboard',
      format: 'html',
      code: '<div>v1</div>',
      data: { value: { sales: 42 }, updatedAt: setRes.updatedAt },
      lastError: null,
      refresh: null,
      refreshHow: null
    })
    expect('state' in got).toBe(false)

    const list2 = JSON.parse(await service.agentList())
    expect(list2[0].dataUpdatedAt).toBe(setRes.updatedAt)

    const updRes = JSON.parse(await service.agentUpdate({ chatId: chat.id, agent: 'alice' }, app.id, '<div>v2</div>', 'Dashboard v2'))
    expect(updRes).toMatchObject({ ok: true, id: app.id, title: 'Dashboard v2' })
    expect(appsChanged).toHaveBeenCalledTimes(1)
    expect((await store.get(app.id))?.trust).toEqual({})

    await expect(service.agentSetData({ chatId: chat.id, agent: 'alice' }, app.id, { big: 'x'.repeat(MINIAPP_DATA_MAX) })).rejects.toThrow(
      /data/i
    )
  })

  it('scopes ownedAppIds strictly to creator chat and creator agent (rooms, other chats, routines, old apps, rename)', async () => {
    const aliceChat1 = await chats.create('alice', '/work', { title: 'Alice 1' })
    const aliceChat2 = await chats.create('alice', '/work', { title: 'Alice 2' })
    const routineChat = await chats.create('alice', '/work', { title: 'Routine Chat' })
    const room = await chats.createGroup(['alice', 'bob'], '/work', 'Room')

    const appSingle = await store.pin({
      title: 'Single',
      format: 'html',
      code: '<p>s</p>',
      chatId: aliceChat1.id,
      createdBy: { chatId: aliceChat1.id, agent: 'alice' }
    })
    const appRoom = await store.pin({
      title: 'Room App',
      format: 'html',
      code: '<p>r</p>',
      chatId: room.id,
      createdBy: { chatId: room.id, agent: 'alice' }
    })
    const appLegacySingle = await store.pin({ title: 'Legacy Single', format: 'html', code: '<p>ls</p>', chatId: aliceChat1.id })
    const appLegacyRoom = await store.pin({ title: 'Legacy Room', format: 'html', code: '<p>lr</p>', chatId: room.id })
    await store.pin({ title: 'Orphan', format: 'html', code: '<p>o</p>', chatId: null })

    // Same chat + creator agent -> owned (including legacy single-chat fallback)
    expect([...(await service.ownedAppIds(aliceChat1.id, 'alice'))].sort()).toEqual([appLegacySingle.id, appSingle.id].sort())
    // Same agent in another chat -> NOT owned
    expect([...(await service.ownedAppIds(aliceChat2.id, 'alice'))]).toEqual([])
    // Routine in another chat -> NOT owned
    expect([...(await service.ownedAppIds(routineChat.id, 'alice'))]).toEqual([])
    // Room creator member A -> owns only appRoom (not legacy room app)
    expect([...(await service.ownedAppIds(room.id, 'alice'))]).toEqual([appRoom.id])
    // Room member B -> NOT owned
    expect([...(await service.ownedAppIds(room.id, 'bob'))]).toEqual([])
    expect(appLegacyRoom.id).toBeTruthy()

    // Agent rename updates createdBy.agent + chats and preserves ownership
    await chats.renameAgent('alice', 'alice-v2')
    await store.renameAgent('alice', 'alice-v2')
    expect([...(await service.ownedAppIds(aliceChat1.id, 'alice'))]).toEqual([])
    expect([...(await service.ownedAppIds(aliceChat1.id, 'alice-v2'))].sort()).toEqual([appLegacySingle.id, appSingle.id].sort())
    expect([...(await service.ownedAppIds(room.id, 'alice-v2'))]).toEqual([appRoom.id])
  })
})

describe('serveMiniAppIpc', () => {
  it('routes normal, side, and probe turns with proper gating and refusal text', async () => {
    const chat = await chats.create('alice', '/work', { title: 'Alice' })
    const app = await store.pin({ title: 'Metrics', format: 'html', code: '<p>1</p>', chatId: chat.id })
    const ipc = await serveMiniAppIpc({
      service,
      runtime: { node: process.execPath, miniAppBridgeEntry: '/fake/miniAppBridge.mjs', electronNode: false }
    })
    try {
      const mainTurn = ipc.createMiniAppTurn({ chatId: chat.id, agent: () => 'alice', turn: 't1', approve: async () => ({ allow: true }) })
      expect(mainTurn.args).toContain(MINIAPP_ASK_SETTINGS)
      const mainClient = await MiniAppIpcClient.connect(ipc.socketPath, mainTurn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
      expect(JSON.parse(await mainClient.run({ op: 'miniapps_list' }))).toHaveLength(1)
      expect(JSON.parse(await mainClient.run({ op: 'miniapps_set_data', id: app.id, json: { v: 1 } }))).toMatchObject({ ok: true })
      expect(JSON.parse(await mainClient.run({ op: 'miniapps_update', id: app.id, code: '<p>2</p>' }))).toMatchObject({ ok: true })
      mainClient.close()
      mainTurn.dispose()

      const sideTurn = ipc.createMiniAppTurn({ chatId: chat.id, agent: () => 'alice', turn: 't2', side: true })
      expect(sideTurn.args).not.toContain(MINIAPP_ASK_SETTINGS)
      const sideClient = await MiniAppIpcClient.connect(ipc.socketPath, sideTurn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
      await expect(sideClient.run({ op: 'miniapps_list' })).rejects.toThrow('No tools in a side answer')
      sideClient.close()
      sideTurn.dispose()

      const probeTurn = ipc.createMiniAppTurn({ chatId: chat.id, agent: () => 'alice', turn: 't3', probe: true })
      expect(probeTurn.args).toContain(MINIAPP_ASK_SETTINGS)
      const probeClient = await MiniAppIpcClient.connect(ipc.socketPath, probeTurn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
      expect(JSON.parse(await probeClient.run({ op: 'miniapps_list' }))).toHaveLength(1)
      expect(JSON.parse(await probeClient.run({ op: 'miniapps_get', id: app.id }))).toMatchObject({ id: app.id })
      expect(JSON.parse(await probeClient.run({ op: 'miniapps_set_data', id: app.id, json: { v: 2 } }))).toMatchObject({ ok: true })
      await expect(probeClient.run({ op: 'miniapps_update', id: app.id, code: '<p>3</p>' })).rejects.toThrow(MINIAPP_PROBE_REFUSAL)
      // A scheduled check refreshes data only: no new app or schedule.
      await expect(probeClient.run({ op: 'miniapps_create', title: 'X', format: 'html', code: '<p/>' })).rejects.toThrow(
        MINIAPP_PROBE_REFUSAL
      )
      await expect(probeClient.run({ op: 'miniapps_set_refresh', id: app.id, every: '1h' })).rejects.toThrow(MINIAPP_PROBE_REFUSAL)
      probeClient.close()
      probeTurn.dispose()

      const codexTurn = ipc.createMiniAppTurn({ chatId: chat.id, agent: () => 'alice', turn: 't4', readOnly: true })
      expect(codexTurn.args).not.toContain(MINIAPP_ASK_SETTINGS)
      expect(codexTurn.mcp.fixedEnv.ZUMIBOT_MINIAPPS_READONLY).toBe('1')
      const codexClient = await MiniAppIpcClient.connect(ipc.socketPath, codexTurn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
      expect(JSON.parse(await codexClient.run({ op: 'miniapps_list' }))).toHaveLength(1)
      expect(JSON.parse(await codexClient.run({ op: 'miniapps_get', id: app.id }))).toMatchObject({ id: app.id })
      await expect(codexClient.run({ op: 'miniapps_set_data', id: app.id, json: { v: 3 } })).rejects.toThrow(/read-only|Codex/i)
      await expect(codexClient.run({ op: 'miniapps_update', id: app.id, code: '<p>4</p>' })).rejects.toThrow(/read-only|Codex/i)
      await expect(codexClient.run({ op: 'miniapps_create', title: 'X', format: 'html', code: '<p/>' })).rejects.toThrow(/read-only/i)
      codexClient.close()
      codexTurn.dispose()
    } finally {
      await ipc.close()
    }
  })
})

it('holds Mini-App writes in the IPC server and cancels pending writes when the turn ends', async () => {
  const chat = await chats.create('alice', dir)
  const other = await chats.create('bob', dir)
  const app = await store.pin({ title: 'App', format: 'html', code: '<p>old</p>', chatId: chat.id, messageId: null, cwd: dir })
  const ipc = await serveMiniAppIpc({ service })
  try {
    const approve = vi.fn(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise<{ allow: true } | { allow: false; reason: string }>((resolve) => {
          decide = resolve
          signal.addEventListener('abort', () => resolve({ allow: false, reason: 'Stopped' }), { once: true })
        })
    )
    let decide!: (v: { allow: true } | { allow: false; reason: string }) => void
    const turn = ipc.createMiniAppTurn({ chatId: other.id, agent: () => 'bob', turn: 't', approve })
    const client = await MiniAppIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
    const update = client.run({ op: 'miniapps_update', id: app.id, code: '<p>new</p>' })
    await vi.waitFor(() => expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ toolName: MINIAPP_UPDATE_TOOL })))
    expect((await store.get(app.id))?.code).toBe('<p>old</p>')
    decide({ allow: true })
    await update
    expect((await store.get(app.id))?.code).toBe('<p>new</p>')

    const write = client.run({ op: 'miniapps_set_data', id: app.id, json: { v: 3 } }).catch((err: unknown) => err)
    await vi.waitFor(() => expect(approve).toHaveBeenCalledTimes(2))
    expect(approve.mock.calls[1]?.[0]).toMatchObject({ toolName: MINIAPP_SET_DATA_TOOL })
    turn.dispose()
    expect(await write).toBeInstanceOf(Error)
    expect(approve.mock.calls[1]?.[0].signal.aborted).toBe(true)
    expect(dataChanged).not.toHaveBeenCalled()
    client.close()
  } finally {
    await ipc.close()
  }
})

describe('agent-made apps', () => {
  it('parses create and set_refresh strictly', () => {
    expect(parseMiniAppCall('miniapps_create', { title: 'Cockpit', format: 'jsx', code: 'x', data: { a: 1 } })).toEqual({
      op: 'miniapps_create',
      title: 'Cockpit',
      format: 'jsx',
      code: 'x',
      data: { a: 1 }
    })
    expect(parseMiniAppCall('miniapps_create', { title: 'C', format: 'html', code: 'x' })).not.toHaveProperty('data')
    expect(() => parseMiniAppCall('miniapps_create', { title: 'C', format: 'vue', code: 'x' })).toThrow(/format/)
    expect(() => parseMiniAppCall('miniapps_create', { title: ' ', format: 'html', code: 'x' })).toThrow(/title/)
    expect(() => parseMiniAppCall('miniapps_create', { title: 'C', format: 'html', code: 'x', id: 'a' })).toThrow(/Invalid/)
    expect(parseMiniAppCall('miniapps_set_refresh', { id: 'app-1', every: '1h', how: 'run it' })).toEqual({
      op: 'miniapps_set_refresh',
      id: 'app-1',
      every: '1h',
      how: 'run it'
    })
    expect(parseMiniAppCall('miniapps_set_refresh', { id: 'app-1', every: null })).toEqual({
      op: 'miniapps_set_refresh',
      id: 'app-1',
      every: null
    })
    expect(() => parseMiniAppCall('miniapps_set_refresh', { id: 'app-1', every: '5m' })).toThrow(/every/)
    expect(() => parseMiniAppCall('miniapps_set_refresh', { id: 'app-1', every: '1h', how: 'x'.repeat(2001) })).toThrow(/how/)
  })

  it('create pins an app owned by the caller in its chat folder, with its first feed', async () => {
    const chat = await chats.create('alice', '/work/rel', { title: 'Release' })
    const res = JSON.parse(
      await service.agentCreate({ chatId: chat.id, agent: 'alice' }, { title: 'Cockpit', format: 'jsx', code: 'x', data: { n: 1 } })
    )
    expect(res).toMatchObject({ ok: true, id: expect.any(String), title: 'Cockpit', dataUpdatedAt: expect.any(Number) })
    const app = await store.get(res.id)
    expect(app).toMatchObject({ chatId: chat.id, cwd: '/work/rel', messageId: null, createdBy: { chatId: chat.id, agent: 'alice' } })
    expect((await store.getData(res.id))?.value).toEqual({ n: 1 })
    expect(await service.ownedAppIds(chat.id, 'alice')).toContain(res.id)
    expect(appsChanged).toHaveBeenCalledTimes(1)
    expect(dataChanged).toHaveBeenCalledWith({ id: res.id, updatedAt: res.dataUpdatedAt })
  })

  it('create leaves no app behind when its first feed is refused', async () => {
    const chat = await chats.create('alice', '/work', { title: 'A' })
    const big = 'x'.repeat(MINIAPP_DATA_MAX + 10)
    await expect(
      service.agentCreate({ chatId: chat.id, agent: 'alice' }, { title: 'T', format: 'html', code: 'x', data: big })
    ).rejects.toThrow()
    expect(await store.list()).toEqual([])
    await expect(service.agentCreate({ chatId: 'gone', agent: 'alice' }, { title: 'T', format: 'html', code: 'x' })).rejects.toThrow(
      /Chat not found/
    )
  })

  it('set_refresh saves the recipe and schedules, only for the chat and agent that made the app', async () => {
    const chat = await chats.create('alice', '/work', { title: 'A' })
    const other = await chats.create('alice', '/work', { title: 'B' })
    const { id } = JSON.parse(await service.agentCreate({ chatId: chat.id, agent: 'alice' }, { title: 'T', format: 'html', code: 'x' }))
    await expect(service.agentSetRefresh({ chatId: chat.id, agent: 'alice' }, id, '1h', 'run')).rejects.toThrow(/not available/)
    const setRefresh = vi.fn(async (appId: string, every: '15m' | '1h' | '6h' | 'daily' | null, _tz?: string, how?: string) => {
      const saved = await store.update(appId, {
        refresh: every ? { routineId: 'r1', every } : null,
        ...(how !== undefined ? { refreshHow: how } : {})
      })
      return saved!
    })
    service.attachRefresh({ setRefresh })
    await expect(service.agentSetRefresh({ chatId: other.id, agent: 'alice' }, id, '1h', 'run')).rejects.toThrow(/Only the chat/)
    const res = JSON.parse(await service.agentSetRefresh({ chatId: chat.id, agent: 'alice' }, id, '1h', ' python3 -I feed.py '))
    expect(res).toEqual({ ok: true, id, every: '1h', refreshHow: 'python3 -I feed.py' })
    expect(setRefresh).toHaveBeenCalledWith(id, '1h', undefined, ' python3 -I feed.py ')
    expect(JSON.parse(await service.agentGet(id))).toMatchObject({ refresh: { every: '1h' }, refreshHow: 'python3 -I feed.py' })
  })

  it('a reported widget error reaches miniapps_get and new code clears it', async () => {
    const app = await store.pin({ title: 'T', format: 'html', code: '<p>1</p>' })
    const before = (await store.get(app.id))!.updatedAt
    expect(await store.setError(app.id, 'TypeError: x is undefined')).toBe(true)
    expect(JSON.parse(await service.agentGet(app.id)).lastError).toMatchObject({
      message: 'TypeError: x is undefined',
      at: expect.any(Number)
    })
    expect((await store.get(app.id))!.updatedAt).toBe(before)
    expect(await store.setError('nope', 'x')).toBe(false)
    await store.update(app.id, { title: 'Same code' })
    expect((await store.get(app.id))!.lastError).toBeDefined()
    await store.update(app.id, { code: '<p>2</p>' })
    expect(JSON.parse(await service.agentGet(app.id)).lastError).toBeNull()
    await store.setError(app.id, 'again')
    await store.setError(app.id, null)
    expect((await store.get(app.id))!.lastError).toBeUndefined()
  })
})

describe('MiniAppAgentService turn touches', () => {
  it('keeps what a main turn did, once per app, and drops it once taken', async () => {
    const chat = await chats.create('alice', '/work', { title: 'A' })
    const caller = { chatId: chat.id, agent: 'alice', turn: 't1' }
    const made = JSON.parse(await service.agentCreate(caller, { title: 'Made', format: 'html', code: 'x' }))
    // Fed and renamed in the same turn: still one "created" entry, under its new title.
    await service.agentSetData(caller, made.id, { n: 1 })
    await service.agentUpdate(caller, made.id, 'y', 'Made v2')
    const old = await store.pin({ title: 'Old', format: 'html', code: 'x', chatId: chat.id, messageId: null, cwd: '/work' })
    await service.agentSetData(caller, old.id, { n: 2 })
    await service.agentUpdate(caller, old.id, 'z')
    expect(service.takeTouch('t1')).toEqual({
      created: [{ id: made.id, title: 'Made v2' }],
      edited: [{ id: old.id, title: 'Old' }],
      data: [],
      refresh: []
    })
    expect(service.takeTouch('t1')).toBeNull()
  })

  it('records nothing without a turn (a probe or side run)', async () => {
    const chat = await chats.create('alice', '/work', { title: 'A' })
    const { id } = JSON.parse(await service.agentCreate({ chatId: chat.id, agent: 'alice' }, { title: 'T', format: 'html', code: 'x' }))
    await service.agentSetData({ chatId: chat.id, agent: 'alice', probe: true }, id, { n: 1 })
    expect(service.takeTouch('t1')).toBeNull()
  })

  it('passes only a main turn from the IPC owner to the service', async () => {
    const seen: unknown[] = []
    const fake = {
      agentList: async () => '[]',
      agentGet: async () => '{}',
      agentSetData: async (caller: unknown) => (seen.push(caller), '{}'),
      agentUpdate: async () => '{}',
      agentCreate: async () => '{}',
      agentSetRefresh: async () => '{}',
      ownedAppIds: async () => new Set(['app-1'])
    }
    const ipc = await serveMiniAppIpc({
      service: fake,
      runtime: { node: process.execPath, miniAppBridgeEntry: '/fake/miniAppBridge.mjs', electronNode: false }
    })
    try {
      for (const extra of [{}, { probe: true as const }]) {
        const turn = ipc.createMiniAppTurn({ chatId: 'c', agent: () => 'alice', turn: 'T', ...extra })
        const client = await MiniAppIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_MINIAPPS_CAPABILITY!)
        await client.run({ op: 'miniapps_set_data', id: 'app-1', json: 1 })
        client.close()
        turn.dispose()
      }
    } finally {
      await ipc.close()
    }
    expect(seen).toEqual([
      { chatId: 'c', agent: 'alice', turn: 'T' },
      { chatId: 'c', agent: 'alice', probe: true }
    ])
  })
})
