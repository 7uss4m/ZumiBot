import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { Routine, RoutineRun } from '@zumibot/shared/routines'
import { MiniAppRefreshService } from '../../../src/core/miniapps/miniAppRefresh'
import { MiniAppStore } from '../../../src/core/miniapps/miniAppStore'
import { routineEditing } from '../../../src/core/routines/routineEditing'
import { RoutineStore } from '../../../src/core/routines/routineStore'
import { ChatStore } from '../../../src/core/store/chatStore'

let dir: string
let store: MiniAppStore
let chats: ChatStore
let routineStore: RoutineStore
let routineEdit: ReturnType<typeof routineEditing>
let runRoutine: ReturnType<typeof vi.fn<(routine: Routine, via: RoutineRun['via']) => Promise<RoutineRun>>>
let miniAppsChanged: ReturnType<typeof vi.fn<() => void>>
let refreshService: MiniAppRefreshService

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-refresh-'))
  let seq = 0
  let tick = 5000
  store = new MiniAppStore(
    dir,
    () => ++tick,
    () => `app-${++seq}`
  )
  chats = new ChatStore(dir, () => 5000)
  routineStore = new RoutineStore(dir)
  routineEdit = routineEditing({
    store: routineStore,
    scheduler: { rearm: async () => {} },
    changed: () => {},
    newSecret: () => 'sec',
    now: () => 5000,
    chats
  })
  runRoutine = vi.fn<(routine: Routine, via: RoutineRun['via']) => Promise<RoutineRun>>(async (routine): Promise<RoutineRun> => ({
    id: 'run-1',
    routineId: routine.id,
    via: 'manual',
    status: 'running',
    late: false,
    chatId: routine.target.kind === 'chat' ? routine.target.chatId : null,
    messageId: null,
    startedAt: 5000
  }))
  miniAppsChanged = vi.fn<() => void>()
  refreshService = new MiniAppRefreshService({
    apps: store,
    chats,
    routineStore,
    routineEdit,
    routineRunner: { run: runRoutine },
    defaultTimeZone: async () => 'UTC',
    miniAppsChanged
  })
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('MiniAppRefreshService', () => {
  it('creates, updates, triggers, and deletes a quiet routine bound to the Mini-App', async () => {
    const chat = await chats.create('alice', dir, { title: 'Alice Chat' })
    const app = await store.pin({ title: 'Live Metrics', format: 'html', code: '<div/>', chatId: chat.id, cwd: dir })

    // Enable every 15m -> creates quiet routine
    const enabled = await refreshService.setRefresh(app.id, '15m', 'UTC')
    expect(enabled.refresh).toEqual({ routineId: expect.any(String), every: '15m' })
    const routineId = enabled.refresh!.routineId
    const saved1 = await routineStore.get(routineId)
    expect(saved1).toMatchObject({
      id: routineId,
      quiet: true,
      enabled: true,
      target: { kind: 'chat', chatId: chat.id },
      trigger: { kind: 'schedule', schedule: { freq: 'custom', cron: '*/15 * * * *' } }
    })
    expect(saved1!.prompt).toContain('miniapps_set_data')
    expect(miniAppsChanged).toHaveBeenCalledTimes(1)

    // Update to 6h -> reuses same routineId
    const updated = await refreshService.setRefresh(app.id, '6h', 'UTC')
    expect(updated.refresh).toEqual({ routineId, every: '6h' })
    const saved2 = await routineStore.get(routineId)
    expect(saved2?.trigger).toEqual({ kind: 'schedule', schedule: { freq: 'custom', cron: '0 */6 * * *' } })

    // Refresh now -> runs routine manually
    const res = await refreshService.refreshNow(app.id)
    expect(res).toEqual({ runId: 'run-1' })
    expect(runRoutine).toHaveBeenCalledWith(expect.objectContaining({ id: routineId }), 'manual')

    // Turn off -> deletes routine and clears app.refresh
    const off = await refreshService.setRefresh(app.id, null)
    expect(off.refresh).toBeUndefined()
    expect(await routineStore.get(routineId)).toBeNull()
  })

  it('deletes the bound routine on app cleanup and survives agent rename', async () => {
    const chat = await chats.create('alice', dir, { title: 'Alice Chat' })
    const app = await store.pin({ title: 'KPIs', format: 'html', code: '<div/>', chatId: chat.id, cwd: dir })
    const enabled = await refreshService.setRefresh(app.id, 'daily', 'UTC')
    const routineId = enabled.refresh!.routineId

    // Follow rename order: chats before routines; routine stays bound to chatId and runs with renamed agent
    await chats.renameAgent('alice', 'alice-renamed')
    await routineStore.renameAgent('alice', 'alice-renamed')
    expect((await chats.get(chat.id))?.agentName).toBe('alice-renamed')
    expect(await refreshService.refreshNow(app.id)).toEqual({ runId: 'run-1' })

    // Cleanup on app delete removes the bound routine
    await refreshService.cleanupForRemovedApp(enabled)
    expect(await routineStore.get(routineId)).toBeNull()
  })

  it('logs failed routine deletes, keeps app.refresh on setRefresh(null) failure, and reconciles dangling refresh on list and refreshNow', async () => {
    const chat = await chats.create('alice', dir, { title: 'Alice Chat' })
    const app = await store.pin({ title: 'Telemetry', format: 'html', code: '<div/>', chatId: chat.id, cwd: dir })
    const enabled = await refreshService.setRefresh(app.id, '1h', 'UTC')
    const routineId = enabled.refresh!.routineId

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const failingEdit = {
        save: routineEdit.save,
        remove: vi.fn(async () => {
          throw new Error('disk busy')
        })
      }
      const failingSvc = new MiniAppRefreshService({
        apps: store,
        chats,
        routineStore,
        routineEdit: failingEdit,
        routineRunner: { run: runRoutine },
        defaultTimeZone: async () => 'UTC',
        miniAppsChanged
      })

      // setRefresh(null) must log and fail without clearing app.refresh when routine removal fails
      await expect(failingSvc.setRefresh(app.id, null)).rejects.toThrow(/disk busy/)
      expect(errSpy).toHaveBeenCalled()
      expect((await store.get(app.id))?.refresh).toEqual({ routineId, every: '1h' })

      // cleanupForRemovedApp logs and rethrows so app removal fails instead of leaving a running routine behind
      errSpy.mockClear()
      await expect(failingSvc.cleanupForRemovedApp(enabled)).rejects.toThrow(/disk busy/)
      expect(errSpy).toHaveBeenCalled()

      // When routine is deleted elsewhere, refreshNow clears dangling refresh without bumping updatedAt
      const updatedAtBeforeRefreshNow = (await store.get(app.id))!.updatedAt
      await routineStore.remove(routineId)
      miniAppsChanged.mockClear()
      await expect(refreshService.refreshNow(app.id)).rejects.toThrow(/not found/i)
      const afterRefreshNow = (await store.get(app.id))!
      expect(afterRefreshNow.refresh).toBeUndefined()
      expect(afterRefreshNow.updatedAt).toBe(updatedAtBeforeRefreshNow)
      expect(miniAppsChanged).toHaveBeenCalledTimes(1)

      // Re-enable, delete routine elsewhere, then reconcileList clears dangling refresh without bumping updatedAt and broadcasts once
      const enabled2 = await refreshService.setRefresh(app.id, 'daily', 'UTC')
      const updatedAtBeforeReconcile = enabled2.updatedAt
      await routineStore.remove(enabled2.refresh!.routineId)
      miniAppsChanged.mockClear()
      const reconciled = await refreshService.reconcileList(await store.list())
      expect(reconciled[0]!.refresh).toBeUndefined()
      expect(reconciled[0]!.updatedAt).toBe(updatedAtBeforeReconcile)
      const storedAfterReconcile = (await store.get(app.id))!
      expect(storedAfterReconcile.refresh).toBeUndefined()
      expect(storedAfterReconcile.updatedAt).toBe(updatedAtBeforeReconcile)
      expect(miniAppsChanged).toHaveBeenCalledTimes(1)

      // A clean reconcileList does not broadcast
      miniAppsChanged.mockClear()
      await refreshService.reconcileList(await store.list())
      expect(miniAppsChanged).not.toHaveBeenCalled()

      // When routine is already gone, cleanupForRemovedApp and setRefresh(null) both succeed even if remove would fail
      const enabled3 = await refreshService.setRefresh(app.id, '15m', 'UTC')
      await routineStore.remove(enabled3.refresh!.routineId)
      await expect(failingSvc.cleanupForRemovedApp(enabled3)).resolves.toBeUndefined()
      const cleared = await failingSvc.setRefresh(app.id, null)
      expect(cleared.refresh).toBeUndefined()
    } finally {
      errSpy.mockRestore()
    }
  })

  it('refuses enabling refresh for Codex and other non-Claude source chats', async () => {
    const codexChat = await chats.create('codex-agent', dir, { title: 'Codex Chat' })
    const continuedCodexChat = await chats.create('alice', dir, { title: 'Continued Codex', engine: 'codex' })
    const acpChat = await chats.create('acp-agent', dir, { title: 'ACP Chat' })
    const codexApp = await store.pin({ title: 'Codex App', format: 'html', code: '<div/>', chatId: codexChat.id, cwd: dir })
    const continuedApp = await store.pin({
      title: 'Continued App',
      format: 'html',
      code: '<div/>',
      chatId: continuedCodexChat.id,
      cwd: dir
    })
    const acpApp = await store.pin({ title: 'ACP App', format: 'html', code: '<div/>', chatId: acpChat.id, cwd: dir })

    const engineAwareSvc = new MiniAppRefreshService({
      apps: store,
      chats,
      routineStore,
      routineEdit,
      routineRunner: { run: runRoutine },
      defaultTimeZone: async () => 'UTC',
      miniAppsChanged,
      engineOf: async (agent) => (agent === 'codex-agent' ? 'codex' : agent === 'acp-agent' ? 'acp' : 'claude')
    })

    await expect(engineAwareSvc.setRefresh(codexApp.id, '15m', 'UTC')).rejects.toThrow(/claude/i)
    await expect(engineAwareSvc.setRefresh(continuedApp.id, '1h', 'UTC')).rejects.toThrow(/claude/i)
    await expect(engineAwareSvc.setRefresh(acpApp.id, 'daily', 'UTC')).rejects.toThrow(/claude/i)
    expect(await routineStore.list()).toEqual([])
  })

  it('clears refresh, deletes its routine, preserves updatedAt, and broadcasts once in reconcileList when the source agent switches off Claude', async () => {
    const chat = await chats.create('alice', dir, { title: 'Alice Chat' })
    const app = await store.pin({ title: 'Switching App', format: 'html', code: '<div/>', chatId: chat.id, cwd: dir })

    let aliceEngine: 'claude' | 'codex' = 'claude'
    const svc = new MiniAppRefreshService({
      apps: store,
      chats,
      routineStore,
      routineEdit,
      routineRunner: { run: runRoutine },
      defaultTimeZone: async () => 'UTC',
      miniAppsChanged,
      engineOf: async () => aliceEngine
    })

    const enabled = await svc.setRefresh(app.id, '15m', 'UTC')
    const routineId = enabled.refresh!.routineId
    const updatedAtBefore = enabled.updatedAt

    // While still on Claude, reconcileList keeps refresh and routine and does not broadcast
    miniAppsChanged.mockClear()
    const whileClaude = await svc.reconcileList(await store.list())
    expect(whileClaude[0]!.refresh).toEqual({ routineId, every: '15m' })
    expect(await routineStore.get(routineId)).not.toBeNull()
    expect(miniAppsChanged).not.toHaveBeenCalled()

    // Switch agent to Codex -> if routine delete fails, log and keep refresh intact
    aliceEngine = 'codex'
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const failingSvc = new MiniAppRefreshService({
        apps: store,
        chats,
        routineStore,
        routineEdit: {
          save: routineEdit.save,
          remove: vi.fn(async () => {
            throw new Error('disk busy')
          })
        },
        routineRunner: { run: runRoutine },
        defaultTimeZone: async () => 'UTC',
        miniAppsChanged,
        engineOf: async () => aliceEngine
      })
      const afterFailedDelete = await failingSvc.reconcileList(await store.list())
      expect(afterFailedDelete[0]!.refresh).toEqual({ routineId, every: '15m' })
      expect((await store.get(app.id))!.refresh).toEqual({ routineId, every: '15m' })
      expect(errSpy).toHaveBeenCalled()
      expect(miniAppsChanged).not.toHaveBeenCalled()
    } finally {
      errSpy.mockRestore()
    }

    // Normal reconcileList deletes the routine, clears refresh without bumping updatedAt, and broadcasts once
    miniAppsChanged.mockClear()
    const afterSwitch = await svc.reconcileList(await store.list())
    expect(afterSwitch[0]!.refresh).toBeUndefined()
    expect(afterSwitch[0]!.updatedAt).toBe(updatedAtBefore)
    expect(await routineStore.get(routineId)).toBeNull()
    const stored = (await store.get(app.id))!
    expect(stored.refresh).toBeUndefined()
    expect(stored.updatedAt).toBe(updatedAtBefore)
    expect(miniAppsChanged).toHaveBeenCalledTimes(1)
  })

  it('keeps a pinned app refresh while Continue on Codex may still return to Claude', async () => {
    const chat = await chats.create('alice', dir, { title: 'Alice Chat' })
    const app = await store.pin({ title: 'Held App', format: 'html', code: '<div/>', chatId: chat.id, cwd: dir })
    const svc = new MiniAppRefreshService({
      apps: store,
      chats,
      routineStore,
      routineEdit,
      routineRunner: { run: runRoutine },
      defaultTimeZone: async () => 'UTC',
      miniAppsChanged,
      engineOf: async () => 'claude'
    })
    const enabled = await svc.setRefresh(app.id, '1h', 'UTC')
    await chats.update(chat.id, { engine: 'codex', engineReturn: {} })
    const unknown = await svc.reconcileList(await store.list())
    expect(unknown.find((a) => a.id === app.id)?.refresh).toBeUndefined()
    expect(await routineStore.get(enabled.refresh!.routineId)).toBeNull()

    const timed = await chats.create('alice', dir, { title: 'Timed' })
    const timedApp = await store.pin({ title: 'Timed App', format: 'html', code: '<div/>', chatId: timed.id, cwd: dir })
    const timedOn = await svc.setRefresh(timedApp.id, '1h', 'UTC')
    await chats.update(timed.id, { engine: 'codex', engineReturn: { at: 9_000 } })
    const kept = await svc.reconcileList(await store.list())
    expect(kept.find((a) => a.id === timedApp.id)?.refresh).toEqual(timedOn.refresh)
    expect(await routineStore.get(timedOn.refresh!.routineId)).not.toBeNull()

    const stayed = await chats.create('alice', dir, { title: 'Stayed' })
    const stayedApp = await store.pin({ title: 'Stayed App', format: 'html', code: '<div/>', chatId: stayed.id, cwd: dir })
    const stayedOn = await svc.setRefresh(stayedApp.id, '1h', 'UTC')
    await chats.update(stayed.id, { engine: 'codex' })
    const listed = await svc.reconcileList(await store.list())
    expect(listed.find((a) => a.id === stayedApp.id)?.refresh).toBeUndefined()
    expect(await routineStore.get(stayedOn.refresh!.routineId)).toBeNull()
    expect(listed.find((a) => a.id === timedApp.id)?.refresh).toEqual(timedOn.refresh)
  })
})
