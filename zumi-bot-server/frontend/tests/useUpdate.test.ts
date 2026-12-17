import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import type { UpdateStatus } from '@zumibot/shared/update'

// The update store's flows over a fake api. React's hook is replaced, so the store runs in node: what it subscribes and
// reads is all the store needs of React.
const h = vi.hoisted(() => ({ api: {} as Record<string, unknown>, subscribe: null as null | ((l: () => void) => () => void) }))
vi.mock('../src/api', () => ({ api: h.api }))
vi.mock('react', () => ({
  useSyncExternalStore: (subscribe: (l: () => void) => () => void, get: () => unknown) => {
    h.subscribe = subscribe
    return get()
  }
}))

const server = (over: Partial<UpdateStatus> = {}): UpdateStatus => ({
  current: '0.8.0',
  availability: 'ok',
  local: true,
  latest: { version: '0.9.0', publishedAt: '', notes: '' },
  newer: true,
  checkedAt: 1,
  checking: false,
  error: null,
  installing: false,
  lastResult: null,
  canRollBack: false,
  minDesktop: '0.8.0',
  ...over
})
const shell = (over: Partial<DesktopUpdateStatus> = {}): DesktopUpdateStatus => ({
  current: '0.8.0',
  latest: null,
  kind: 'deb',
  state: 'idle',
  error: null,
  progress: null,
  ...over
})
const ready = shell({ state: 'available', latest: '0.9.0' })

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
let unsubscribe: (() => void) | null = null

async function open(o: { server?: UpdateStatus; shell?: DesktopUpdateStatus; check?: () => Promise<DesktopUpdateStatus> } = {}) {
  const push = { server: (_: UpdateStatus): void => undefined, shell: (_: DesktopUpdateStatus): void => undefined }
  const update = {
    status: vi.fn(async () => o.server ?? server()),
    check: vi.fn(async () => o.server ?? server()),
    install: vi.fn(async (_: { force: boolean }): Promise<{ started: true } | { busy: number }> => ({ started: true })),
    rollBack: vi.fn(),
    busy: vi.fn(async () => 0),
    onChanged: (cb: typeof push.server) => ((push.server = cb), () => undefined)
  }
  const desktopUpdate = {
    status: vi.fn(async () => o.shell ?? shell()),
    check: vi.fn(o.check ?? (async () => shell())),
    install: vi.fn(async () => undefined),
    onChanged: (cb: typeof push.shell) => ((push.shell = cb), () => undefined)
  }
  Object.assign(h.api, { update, desktop: { desktopUpdate }, connection: { onStatus: () => () => undefined } })
  const store = await import('../src/useUpdate')
  store.useUpdate()
  unsubscribe = h.subscribe!(() => undefined)
  await flush()
  return { store, view: () => store.useUpdate(), update, desktopUpdate, push }
}

beforeEach(() => {
  vi.resetModules()
  const storage = (): object => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('__APP_VERSION__', '0.8.0')
  vi.stubGlobal('localStorage', storage())
  vi.stubGlobal('sessionStorage', storage())
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined })
})
afterEach(() => {
  unsubscribe?.()
  unsubscribe = null
  vi.unstubAllGlobals()
})

describe('a Local server that knows a release before the shell does', () => {
  it('asks the shell to check, once per version, also when that check fails', async () => {
    for (const check of [async () => shell({ error: 'Could not check for updates' }), () => Promise.reject(new Error('Not allowed.'))]) {
      vi.resetModules()
      const t = await open({ check })
      expect(t.desktopUpdate.check).toHaveBeenCalledTimes(1)
      t.push.server(server())
      t.push.shell(shell({ state: 'checking' }))
      t.push.shell(shell())
      await flush()
      expect(t.desktopUpdate.check).toHaveBeenCalledTimes(1)
      expect(t.view().message).toBeNull()
      t.push.server(server({ latest: { version: '0.9.1', publishedAt: '', notes: '' } }))
      await flush()
      expect(t.desktopUpdate.check).toHaveBeenCalledTimes(2)
      unsubscribe?.()
    }
  })
  it('leaves the shell alone on a VPS page', async () => {
    const t = await open({ server: server({ local: false }) })
    await t.store.startUpdate()
    expect(t.desktopUpdate.check).not.toHaveBeenCalled()
    expect(t.update.install).toHaveBeenCalledTimes(1)
  })
  it('Update waits for the shell and installs the app once it has the release', async () => {
    let calls = 0
    // The first check (the page's own) finds nothing yet; the click's does.
    const t = await open({ check: async () => (++calls === 1 ? shell() : ready) })
    await t.store.startUpdate()
    expect(t.desktopUpdate.check).toHaveBeenCalledTimes(2)
    expect(t.desktopUpdate.install).toHaveBeenCalledTimes(1)
    expect(t.update.install).not.toHaveBeenCalled()
    expect(t.view().pending).toBe(false)
  })
  it('Update has a shell with an older release look again', async () => {
    const newer = server({ latest: { version: '0.9.1', publishedAt: '', notes: '' } })
    for (const found of ['0.9.1', '0.9.0']) {
      vi.resetModules()
      let calls = 0
      const t = await open({ server: newer, shell: ready, check: async () => (++calls === 1 ? ready : { ...ready, latest: found }) })
      expect(t.desktopUpdate.check).toHaveBeenCalledTimes(1)
      await t.store.startUpdate()
      expect(t.desktopUpdate.check).toHaveBeenCalledTimes(2)
      // Still the older one: the server's goes ahead.
      expect(t.desktopUpdate.install).toHaveBeenCalledTimes(found === '0.9.1' ? 1 : 0)
      expect(t.update.install).toHaveBeenCalledTimes(found === '0.9.1' ? 0 : 1)
      unsubscribe?.()
    }
  })
  it('Update falls back to the server when the shell finds nothing or cannot check', async () => {
    for (const check of [async () => shell(), () => Promise.reject(new Error('Not allowed.'))]) {
      vi.resetModules()
      const t = await open({ check })
      await t.store.startUpdate()
      expect(t.desktopUpdate.install).not.toHaveBeenCalled()
      expect(t.update.install).toHaveBeenCalledTimes(1)
      expect(t.view()).toMatchObject({ pending: false, message: null, run: { before: '0.8.0' } })
      unsubscribe?.()
    }
  })
  it('a second click while the shell checks does nothing', async () => {
    let answer: (s: DesktopUpdateStatus) => void = () => undefined
    const t = await open({ check: () => new Promise((r) => (answer = r)) })
    const first = t.store.startUpdate()
    expect(t.view().pending).toBe(true)
    await t.store.startUpdate()
    answer(ready)
    await first
    expect(t.desktopUpdate.check).toHaveBeenCalledTimes(2)
    expect(t.desktopUpdate.install).toHaveBeenCalledTimes(1)
    expect(t.update.install).not.toHaveBeenCalled()
  })
  it('frees the buttons when another tab started the server update meanwhile', async () => {
    let answer: (s: DesktopUpdateStatus) => void = () => undefined
    const t = await open({ check: () => new Promise((r) => (answer = r)) })
    const first = t.store.startUpdate()
    t.push.server(server({ installing: true }))
    answer(ready)
    await first
    expect(t.desktopUpdate.install).not.toHaveBeenCalled()
    expect(t.update.install).not.toHaveBeenCalled()
    expect(t.view().pending).toBe(false)
  })
  it('keeps one toast, with the same text, while the shell catches up', async () => {
    const t = await open()
    const before = t.view().toast?.text
    t.push.shell(shell({ state: 'checking' }))
    expect(t.view().toast?.text).toBe(before)
    t.push.shell(ready)
    expect(t.view().toast?.text).toBe(before)
  })
})

describe('installing the desktop app', () => {
  it('asks before it stops running replies', async () => {
    const t = await open({ shell: ready })
    t.update.busy.mockResolvedValue(2)
    await t.store.startUpdate()
    expect(t.desktopUpdate.install).not.toHaveBeenCalled()
    expect(t.view().confirm).toMatchObject({ kind: 'desktop', stage: 'busy' })
    await t.store.answerConfirm(true)
    expect(t.desktopUpdate.install).toHaveBeenCalledTimes(1)
    expect(t.view().confirm).toBeNull()
  })
  it('does not install when the user says no, or when busy() fails', async () => {
    const t = await open({ shell: ready })
    t.update.busy.mockResolvedValueOnce(1)
    await t.store.startUpdate()
    await t.store.answerConfirm(false)
    t.update.busy.mockRejectedValueOnce(new Error('No answer'))
    await t.store.startUpdate()
    expect(t.view().message).toBe('No answer')
    expect(t.desktopUpdate.install).not.toHaveBeenCalled()
  })
  it('shows why the shell refused, and can be tried again', async () => {
    const t = await open({ shell: ready })
    t.desktopUpdate.install.mockRejectedValueOnce(
      new Error("Error invoking remote method 'desktop:update:install': Error: Save your changes first.")
    )
    await t.store.startUpdate()
    expect(t.view()).toMatchObject({ message: 'Save your changes first.', pending: false })
    await t.store.startUpdate()
    expect(t.view().message).toBeNull()
    expect(t.desktopUpdate.install).toHaveBeenCalledTimes(2)
  })
  it('on a VPS page leaves the asking to the shell, and shows a No there as one line', async () => {
    const t = await open({ server: server({ local: false }), shell: ready })
    t.desktopUpdate.install.mockRejectedValueOnce(
      new Error("Error invoking remote method 'desktop:update:install': Error: Update cancelled")
    )
    await t.store.startDesktopUpdate()
    expect(t.update.busy).not.toHaveBeenCalled()
    expect(t.view()).toMatchObject({ message: 'Update cancelled', confirm: null, pending: false, run: null })
    // Nothing was pushed: the offer is still there to take later.
    expect(t.view().desktop).toMatchObject({ state: 'available', latest: '0.9.0', error: null })
  })
  it('a double click installs once', async () => {
    const t = await open({ shell: ready })
    await Promise.all([t.store.startUpdate(), t.store.startUpdate()])
    expect(t.desktopUpdate.install).toHaveBeenCalledTimes(1)
  })
})
