import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager, type BrowserManagerDependencies } from '../../src/core/browser/browserManager'
import { BrowserProfileStore } from '../../src/core/browser/profileStore'
import { loadBrowserConfig } from '../../src/core/browser/config'
import type {
  BrowserCommand,
  BrowserHandoff,
  BrowserOwner,
  BrowserRecordMessage,
  BrowserResult,
  BrowserStamp,
  BrowserStatus,
  BrowserViewer,
  RawRecEvent
} from '../../src/core/browser/types'
import { RECORD_NEEDS_VAULT, type BrowserAction } from '@zumibot/shared/browserRecording'
import type { GrantedValue } from '../../src/core/browser/recordingSession'
import type { VaultItem, VaultStatus } from '@zumibot/shared/vault'
import { BrowserLaunchCleanupError } from '../../src/core/browser/types'
import { BrowserShots, SHOT_REFUSALS } from '../../src/core/browser/browserShots'
import { PickService } from '../../src/core/picks/pickService'
import { PickStore } from '../../src/core/picks/pickStore'
import { SHOTS_PER_CHAT_MAX } from '@zumibot/shared/browser'
import { deferred, FAKE_PNG, FakeBrowserAdapter } from '../support/fakeBrowser'
const tick = () => vi.advanceTimersByTimeAsync(0)
const signal = () => new AbortController().signal
let root: string, profiles: BrowserProfileStore, adapter: FakeBrowserAdapter, manager: BrowserManager, handoffs: BrowserHandoff[]
const owner = async (agent: string, turnId = agent): Promise<BrowserOwner> => ({
  profileId: (await profiles.ensure(agent)).id,
  chatId: 'chat',
  turnId
})
const viewer = (id: string) => {
  const statuses: BrowserStatus[] = []
  return {
    id,
    sessionKey: 'session',
    sendStatus: (status: BrowserStatus) => {
      statuses.push(status)
    },
    sendFrame: vi.fn(),
    statuses
  } satisfies BrowserViewer & { statuses: BrowserStatus[] }
}
beforeEach(async () => {
  vi.useFakeTimers()
  root = await mkdtemp(join(tmpdir(), 'browser-manager-'))
  profiles = new BrowserProfileStore(root)
  await profiles.load()
  adapter = new FakeBrowserAdapter()
  handoffs = []
  let id = 0
  manager = new BrowserManager({
    profiles,
    adapter,
    config: loadBrowserConfig({}),
    now: Date.now,
    newId: () => `request${++id}`,
    resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
    onHandoff: async (handoff) => {
      handoffs.push({ ...handoff })
    }
  })
})
afterEach(async () => {
  for (const instance of adapter.instances) instance.closeGate?.resolve()
  adapter.launchGate?.resolve()
  await manager.close()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})
describe('ownership period reference boundary', () => {
  it.each(['release', 'inactivity'] as const)(
    'rejects same-turn old stamps after %s while a viewer keeps the generation alive',
    async (reason) => {
      const own = await owner('a'),
        subscription = await manager.watch({ agent: 'a' }, viewer('v'))
      const observation = await manager.run(own, { op: 'observe' }, signal())
      if (!observation.ok) throw Error('Observation failed')
      const stamp = (observation.data as { stamp: BrowserStamp }).stamp
      const instance = adapter.instances[0]
      if (reason === 'release') await manager.run(own, { op: 'release' }, signal())
      else await vi.advanceTimersByTimeAsync(120000)
      instance.invalidateGate = deferred<void>()
      const clicking = manager.run(own, { op: 'click', stamp, ref: 'e1' }, signal())
      await tick()
      expect(instance.commands.map((command) => command.op)).toEqual(['observe'])
      instance.invalidateGate.resolve()
      expect(await clicking).toMatchObject({ ok: false, code: 'stale_ref' })
      expect(adapter.instances).toHaveLength(1)
      expect(instance.closed).toBe(false)
      expect(instance.observations).toBe(1)
      const fresh = await manager.run(own, { op: 'observe' }, signal())
      if (!fresh.ok) throw Error('Observation failed')
      expect(
        await manager.run(own, { op: 'click', stamp: (fresh.data as { stamp: BrowserStamp }).stamp, ref: 'e1' }, signal())
      ).toMatchObject({ ok: true })
      expect(instance.observations).toBe(1)
      await subscription.close()
    }
  )
  it('retains references across uninterrupted same-turn commands', async () => {
    const own = await owner('a'),
      observation = await manager.run(own, { op: 'observe' }, signal())
    if (!observation.ok) throw Error('Observation failed')
    const stamp = (observation.data as { stamp: BrowserStamp }).stamp
    for (let n = 0; n < 3; n++) expect(await manager.run(own, { op: 'click', stamp, ref: 'e1' }, signal())).toMatchObject({ ok: true })
    expect(adapter.instances[0].observations).toBe(0)
  })
})
describe('browser handover reservation', () => {
  const ownerIn = async (agent: string, chatId: string, turnId: string): Promise<BrowserOwner> => ({
    profileId: (await profiles.ensure(agent)).id,
    chatId,
    turnId
  })
  it('keeps the browser and its tabs after the turn ends with no viewer, until the reservation runs out', async () => {
    const step = await ownerIn('a', 'workflow:r:v', 'v:1')
    await manager.run(step, { op: 'observe' }, signal())
    await manager.reserve('a', 'v', 120000)
    await manager.endTurn(step.turnId)
    await tick()
    expect(adapter.instances[0].closed).toBe(false)
    // Past the browser's own idle time: the reservation, not the idle timer, decides.
    await vi.advanceTimersByTimeAsync(119999)
    expect(adapter.instances[0].closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('hands the same browser to the chat named by handOver, ahead of another chat that asked first', async () => {
    const step = await ownerIn('a', 'workflow:r:v', 'v:1')
    const first = await manager.run(step, { op: 'observe' }, signal())
    expect(first.ok).toBe(true)
    await manager.reserve('a', 'v', 120000)
    await manager.endTurn(step.turnId)
    const other = await ownerIn('a', 'chat-other', 't-other')
    let otherDone = false
    const waiting = manager.run(other, { op: 'observe' }, signal()).then((r) => ((otherDone = true), r))
    await tick()
    expect(otherDone).toBe(false)
    manager.handOver('v', 'chat-rescue')
    const rescue = await ownerIn('a', 'chat-rescue', 't-rescue')
    const seen = await manager.run(rescue, { op: 'observe' }, signal())
    expect(seen.ok).toBe(true)
    // One process throughout: the rescue turn found the tabs the replay left.
    expect(adapter.instances).toHaveLength(1)
    expect(otherDone).toBe(false)
    await manager.endTurn(rescue.turnId)
    expect((await waiting).ok).toBe(true)
    expect(adapter.instances).toHaveLength(1)
  })
  it('makes the rescue turn observe again: references from before the hand-over are stale', async () => {
    const step = await ownerIn('a', 'workflow:r:v', 'v:1')
    const observed = await manager.run(step, { op: 'observe' }, signal())
    if (!observed.ok) throw Error('Observation failed')
    const stamp = (observed.data as { stamp: BrowserStamp }).stamp
    await manager.reserve('a', 'v', 120000)
    await manager.endTurn(step.turnId)
    manager.handOver('v', 'chat-rescue')
    const rescue = await ownerIn('a', 'chat-rescue', 't-rescue')
    const instance = adapter.instances[0]
    expect(instance.observations).toBe(0)
    // Same process, new ownership period: the old stamp is refused and the rescue turn must observe first.
    expect(await manager.run(rescue, { op: 'click', stamp, ref: 'e1' }, signal())).toMatchObject({ ok: false, code: 'stale_ref' })
    expect(instance.observations).toBe(1)
    expect(adapter.instances).toHaveLength(1)
  })
  it('dropReservation resumes the idle rules at once', async () => {
    const step = await ownerIn('a', 'workflow:r:v', 'v:1')
    await manager.run(step, { op: 'observe' }, signal())
    await manager.reserve('a', 'v', 120000)
    await manager.endTurn(step.turnId)
    await tick()
    expect(adapter.instances[0].closed).toBe(false)
    manager.dropReservation('v')
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('a hand-over for another key leaves the reservation and the waiters as they were', async () => {
    const step = await ownerIn('a', 'workflow:r:v', 'v:1')
    await manager.run(step, { op: 'observe' }, signal())
    await manager.reserve('a', 'v', 120000)
    await manager.endTurn(step.turnId)
    manager.handOver('other-visit', 'chat-rescue')
    const rescue = await ownerIn('a', 'chat-rescue', 't-rescue')
    let done = false
    const waiting = manager.run(rescue, { op: 'observe' }, signal()).then((r) => ((done = true), r))
    await tick()
    expect(done).toBe(false)
    manager.dropReservation('v')
    expect((await waiting).ok).toBe(true)
  })
})
describe('lazy browser lifecycle', () => {
  it.each(['release-first', 'viewer-first'] as const)('closes promptly after the final owner and viewer leave: %s', async (order) => {
    const own = await owner('a'),
      subscription = await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.run(own, { op: 'observe' }, signal())
    if (order === 'release-first') {
      await manager.run(own, { op: 'release' }, signal())
      expect(adapter.instances[0].closed).toBe(false)
      await subscription.close()
    } else {
      await subscription.close()
      expect(adapter.instances[0].closed).toBe(false)
      await manager.run(own, { op: 'release' }, signal())
    }
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
    expect((await stat((await profiles.ensure('a')).dir)).isDirectory()).toBe(true)
  })
  it('closes promptly when the owning turn ends without a viewer', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    await manager.endTurn(own.turnId)
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('closes a viewer-only browser after manual control drains', async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    const instance = adapter.instances[0]
    instance.invalidateGate = deferred<void>()
    const closing = sub.close()
    await tick()
    expect(instance.closed).toBe(false)
    instance.invalidateGate.resolve()
    await closing
    await tick()
    expect(instance.closed).toBe(true)
  })
  it('closes at ownership expiry even when the browser idle deadline is later', async () => {
    await manager.close()
    manager = new BrowserManager({
      profiles,
      adapter,
      config: { ...loadBrowserConfig({}), leaseIdleMs: 1000 },
      now: Date.now,
      newId: () => 'request',
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async () => {}
    })
    await manager.run(await owner('a'), { op: 'observe' }, signal())
    await vi.advanceTimersByTimeAsync(999)
    expect(adapter.instances[0].closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('hands ownership directly to queued commands without retiring their generation', async () => {
    const first = await owner('a', 'first'),
      second = await owner('a', 'second')
    await manager.run(first, { op: 'observe' }, signal())
    const next = manager.run(second, { op: 'observe' }, signal())
    await tick()
    await manager.run(first, { op: 'release' }, signal())
    expect((await next).ok).toBe(true)
    expect(adapter.instances).toHaveLength(1)
    expect(adapter.instances[0].closed).toBe(false)
    await manager.run(second, { op: 'release' }, signal())
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('reserves a closing process slot while a new command waits to relaunch its saved profile', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const old = adapter.instances[0]
    old.closeGate = deferred<void>()
    await manager.run(own, { op: 'release' }, signal())
    expect((await manager.status('a')).state).toBe('closing')
    const next = manager.run(own, { op: 'observe' }, signal())
    await tick()
    expect(adapter.instances).toHaveLength(1)
    old.closeGate.resolve()
    expect((await next).ok).toBe(true)
    expect(adapter.instances[1].dir).toBe(old.dir)
    expect(adapter.maxSlots).toBe(1)
  })
  it('reserves an uncertain failed launch until a later authoritative close succeeds', async () => {
    const launch = adapter.launch.bind(adapter)
    let fail = true
    adapter.launch = async (...args) => {
      const instance = await launch(...args)
      if (fail) {
        fail = false
        instance.closeGate = deferred<void>()
        const closing = instance.close()
        instance.closeGate.reject(new Error('Unconfirmed process teardown'))
        await closing.catch(() => undefined)
        throw new BrowserLaunchCleanupError(instance)
      }
      return instance
    }
    expect((await manager.run(await owner('a'), { op: 'observe' }, signal())).ok).toBe(false)
    expect((await manager.status('a')).state).toBe('closing')
    const b = await manager.watch({ agent: 'b' }, viewer('b'))
    const third = manager.run(await owner('c'), { op: 'observe' }, signal())
    await tick()
    expect(adapter.instances).toHaveLength(2)
    adapter.instances[0].closeGate = undefined
    await manager.clear('a')
    expect((await third).ok).toBe(true)
    expect(adapter.maxSlots).toBe(2)
    await b.close()
  })
  it('retries an unconfirmed close when its profile is requested again', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const old = adapter.instances[0]
    old.closeGate = deferred<void>()
    await manager.run(own, { op: 'release' }, signal())
    old.closeGate.reject(new Error('Unconfirmed process teardown'))
    await tick()
    expect(await manager.status('a')).toMatchObject({ state: 'closing', error: 'Browser could not be closed safely' })
    old.closeGate = undefined
    const next = manager.run(own, { op: 'observe' }, signal())
    await tick()
    expect(old.closed).toBe(true)
    expect(adapter.instances).toHaveLength(2)
    expect((await next).ok).toBe(true)
    expect(adapter.maxSlots).toBe(1)
  })
  it('keeps an unconfirmed close reserved while the retried close still fails', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const old = adapter.instances[0]
    old.closeGate = deferred<void>()
    await manager.run(own, { op: 'release' }, signal())
    old.closeGate.reject(new Error('Unconfirmed process teardown'))
    await tick()
    const next = manager.run(own, { op: 'observe' }, signal())
    await tick()
    expect(adapter.instances).toHaveLength(1)
    expect((await manager.status('a')).state).toBe('closing')
    await vi.advanceTimersByTimeAsync(120000)
    expect((await next).ok).toBe(false)
    old.closeGate = undefined
  })
  it('a confirmed missing-browser launch failure frees its slot for other profiles', async () => {
    const launch = adapter.launch.bind(adapter)
    let fail = true
    adapter.launch = async (...args) => {
      if (fail) {
        fail = false
        throw new Error('Browser unavailable')
      }
      return launch(...args)
    }
    expect((await manager.run(await owner('missing'), { op: 'observe' }, signal())).ok).toBe(false)
    const b = await manager.watch({ agent: 'b' }, viewer('b'))
    const c = await manager.watch({ agent: 'c' }, viewer('c'))
    expect(adapter.instances).toHaveLength(2)
    expect((await manager.status('missing')).state).toBe('unavailable')
    await b.close()
    await c.close()
  })
  it('retires a crashed generation and manual control before relaunching the retained profile', async () => {
    const own = await owner('a'),
      v = viewer('v')
    const subscription = await manager.watch({ agent: 'a' }, v)
    await manager.takeControl('v')
    const old = adapter.instances[0],
      dir = old.dir
    old.closeGate = deferred<void>()
    old.closed = true
    old.listeners.forEach((fn) => fn())
    await tick()
    expect((await manager.status('a')).state).toBe('closing')
    expect((await manager.status('a')).control).toBe('agent')
    await expect(manager.input('v', { generation: old.generation, tabId: 'tab1', type: 'text', text: 'stale' })).rejects.toThrow()
    const pending = manager.run(own, { op: 'observe' }, signal())
    await tick()
    expect(adapter.instances).toHaveLength(1)
    old.closeGate.resolve()
    expect((await pending).ok).toBe(true)
    expect(adapter.instances[1].dir).toBe(dir)
    expect(adapter.instances[1].generation).not.toBe(old.generation)
    expect(adapter.instances[1].inputs).toHaveLength(0)
    await subscription.close()
  })
  it('status launches nothing; concurrent watch and run share one launch', async () => {
    expect((await manager.status('a')).state).toBe('stopped')
    expect(adapter.instances).toHaveLength(0)
    adapter.launchGate = deferred<void>()
    const own = await owner('a')
    const watch = manager.watch({ agent: 'a' }, viewer('v'))
    const run = manager.run(own, { op: 'observe' }, signal())
    await vi.waitFor(() => expect(adapter.launching).toBe(1))
    adapter.launchGate.resolve()
    const subscription = await watch
    expect((await run).ok).toBe(true)
    expect(adapter.instances).toHaveLength(1)
    await subscription.close()
  })
  it('never exceeds two slots including an unfinished close', async () => {
    await manager.run(await owner('a'), { op: 'observe' }, signal())
    const second = await manager.watch({ agent: 'b' }, viewer('b'))
    adapter.instances[0].closeGate = deferred<void>()
    const third = manager.run(await owner('c'), { op: 'observe' }, signal())
    await tick()
    expect(adapter.instances).toHaveLength(2)
    expect((await manager.status('a')).state).toBe('closing')
    adapter.instances[0].closeGate.resolve()
    expect((await third).ok).toBe(true)
    expect(adapter.maxSlots).toBe(2)
    await second.close()
  })
  it('counts concurrent launches toward capacity and closes an abandoned launch before reuse', async () => {
    adapter.launchGate = deferred<void>()
    const abort = new AbortController()
    const a = manager.run(await owner('a'), { op: 'observe' }, abort.signal)
    const b = manager.run(await owner('b'), { op: 'observe' }, signal())
    const c = manager.run(await owner('c'), { op: 'observe' }, signal())
    await tick()
    expect(adapter.launching).toBe(2)
    abort.abort()
    expect((await a).ok).toBe(false)
    expect(adapter.launching).toBe(2)
    adapter.launchGate.resolve()
    expect((await b).ok).toBe(true)
    expect((await c).ok).toBe(true)
    expect(adapter.maxSlots).toBe(2)
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('retries a failed launch and sanitizes adapter failures', async () => {
    adapter.launchGate = deferred<void>()
    const pending = manager.run(await owner('a'), { op: 'observe' }, signal())
    await tick()
    adapter.launchGate.reject(new Error('/secret/profile/path'))
    expect((await pending).ok).toBe(false)
    expect(JSON.stringify(await manager.status('a'))).not.toContain('/secret')
    adapter.launchGate = undefined
    expect((await manager.run(await owner('a'), { op: 'observe' }, signal())).ok).toBe(true)
  })
  it('stops the sole frame producer on last viewer close and does not stream from status', async () => {
    const one = viewer('one'),
      two = viewer('two')
    const a = await manager.watch({ agent: 'a' }, one),
      b = await manager.watch({ agent: 'a' }, two)
    const instance = adapter.instances[0]
    const frame = { generation: instance.generation, tabId: 'tab1', sequence: 1, width: 1280, height: 800, jpeg: new Uint8Array() }
    instance.frameCallback!(frame)
    expect(one.sendFrame).toHaveBeenCalledTimes(1)
    expect(two.sendFrame).toHaveBeenCalledTimes(1)
    await a.close()
    instance.frameCallback!(frame)
    expect(one.sendFrame).toHaveBeenCalledTimes(1)
    expect(two.sendFrame).toHaveBeenCalledTimes(2)
    await b.close()
    expect(instance.frameCallback).toBeUndefined()
    await manager.status('a')
    expect(instance.frameCallback).toBeUndefined()
  })
  it('rejects a fifth tab and closes idle browsers at two minutes preserving disk state', async () => {
    const own = await owner('a'),
      profile = await profiles.ensure('a')
    for (let i = 0; i < 3; i++) expect((await manager.run(own, { op: 'newTab' }, signal())).ok).toBe(true)
    expect(await manager.run(own, { op: 'newTab' }, signal())).toMatchObject({ ok: false, code: 'tab_limit' })
    await vi.advanceTimersByTimeAsync(119999)
    expect(adapter.instances[0].closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(adapter.instances[0].closed).toBe(true)
    expect((await stat(profile.dir)).isDirectory()).toBe(true)
  })
  it.each(['connect', 'disconnect'] as const)('answer-only %s preserves the existing browser idle deadline', async (action) => {
    await manager.run(await owner('a'), { op: 'observe' }, signal())
    const subscription = action === 'disconnect' ? await manager.connect({ agent: 'a' }, viewer('card'), { frames: false }) : undefined
    await vi.advanceTimersByTimeAsync(119999)
    if (subscription) await subscription.close()
    else await manager.connect({ agent: 'a' }, viewer('card'), { frames: false })
    await vi.advanceTimersByTimeAsync(1)
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('expires capacity waiters and cancelled waiters never launch later', async () => {
    const a = await manager.watch({ agent: 'a' }, viewer('a')),
      b = await manager.watch({ agent: 'b' }, viewer('b'))
    const abort = new AbortController()
    const cancelled = manager.run(await owner('c'), { op: 'observe' }, abort.signal)
    const expired = manager.run(await owner('d'), { op: 'observe' }, signal())
    await tick()
    abort.abort()
    await tick()
    await vi.advanceTimersByTimeAsync(120000)
    expect((await cancelled).ok).toBe(false)
    expect((await expired).ok).toBe(false)
    await a.close()
    await b.close()
    await tick()
    expect(adapter.instances).toHaveLength(2)
  })
})
describe('browser ownership and control', () => {
  it('serializes group and single turns, while another agent progresses', async () => {
    const a = await owner('a', 'group'),
      b = await owner('a', 'single')
    await manager.run(a, { op: 'observe' }, signal())
    let second = false
    const pending = manager.run(b, { op: 'navigate', url: 'https://example.test' }, signal()).then((result) => {
      second = true
      return result
    })
    await manager.run(a, { op: 'scroll', deltaX: 0, deltaY: 5 }, signal())
    expect(second).toBe(false)
    expect((await manager.run(await owner('b'), { op: 'observe' }, signal())).ok).toBe(true)
    await manager.endTurn('group')
    expect((await pending).ok).toBe(true)
  })
  it('waits for current command, blocks observations, and invalidates references on release', async () => {
    const own = await owner('a'),
      v = viewer('v')
    await manager.watch({ agent: 'a' }, v)
    const observation = await manager.run(own, { op: 'observe' }, signal())
    const stamp = (observation as { ok: true; data: { stamp: { generation: string; tabId: string; observationId: string } } }).data.stamp
    const instance = adapter.instances[0]
    instance.executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    let controlled = false,
      observed = false
    const control = manager.takeControl('v').then(() => {
      controlled = true
    })
    const blocked = manager.run(own, { op: 'observe' }, signal()).then((r) => {
      observed = true
      return r
    })
    await tick()
    expect(controlled).toBe(false)
    instance.executeGate.resolve({ ok: true, data: null })
    await running
    await control
    instance.executeGate = undefined
    expect(observed).toBe(false)
    expect(v.statuses.at(-1)?.control).toBe('you')
    await manager.releaseControl('v')
    await blocked
    expect(await manager.run(own, { op: 'click', stamp, ref: 'ref1' }, signal())).toMatchObject({ ok: false, code: 'stale_ref' })
  })
  it('duplicate takeover waits for the same active command to drain', async () => {
    const own = await owner('a')
    await manager.watch({ agent: 'a' }, viewer('v'))
    const instance = adapter.instances[0]
    instance.executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    let firstDone = false,
      secondDone = false
    const first = manager.takeControl('v').then(() => {
      firstDone = true
    })
    const second = manager.takeControl('v').then(() => {
      secondDone = true
    })
    await tick()
    expect(firstDone).toBe(false)
    expect(secondDone).toBe(false)
    instance.executeGate.resolve({ ok: true, data: null })
    await running
    await first
    await second
    expect((await manager.status('a')).control).toBe('other')
  })
  it('does not grant a late takeover to a closed viewer', async () => {
    const own = await owner('a'),
      v = viewer('v'),
      sub = await manager.watch({ agent: 'a' }, v)
    const instance = adapter.instances[0]
    instance.executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    const takeover = manager.takeControl('v')
    await tick()
    const closed = sub.close()
    instance.executeGate.resolve({ ok: true, data: null })
    await running
    await takeover
    await closed
    expect((await manager.status('a')).control).toBe('agent')
    await expect(manager.input('v', { type: 'text', generation: instance.generation, tabId: 'tab1', text: 'x' })).rejects.toThrow()
  })
  it('reopening the viewer during pending takeover never inherits the closed connection control', async () => {
    const own = await owner('a'),
      original = viewer('v'),
      sub = await manager.watch({ agent: 'a' }, original)
    const instance = adapter.instances[0]
    instance.executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    const control = manager.takeControl('v')
    await tick()
    const closing = sub.close()
    const replacement = viewer('v')
    await manager.watch({ agent: 'a' }, replacement)
    instance.executeGate.resolve({ ok: true, data: null })
    await running
    await control
    await closing
    expect(replacement.statuses.at(-1)?.control).toBe('agent')
    await expect(manager.input('v', { type: 'text', generation: instance.generation, tabId: 'tab1', text: 'x' })).rejects.toThrow()
  })
  it('rejects another viewer control and input with the wrong generation or tab', async () => {
    await manager.watch({ agent: 'a' }, viewer('one'))
    await manager.watch({ agent: 'a' }, viewer('two'))
    await manager.takeControl('one')
    await expect(manager.takeControl('two')).rejects.toThrow()
    await expect(
      manager.input('two', { type: 'text', generation: adapter.instances[0].generation, tabId: 'tab1', text: 'x' })
    ).rejects.toThrow()
    await expect(manager.input('one', { type: 'text', generation: 'old', tabId: 'tab1', text: 'x' })).rejects.toThrow()
    await expect(
      manager.input('one', { type: 'text', generation: adapter.instances[0].generation, tabId: 'tab2', text: 'x' })
    ).rejects.toThrow()
    expect((await manager.navigate('one', { op: 'navigate', url: 'https://example.test' })).ok).toBe(true)
    expect((await manager.status('a')).tabs[0].url).toBe('https://example.test')
  })
  it('closes an uncertain page when reference invalidation stalls during control release', async () => {
    await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    adapter.instances[0].invalidateGate = deferred<void>()
    const release = manager.releaseControl('v')
    await tick()
    await vi.advanceTimersByTimeAsync(30000)
    await release
    expect(adapter.instances[0].closed).toBe(true)
    expect((await manager.status('a')).control).toBe('agent')
    expect((await manager.run(await owner('a'), { op: 'observe' }, signal())).ok).toBe(true)
    expect(adapter.instances[1].generation).not.toBe(adapter.instances[0].generation)
  })
  it('bounds reference invalidation before granting the next turn', async () => {
    await manager.watch({ agent: 'a' }, viewer('v'))
    const own = await owner('a', 'first')
    await manager.run(own, { op: 'observe' }, signal())
    await manager.endTurn('first')
    adapter.instances[0].invalidateGate = deferred<void>()
    const pending = manager.run(await owner('a', 'second'), { op: 'observe' }, signal())
    await tick()
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(30000)
    expect(settled).toBe(true)
    expect((await pending).ok).toBe(false)
    expect(adapter.instances[0].closed).toBe(true)
  })
  it.each(['start', 'stop'] as const)('closes an overdue command independently of stalled frame %s', async (phase) => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const instance = adapter.instances[0],
      v = viewer('v'),
      gate = deferred<void>()
    let frameWork: Promise<unknown>
    if (phase === 'start') {
      instance.frameGate = gate
      const start = vi.spyOn(instance, 'startFrames')
      frameWork = manager.watch({ agent: 'a' }, v)
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    } else {
      const subscription = await manager.watch({ agent: 'a' }, v)
      instance.stopFrameGate = gate
      frameWork = subscription.close()
      await tick()
    }
    instance.closeGate = deferred<void>()
    const close = vi.spyOn(instance, 'close')
    instance.executeGate = deferred()
    let settled = false
    const running = manager.run(own, { op: 'reload' }, signal()).then((result) => {
      settled = true
      return result
    })
    await tick()
    await vi.advanceTimersByTimeAsync(30000)
    const attemptedCloseBeforeFrameCompletion = close.mock.calls.length
    expect(settled).toBe(false)
    instance.closeGate.resolve()
    await tick()
    const settledBeforeFrameCompletion = settled,
      closedBeforeFrameCompletion = instance.closed
    gate.resolve()
    await frameWork
    await running
    expect(attemptedCloseBeforeFrameCompletion).toBe(1)
    expect(settledBeforeFrameCompletion).toBe(true)
    expect(closedBeforeFrameCompletion).toBe(true)
    expect(instance.frameCallback).toBeUndefined()
    expect(await running).toMatchObject({ ok: false, code: 'command_timeout' })
    expect(v.sendFrame).not.toHaveBeenCalled()
  })
  it('restarts frames for the retained viewer after timeout recovery relaunch', async () => {
    const own = await owner('a'),
      v = viewer('v')
    await manager.watch({ agent: 'a' }, v)
    adapter.instances[0].executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    await vi.advanceTimersByTimeAsync(30000)
    expect(await running).toMatchObject({ ok: false, code: 'command_timeout' })
    expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(true)
    await tick()
    const replacement = adapter.instances[1]
    expect(replacement.frameCallback).toBeTypeOf('function')
    replacement.frameCallback!({
      generation: replacement.generation,
      tabId: 'tab1',
      sequence: 1,
      width: 1280,
      height: 800,
      jpeg: new Uint8Array()
    })
    expect(v.sendFrame).toHaveBeenCalledTimes(1)
  })
  it('late frame completion cannot overwrite replacement capture state', async () => {
    const own = await owner('a'),
      v = viewer('v')
    await manager.run(own, { op: 'observe' }, signal())
    const old = adapter.instances[0]
    old.frameGate = deferred<void>()
    old.stopFrameGate = deferred<void>()
    const start = vi.spyOn(old, 'startFrames')
    const watching = manager.watch({ agent: 'a' }, v)
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
    old.executeGate = deferred()
    const running = manager.run(own, { op: 'reload' }, signal())
    await tick()
    await vi.advanceTimersByTimeAsync(30000)
    await running
    const subscription = await watching
    await manager.run(own, { op: 'observe' }, signal())
    await tick()
    const replacement = adapter.instances[1],
      capture = replacement.frameCallback
    old.frameGate.resolve()
    await tick()
    old.frameCallback?.({ generation: old.generation, tabId: 'tab1', sequence: 1, width: 1280, height: 800, jpeg: new Uint8Array() })
    expect(v.sendFrame).not.toHaveBeenCalled()
    old.stopFrameGate.resolve()
    await tick()
    expect(replacement.frameCallback).toBe(capture)
    capture!({ generation: replacement.generation, tabId: 'tab1', sequence: 2, width: 1280, height: 800, jpeg: new Uint8Array() })
    expect(v.sendFrame).toHaveBeenCalledTimes(1)
    await subscription.close()
    expect(replacement.frameCallback).toBeUndefined()
  })
  it('aborts overdue commands and closes uncertain pages before granting takeover', async () => {
    const own = await owner('a')
    await manager.watch({ agent: 'a' }, viewer('v'))
    adapter.instances[0].executeGate = deferred()
    const running = manager.run(own, { op: 'observe' }, signal())
    await tick()
    const control = manager.takeControl('v')
    await vi.advanceTimersByTimeAsync(30000)
    expect(await running).toMatchObject({ ok: false, code: 'command_timeout' })
    await control
    expect(adapter.instances[0].closed).toBe(true)
  })
})
describe('handoff integration', () => {
  it.each(['clear', 'remove'] as const)('notifies connected viewers before and after %s retires a profile', async (operation) => {
    const v = viewer('v')
    const subscription = await manager.watch({ agent: 'a' }, v)
    await manager.takeControl('v')
    const browser = adapter.instances[0]
    browser.closeGate = deferred<void>()
    const retirement = operation === 'clear' ? manager.clear('a') : manager.removeAgents(['a'])
    try {
      await vi.waitFor(() => expect(v.statuses.at(-1)).toMatchObject({ state: 'closing', control: 'agent' }))
      browser.frameCallback?.({
        generation: browser.generation,
        tabId: 'tab1',
        sequence: 1,
        width: 1,
        height: 1,
        jpeg: new Uint8Array([1])
      })
      expect(v.sendFrame).not.toHaveBeenCalled()
    } finally {
      browser.closeGate.resolve()
      await retirement
    }
    expect(v.statuses.at(-1)).toMatchObject({ state: 'stopped', control: 'agent', activeTabId: null })
    await expect(manager.input('v', { generation: browser.generation, tabId: 'tab1', type: 'text', text: 'stale' })).rejects.toThrow()
    await subscription.close()
  })
  it('blocks parallel same-owner browser calls during handoff while other agents and manual control work', async () => {
    const own = await owner('a')
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    for (const command of [{ op: 'observe' }, { op: 'navigate', url: 'https://example.com' }] as const) {
      expect(await manager.run(own, command, signal())).toMatchObject({ ok: false, code: 'waiting_for_user' })
    }
    expect((await manager.run(await owner('b'), { op: 'observe' }, signal())).ok).toBe(true)
    const subscription = await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    expect((await manager.navigate('v', { op: 'reload' })).ok).toBe(true)
    await manager.answer('v', handoffs[0].id, 'done')
    expect((await pending).ok).toBe(true)
    expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(true)
    await subscription.close()
  })
  it('keeps a pending handoff alive after explicit release and the last viewer closes', async () => {
    const own = await owner('a'),
      subscription = await manager.watch({ agent: 'a' }, viewer('v'))
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Sign in' }, signal())
    await tick()
    await manager.run(own, { op: 'release' }, signal())
    await subscription.close()
    await vi.advanceTimersByTimeAsync(120000)
    expect(adapter.instances[0].closed).toBe(false)
    expect((await manager.status('a')).pendingRequestId).toBe(handoffs[0].id)
    await manager.endTurn(own.turnId)
    expect(await pending).toMatchObject({ ok: false, code: 'handoff_interrupted' })
    await tick()
    expect(adapter.instances[0].closed).toBe(true)
  })
  it('creates no frames for a pending card and excludes waiting from command timeout', async () => {
    const own = await owner('a')
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Sign in' }, signal())
    await tick()
    expect(handoffs[0]?.status).toBe('pending')
    expect(adapter.instances[0].frameCallback).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30000)
    expect(handoffs).toHaveLength(1)
    await manager.endTurn(own.turnId)
    expect(await pending).toMatchObject({ ok: false, code: 'handoff_interrupted' })
  })
  it('endTurn waits for delayed pending and interrupted persistence before unregistering', async () => {
    const own = await owner('a'),
      gate = deferred<void>(),
      statuses: string[] = []
    manager.registerTurn(own.turnId, async (handoff) => {
      statuses.push(handoff.status)
      if (handoff.status === 'pending') await gate.promise
    })
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    expect(statuses).toEqual(['pending'])
    let ended = false,
      settled = false
    void pending.then(() => {
      settled = true
    })
    const ending = manager.endTurn(own.turnId).then(() => {
      ended = true
    })
    await tick()
    const completedEarly = ended
    gate.resolve()
    await ending
    expect(completedEarly).toBe(false)
    expect(statuses).toEqual(['pending', 'interrupted'])
    expect(settled).toBe(true)
    expect(await pending).toMatchObject({ ok: false, code: 'handoff_interrupted' })
  })
  it('allows takeover during a pending handoff and viewer answers resume the turn', async () => {
    const own = await owner('a')
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    await manager.input('v', { type: 'text', generation: adapter.instances[0].generation, tabId: 'tab1', text: 'demo' })
    await manager.answer('v', handoffs[0].id, 'done')
    expect((await pending).ok).toBe(true)
    expect((await manager.status('a')).control).toBe('agent')
  })
  it.each(['done', 'cancel'] as const)('answer-only connections never launch or stream and can answer %s', async (decision) => {
    const card = viewer('card')
    await manager.connect({ agent: 'a' }, card, { frames: false })
    expect(adapter.instances).toHaveLength(0)
    await expect(manager.takeControl('card')).rejects.toThrow()
    const pending = manager.run(await owner('a'), { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    expect(adapter.instances[0].frameCallback).toBeUndefined()
    await manager.answer('card', handoffs[0].id, decision)
    expect((await pending).ok).toBe(decision === 'done')
  })
  it('answer-only connections do not suspend unattended expiry or allow cross-profile answers', async () => {
    await manager.connect({ agent: 'a' }, viewer('card'), { frames: false })
    await manager.connect({ agent: 'b' }, viewer('other'), { frames: false })
    const pending = manager.run(await owner('a'), { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    await expect(manager.answer('other', handoffs[0].id, 'done')).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(600000)
    expect(await pending).toMatchObject({ ok: false, code: 'handoff_expired' })
  })
  it('connecting answer-only just before expiry does not restart the handoff timer', async () => {
    const pending = manager.run(await owner('a'), { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    await vi.advanceTimersByTimeAsync(599999)
    await manager.connect({ agent: 'a' }, viewer('card'), { frames: false })
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe(true)
    expect(await pending).toMatchObject({ ok: false, code: 'handoff_expired' })
  })
  it('clear invalidates an in-flight command even if the adapter never acknowledges abort', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    adapter.instances[0].executeGate = deferred()
    const pending = manager.run(own, { op: 'reload' }, signal())
    await tick()
    await manager.clear('a')
    let settled = false
    void pending.then(() => {
      settled = true
    })
    await tick()
    expect(settled).toBe(true)
    expect((await pending).ok).toBe(false)
  })
  it('a stale answer cannot release human control', async () => {
    await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    await expect(manager.answer('v', 'old-request', 'done')).rejects.toThrow()
    expect((await manager.status('a')).control).toBe('other')
  })
  it('renames pending handoffs and preserves the original profile identity', async () => {
    const own = await owner('a')
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    await manager.renameAgent('a', 'renamed')
    expect((await profiles.byId(own.profileId))?.agent).toBe('renamed')
    expect(handoffs.at(-1)).toMatchObject({ agent: 'renamed', profileId: own.profileId, status: 'pending' })
    expect((await manager.status('renamed')).profileId).toBe(own.profileId)
    await manager.endTurn(own.turnId)
    expect((await pending).ok).toBe(false)
  })
  it('rejects a target resolved before its agent was removed', async () => {
    const profile = await profiles.ensure('a'),
      gate = deferred<void>()
    await manager.close()
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => 'id',
      resolveTarget: async () => {
        await gate.promise
        return { ...profile, agent: 'a' }
      },
      onHandoff: async () => {}
    })
    const connecting = manager.watch({ agent: 'a' }, viewer('v'))
    const rejected = expect(connecting).rejects.toThrow()
    await manager.removeAgents(['a'])
    gate.resolve()
    await rejected
    expect(adapter.instances).toHaveLength(0)
  })
  it('clear and removal invalidate old owners and interrupt requests', async () => {
    const own = await owner('a')
    const pending = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
    await tick()
    await manager.clear('a')
    expect((await pending).ok).toBe(false)
    expect(await profiles.byId(own.profileId)).toBeNull()
    expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(false)
    const next = await owner('a')
    await manager.removeAgents(['a'])
    expect(await profiles.byId(next.profileId)).toBeNull()
    expect((await manager.run(next, { op: 'observe' }, signal())).ok).toBe(false)
  })
})

describe('pending viewer cancellation', () => {
  it('aborts a starting watch before its subscription exists and never captures late', async () => {
    adapter.launchGate = deferred<void>()
    const abort = new AbortController()
    const pending = manager.watch({ agent: 'a' }, { ...viewer('cancelled'), signal: abort.signal })
    const rejected = expect(pending).rejects.toThrow()
    await vi.waitFor(() => expect(adapter.launching).toBe(1))
    abort.abort()
    await rejected
    adapter.launchGate.resolve()
    await vi.waitFor(() => expect(adapter.instances[0]?.closed).toBe(true))
    expect(adapter.instances[0].frameCallback).toBeUndefined()
    await expect(manager.takeControl('cancelled')).rejects.toThrow()
  })
  it('does not launch after cancellation during asynchronous target resolution', async () => {
    const target = deferred<void>(),
      abort = new AbortController()
    const ensure = profiles.ensure.bind(profiles)
    profiles.ensure = async (agent) => {
      await target.promise
      return ensure(agent)
    }
    const pending = manager.watch({ agent: 'a' }, { ...viewer('cancelled'), signal: abort.signal })
    abort.abort()
    target.resolve()
    await expect(pending).rejects.toThrow()
    expect(adapter.instances).toHaveLength(0)
  })
})

it('binds staged uploads to the controlling viewer and current generation before private adapter dispatch', async () => {
  vi.useRealTimers()
  const { BrowserFiles } = await import('../../src/core/browser/browserFiles')
  const files = new BrowserFiles(join(root, 'files'))
  await files.clear()
  await manager.close()
  manager = new BrowserManager({
    profiles,
    adapter,
    files,
    config: loadBrowserConfig({}),
    now: Date.now,
    newId: () => crypto.randomUUID(),
    resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
    onHandoff: async () => {}
  })
  const v = viewer('v'),
    sub = await manager.watch({ agent: 'a' }, v)
  const location = { generation: adapter.instances[0].generation, tabId: 'tab1' }
  const source = async function* () {
    yield Buffer.from('native upload')
  }
  await expect(manager.stageUpload('v', location, source(), 'file.txt')).rejects.toThrow('control')
  await manager.takeControl('v')
  const staged = await manager.stageUpload('v', location, source(), 'file.txt')
  const execute = vi.spyOn(adapter.instances[0], 'execute')
  expect(await manager.navigate('v', { op: 'chooseFiles', fileIds: [staged.id] }, location)).toMatchObject({ ok: true })
  expect(execute.mock.calls.at(-1)?.[2]).toEqual([expect.stringMatching(/file.txt$/)])
  await expect(manager.stageUpload('v', { ...location, generation: 'stale' }, source(), 'file.txt')).rejects.toThrow('Stale')
  await manager.releaseControl('v')
  await sub.close()
  await expect(
    files.resolveUpload({ profileId: (await profiles.ensure('a')).id, generation: location.generation, viewerId: 'v' }, [staged.id])
  ).rejects.toThrow('unavailable')
  await files.close()
})
// Windows cannot remove a folder while a transfer still holds a file in it open, so cleanup races there (the agent
// browser is Linux-only).
it.skipIf(process.platform !== 'linux')(
  'revokes new and partial turn downloads on endTurn and removes completed links on profile clear',
  async () => {
    vi.useRealTimers()
    const { BrowserFiles } = await import('../../src/core/browser/browserFiles')
    const files = new BrowserFiles(join(root, 'files'))
    await files.clear()
    await manager.close()
    let hooks: import('../../src/core/browser/types').BrowserFileHooks | undefined
    manager = new BrowserManager({
      profiles,
      adapter: {
        launch: async (path, config, files) => {
          hooks = files
          return adapter.launch(path, config)
        }
      },
      files,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => crypto.randomUUID(),
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async () => {}
    })
    const own = await owner('a', 'download-turn')
    await manager.run(own, { op: 'observe' }, signal())
    const generation = adapter.instances[0].generation
    const complete = await hooks!.download(
      (async function* () {
        yield Buffer.from('complete')
      })(),
      'complete',
      generation
    )
    let started!: () => void
    const start = new Promise<void>((resolve) => {
      started = resolve
    })
    const pending = hooks!.download(
      (async function* () {
        yield Buffer.from('partial')
        started()
        await new Promise(() => {})
      })(),
      'partial',
      generation
    )
    const rejected = expect(pending).rejects.toThrow('unavailable')
    await start
    await manager.endTurn(own.turnId)
    await rejected
    await expect(
      hooks!.download(
        (async function* () {
          yield Buffer.from('late')
        })(),
        'late',
        generation
      )
    ).rejects.toThrow('unavailable')
    expect(await files.download(complete.id)).not.toBeNull()
    await manager.clear('a')
    expect(await files.download(complete.id)).toBeNull()
    await files.close()
  },
  3000
)
describe('viewer-sized page', () => {
  const phone = { width: 390, height: 586, scale: 2 },
    desk = { width: 700, height: 900, scale: 1 },
    base = { width: 1280, height: 800, scale: 1 }
  it('sizes the page to the latest viewer and back to the default once nobody watches', async () => {
    const one = await manager.watch({ agent: 'a' }, viewer('one')),
      two = await manager.watch({ agent: 'a' }, viewer('two'))
    const instance = adapter.instances[0]
    // The agent's lease keeps the page open after the viewers leave.
    expect((await manager.run(await owner('a'), { op: 'observe' }, signal())).ok).toBe(true)
    await manager.resize('one', phone)
    await manager.resize('two', desk)
    await manager.resize('two', desk)
    expect(instance.viewports).toEqual([phone, desk])
    await two.close()
    await tick()
    expect(instance.viewports.at(-1)).toEqual(phone)
    await one.close()
    await tick()
    expect(instance.viewports.at(-1)).toEqual(base)
  })
  it('lets the controller size win and keeps other sizes for after release', async () => {
    await manager.watch({ agent: 'a' }, viewer('one'))
    await manager.watch({ agent: 'a' }, viewer('two'))
    const instance = adapter.instances[0]
    await manager.resize('one', phone)
    await manager.takeControl('one')
    await manager.resize('two', desk)
    expect(instance.viewports).toEqual([phone])
    await manager.releaseControl('one')
    expect(instance.viewports).toEqual([phone, desk])
  })
  it('bounds pointer input by the current page size', async () => {
    await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.takeControl('v')
    const at = { generation: adapter.instances[0].generation, tabId: 'tab1', type: 'mouseMove' as const }
    await manager.input('v', { ...at, x: 1000, y: 700 })
    await manager.resize('v', phone)
    await expect(manager.input('v', { ...at, x: 1000, y: 10 })).rejects.toThrow('Input outside viewport')
    await manager.input('v', { ...at, x: 389, y: 585 })
    expect(adapter.instances[0].inputs.map((i) => 'x' in i && i.x)).toEqual([1000, 389])
  })
  it('gives a relaunched page the wanted size and refuses unfitted or hidden sizes', async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.resize('v', phone)
    const first = adapter.instances[0]
    first.closed = true
    first.listeners.forEach((fn) => fn())
    await tick()
    expect((await manager.run(await owner('a'), { op: 'observe' }, signal())).ok).toBe(true)
    expect(adapter.instances).toHaveLength(2)
    expect(adapter.instances[1].viewports).toEqual([phone])
    await expect(manager.resize('v', { width: 390, height: 586, scale: 3 })).rejects.toThrow()
    await expect(manager.resize('v', { width: 100, height: 586, scale: 1 })).rejects.toThrow()
    await manager.connect({ agent: 'a' }, viewer('answer'), { frames: false })
    await expect(manager.resize('answer', desk)).rejects.toThrow()
    await sub.close()
  })
})
describe('saved screenshots', () => {
  let saved: { chatId: string; name: string; png: Uint8Array }[], fail: Error | undefined
  const shots: NonNullable<BrowserManagerDependencies['shots']> = {
    save: async (chatId, name, png) => {
      if (fail) throw fail
      saved.push({ chatId, name, png })
      return { path: `/data/browser-shots/${chatId}/${name}.png`, bytes: png.byteLength }
    }
  }
  const make = async (withShots: boolean) => {
    await manager.close()
    let id = 0
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => `request${++id}`,
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async (handoff) => {
        handoffs.push({ ...handoff })
      },
      ...(withShots ? { shots } : {})
    })
  }
  beforeEach(async () => {
    saved = []
    fail = undefined
    await make(true)
  })
  const png = Buffer.from(FAKE_PNG, 'base64')

  it("writes the PNG into the chat's folder and hands back where it is, never the bytes", async () => {
    const own = await owner('a')
    const result = await manager.run(own, { op: 'saveScreenshot', name: 'row-hover' }, signal())
    expect(result).toEqual({
      ok: true,
      data: { path: '/data/browser-shots/chat/row-hover.png', name: 'row-hover', bytes: png.byteLength, width: 1, height: 1 }
    })
    expect(saved.map((s) => [s.chatId, s.name])).toEqual([[own.chatId, 'row-hover']])
    expect(Buffer.from(saved[0].png).equals(png)).toBe(true)
    const json = JSON.stringify(result)
    expect(json).not.toContain('base64')
    expect(json).not.toContain(FAKE_PNG)
    expect(adapter.instances[0].commands).toEqual([{ op: 'saveScreenshot', name: 'row-hover' }])
  })

  it('saves an element shot under its own name', async () => {
    const own = await owner('a'),
      observation = await manager.run(own, { op: 'observe' }, signal())
    if (!observation.ok) throw Error('Observation failed')
    const stamp = (observation.data as { stamp: BrowserStamp }).stamp
    const result = await manager.run(own, { op: 'saveScreenshot', name: 'save-button', stamp, ref: 'e1' }, signal())
    expect(result).toEqual({
      ok: true,
      data: { path: '/data/browser-shots/chat/save-button.png', name: 'save-button', bytes: png.byteLength, width: 1, height: 1 }
    })
  })

  it.each(Object.values(SHOT_REFUSALS))('passes the store refusal %s on as its code', async (code) => {
    fail = new Error(code)
    const result = await manager.run(await owner('a'), { op: 'saveScreenshot', name: 'shot' }, signal())
    expect(result).toEqual({ ok: false, code, message: expect.any(String) })
    expect(JSON.stringify(result)).not.toContain(FAKE_PNG)
  })

  it('reports an unexpected store error as shot_failed and keeps the browser', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const own = await owner('a')
      fail = new Error("EACCES: permission denied, open '/data/browser-shots/chat/shot.png'")
      const result = await manager.run(own, { op: 'saveScreenshot', name: 'shot' }, signal())
      expect(result).toEqual({ ok: false, code: 'shot_failed', message: expect.any(String) })
      expect(JSON.stringify(result)).not.toContain('EACCES')
      expect(log).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(log.mock.calls)).not.toContain(FAKE_PNG)
      // The store failed, not the page: the same browser keeps answering.
      expect(adapter.instances).toHaveLength(1)
      expect(adapter.instances[0].closed).toBe(false)
      fail = undefined
      expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(true)
      expect(adapter.instances).toHaveLength(1)
    } finally {
      log.mockRestore()
    }
  })

  it('passes an adapter failure through unchanged and writes nothing', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const failed: BrowserResult = {
      ok: false,
      code: 'image_too_large',
      message: 'The screenshot is over 5 MiB: shoot one element or a smaller area instead'
    }
    adapter.instances[0].respond = (command) => (command.op === 'saveScreenshot' ? failed : undefined)
    expect(await manager.run(own, { op: 'saveScreenshot', name: 'big', fullPage: true }, signal())).toEqual(failed)
    expect(saved).toEqual([])
  })

  it('fails with shots_unavailable when the server keeps no screenshots', async () => {
    await make(false)
    const result = await manager.run(await owner('a'), { op: 'saveScreenshot', name: 'shot' }, signal())
    expect(result).toEqual({ ok: false, code: 'shots_unavailable', message: expect.any(String) })
    // Nothing was shot that could not be kept.
    expect(adapter.instances.flatMap((i) => i.commands)).toEqual([])
  })

  it('leaves the other commands as they were', async () => {
    const own = await owner('a'),
      observation = await manager.run(own, { op: 'observe' }, signal())
    const browser = adapter.instances[0],
      stamp = { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' }
    expect(observation).toEqual({ ok: true, data: { stamp } })
    const jpeg = { mimeType: 'image/jpeg', base64: 'AAAA', width: 2, height: 2 }
    browser.respond = (command) => (command.op === 'screenshot' ? { ok: true, data: jpeg } : undefined)
    expect(await manager.run(own, { op: 'screenshot' }, signal())).toEqual({ ok: true, data: jpeg })
    expect(await manager.run(own, { op: 'click', stamp, ref: 'e1' }, signal())).toEqual({ ok: true, data: null })
    expect(saved).toEqual([])
  })

  // What the adapter's guarded() answers: the save yields to a page dialog, then the dialog's answer returns the suspended save.
  const shotAnswer: BrowserResult = { ok: true, data: { mimeType: 'image/png', base64: FAKE_PNG, width: 1, height: 1 } }
  const notSaved = {
    ok: true,
    data: { dialogAnswered: true, note: 'A screenshot was in progress and was not saved: run browser_save_screenshot again.' }
  }
  it('hands on the dialog cue of a save a dialog interrupted, and never the suspended picture', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const browser = adapter.instances[0]
    browser.respond = (command) =>
      command.op === 'saveScreenshot' ? { ok: true, data: { dialogPending: true } } : command.op === 'dialog' ? shotAnswer : undefined
    expect(await manager.run(own, { op: 'saveScreenshot', name: 'row' }, signal())).toEqual({ ok: true, data: { dialogPending: true } })
    const answer = await manager.run(own, { op: 'dialog', accept: true }, signal())
    expect(answer).toEqual(notSaved)
    expect(JSON.stringify(answer)).not.toContain('base64')
    expect(JSON.stringify(answer)).not.toContain(FAKE_PNG.slice(0, 16))
    expect(saved).toEqual([])
    // The page is fine: a save after the dialog is kept as usual.
    browser.respond = undefined
    expect(await manager.run(own, { op: 'saveScreenshot', name: 'row' }, signal())).toMatchObject({
      ok: true,
      data: { path: '/data/browser-shots/chat/row.png' }
    })
    expect(saved.map((s) => s.name)).toEqual(['row'])
  })

  it('never lets a PNG through any command but the save that kept it, and leaves JPEG frames alone', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const browser = adapter.instances[0],
      jpeg: BrowserResult = { ok: true, data: { mimeType: 'image/jpeg', base64: 'AAAA', width: 2, height: 2 } }
    browser.respond = (command) =>
      command.op === 'screenshot' ? jpeg : command.op === 'reload' || command.op === 'dialog' ? shotAnswer : undefined
    expect(await manager.run(own, { op: 'reload' }, signal())).toEqual(notSaved)
    expect(await manager.run(own, { op: 'dialog', accept: false }, signal())).toEqual(notSaved)
    expect(await manager.run(own, { op: 'screenshot' }, signal())).toEqual(jpeg)
    // A dialog answered with nothing suspended answers as it always did.
    browser.respond = undefined
    expect(await manager.run(own, { op: 'dialog', accept: true }, signal())).toEqual({ ok: true, data: null })
    expect(saved).toEqual([])
  })
})
describe('saved screenshots and the vault scrub', () => {
  // A saved API key is "zumibot": the data folder's own name must not be hidden in the path the agent attaches.
  const make = async (path: string) => {
    await manager.close()
    let id = 0
    const shots: NonNullable<BrowserManagerDependencies['shots']> = {
      save: async (_chat, name, bytes) => ({ path: `${path}/${name}.png`, bytes: bytes.byteLength })
    }
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => `request${++id}`,
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async (handoff) => {
        handoffs.push({ ...handoff })
      },
      shots,
      vault: {
        item: () => null,
        status: () => 'ready',
        addApproval: async () => {},
        approve: async () => 'unavailable',
        secrets: () => ({ values: ['zumibot'], cards: [] }),
        grantedValues: () => []
      }
    })
  }
  const H = '[hidden by vault]'

  it('keeps the path of a successful save whole, whatever the vault holds', async () => {
    await make('/home/u/.local/share/zumibot/browser-shots/chat')
    const result = await manager.run(await owner('a'), { op: 'saveScreenshot', name: 'row-hover' }, signal())
    expect(result).toMatchObject({
      ok: true,
      data: { path: '/home/u/.local/share/zumibot/browser-shots/chat/row-hover.png', name: 'row-hover' }
    })
  })

  it('still scrubs a failure, and every other command, of the same secret', async () => {
    await make('/data/zumibot/shots')
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const browser = adapter.instances[0]
    browser.respond = (command) =>
      command.op === 'saveScreenshot'
        ? { ok: false, code: 'screenshot_failed', message: 'Failed near zumibot' }
        : command.op === 'tabs'
          ? { ok: true, data: { tabs: [{ id: 'tab1', title: 'zumibot', url: 'https://x.test/zumibot' }], activeTabId: 'tab1' } }
          : undefined
    expect(await manager.run(own, { op: 'saveScreenshot', name: 'x' }, signal())).toEqual({
      ok: false,
      code: 'screenshot_failed',
      message: `Failed near ${H}`
    })
    expect(await manager.run(own, { op: 'tabs' }, signal())).toEqual({
      ok: true,
      data: { tabs: [{ id: 'tab1', title: H, url: `https://x.test/${H}` }], activeTabId: 'tab1' }
    })
  })

  it('does not exempt a saveScreenshot answer the manager did not build', async () => {
    await make('/data/shots')
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    // The worker's own answer is never handed over as it is: keepShot rebuilds it or fails the command.
    adapter.instances[0].respond = (command) =>
      command.op === 'saveScreenshot' ? { ok: true, data: { path: 'zumibot', width: 1, height: 1 } } : undefined
    const result = await manager.run(own, { op: 'saveScreenshot', name: 'x' }, signal())
    expect(JSON.stringify(result)).not.toContain('zumibot')
  })
})
describe('agent viewport', () => {
  const small = { width: 800, height: 600, scale: 1 },
    wide = { width: 1440, height: 900, scale: 1 }
  const setWide = { op: 'setViewport' as const, width: 1440, height: 900 }

  it('applies the size once, answers with it and keeps references', async () => {
    const own = await owner('a'),
      observation = await manager.run(own, { op: 'observe' }, signal())
    if (!observation.ok) throw Error('Observation failed')
    const stamp = (observation.data as { stamp: BrowserStamp }).stamp,
      instance = adapter.instances[0]
    expect(await manager.run(own, setWide, signal())).toEqual({ ok: true, data: { width: 1440, height: 900 } })
    expect(instance.viewports).toEqual([wide])
    expect(await manager.run(own, setWide, signal())).toEqual({ ok: true, data: { width: 1440, height: 900 } })
    expect(instance.viewports).toEqual([wide])
    // Owned by the manager: the adapter is resized, never asked to execute it, and a resize voids no reference.
    expect(instance.commands.map((c) => c.op)).toEqual(['observe'])
    expect(await manager.run(own, { op: 'click', stamp, ref: 'e1' }, signal())).toEqual({ ok: true, data: null })
    expect(instance.observations).toBe(0)
  })

  it('bounds a size it is handed directly', async () => {
    const own = await owner('a')
    expect(await manager.run(own, { op: 'setViewport', width: 4000, height: 100 }, signal())).toEqual({
      ok: true,
      data: { width: 1920, height: 200 }
    })
    expect(adapter.instances[0].viewports).toEqual([{ width: 1920, height: 200, scale: 1 }])
  })

  it("keeps the watching viewer's pixel density", async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v'))
    await manager.resize('v', { width: 390, height: 586, scale: 2 })
    expect(await manager.run(await owner('a'), setWide, signal())).toEqual({ ok: true, data: { width: 1440, height: 900 } })
    expect(adapter.instances[0].viewports.at(-1)).toEqual({ width: 1440, height: 900, scale: 1.75 })
    await sub.close()
  })

  it('wins over a viewer while the agent holds the lease and gives the viewer its size back on release', async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v')),
      instance = adapter.instances[0],
      own = await owner('a')
    await manager.resize('v', small)
    expect(instance.viewports).toEqual([small])
    expect(await manager.run(own, setWide, signal())).toMatchObject({ ok: true })
    expect(instance.viewports).toEqual([small, wide])
    await manager.resize('v', small)
    expect(instance.viewports).toEqual([small, wide])
    await manager.run(own, { op: 'release' }, signal())
    await tick()
    expect(instance.viewports).toEqual([small, wide, small])
    // The next ownership period starts on the viewer's size.
    expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(true)
    expect(instance.viewports).toEqual([small, wide, small])
    await sub.close()
  })

  it.each(['turn end', 'lease idle'] as const)('drops the override at %s', async (how) => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v')),
      instance = adapter.instances[0],
      own = await owner('a')
    await manager.resize('v', small)
    await manager.run(own, setWide, signal())
    expect(instance.viewports).toEqual([small, wide])
    if (how === 'turn end') await manager.endTurn(own.turnId)
    else await vi.advanceTimersByTimeAsync(120000)
    await tick()
    expect(instance.viewports).toEqual([small, wide, small])
    await sub.close()
  })

  it('never hands the override to the next turn', async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v')),
      instance = adapter.instances[0]
    const first = await owner('a', 'first'),
      second = await owner('a', 'second')
    await manager.resize('v', small)
    await manager.run(first, setWide, signal())
    const waiting = manager.run(second, { op: 'observe' }, signal())
    await tick()
    expect(instance.commands.map((c) => c.op)).toEqual([])
    await manager.run(first, { op: 'release' }, signal())
    expect((await waiting).ok).toBe(true)
    expect(instance.viewports).toEqual([small, wide, small])
    await sub.close()
  })

  it('drops the override when the browser relaunches', async () => {
    const sub = await manager.watch({ agent: 'a' }, viewer('v')),
      own = await owner('a')
    await manager.resize('v', small)
    await manager.run(own, setWide, signal())
    const first = adapter.instances[0]
    expect(first.viewports).toEqual([small, wide])
    first.closed = true
    first.listeners.forEach((fn) => fn())
    await tick()
    expect((await manager.run(own, { op: 'observe' }, signal())).ok).toBe(true)
    expect(adapter.instances).toHaveLength(2)
    expect(adapter.instances[1].viewports).toEqual([small])
    await sub.close()
  })
})
describe('vault fills', () => {
  type Ask = {
    o: Parameters<NonNullable<BrowserManagerDependencies['vault']>['approve']>[0]
    answer: ReturnType<typeof deferred<'allow' | 'deny' | 'interrupted' | 'pending' | 'unavailable'>>
  }
  const card = (): VaultItem => ({
    id: 'c1',
    updatedAt: 1,
    name: 'Work Visa',
    agents: ['a'],
    kind: 'card',
    holder: 'Bob',
    number: '4242 4242 4242 4242',
    expiry: '07/29',
    cvc: '123',
    approved: []
  })
  const pair = (site: string, frameSite: string): BrowserResult => ({ ok: true, data: { approve: { site, frameSite } } })
  let items: VaultItem[],
    asks: Ask[],
    added: [string, string, string][],
    status: VaultStatus,
    longValues: string[] = []
  const vault = (): NonNullable<BrowserManagerDependencies['vault']> => ({
    item: (id) => structuredClone(items.find((i) => i.id === id) ?? null),
    status: () => status,
    addApproval: async (id, site, frameSite) => {
      added.push([id, site, frameSite])
      const item = items.find((i) => i.id === id)
      if (item?.kind === 'card') item.approved.push({ site, frameSite, at: 1 })
    },
    approve: (o, _signal) => {
      const answer = deferred<'allow' | 'deny' | 'interrupted' | 'pending' | 'unavailable'>()
      asks.push({ o, answer })
      return answer.promise
    },
    secrets: () => ({ values: ['correct-horse', 'az-pat-value-0001', ...longValues], cards: ['4242424242424242'] }),
    grantedValues: () => []
  })
  beforeEach(async () => {
    items = [card()]
    asks = []
    added = []
    status = 'ready'
    longValues = []
    await manager.close()
    let id = 0
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => `request${++id}`,
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async (handoff) => {
        handoffs.push({ ...handoff })
      },
      vault: vault()
    })
  })
  const observed = async (own: BrowserOwner) => {
    const o = await manager.run(own, { op: 'observe' }, signal())
    if (!o.ok) throw Error('Observation failed')
    return (o.data as { stamp: BrowserStamp }).stamp
  }
  const fillCommand = (stamp: BrowserStamp, field: 'number' | 'password' = 'number', item = 'c1') => ({
    op: 'fillVault' as const,
    stamp,
    ref: 'e1',
    item,
    field
  })

  it('fills after Allow and remembers the pair', async () => {
    const own = await owner('a'),
      stamp = await observed(own),
      browser = adapter.instances[0]
    browser.fillResults = [pair('shop.example.com', 'js.stripe.com')]
    const filling = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    expect(asks[0].o).toEqual({
      owner: own,
      itemId: 'c1',
      itemName: 'Work Visa',
      label: 'Visa •4242',
      site: 'shop.example.com',
      frameSite: 'js.stripe.com'
    })
    // The lease is kept while the card waits: no idle expiry hands the browser on or voids the stamp.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    asks[0].answer.resolve('allow')
    const result = await filling
    expect(result).toEqual({ ok: true, data: { filled: true, item: 'Work Visa', field: 'number' } })
    expect(added).toEqual([['c1', 'shop.example.com', 'js.stripe.com']])
    expect(browser.fills).toHaveLength(2)
    expect(browser.fills[0]).toMatchObject({
      stamp,
      ref: 'e1',
      value: '4242424242424242',
      secret: true,
      mask: true,
      target: 'input',
      loose: true,
      hosts: { kind: 'card', approved: [] }
    })
    expect(browser.fills[1]).toMatchObject({
      hosts: { kind: 'card', approved: [{ site: 'shop.example.com', frameSite: 'js.stripe.com' }] }
    })
    expect(browser.observations).toBe(0)
    expect(JSON.stringify(result)).not.toContain('4242')
    // An agent's fill never reaches execute, where a value could ride along.
    expect(browser.commands.map((c) => c.op)).toEqual(['observe'])
    // The pair is remembered: the next fill asks nobody.
    expect(await manager.run(own, fillCommand(stamp), signal())).toMatchObject({ ok: true, data: { filled: true } })
    expect(asks).toHaveLength(1)
  })

  it('Deny types nothing', async () => {
    const own = await owner('a'),
      stamp = await observed(own),
      browser = adapter.instances[0]
    browser.fillResults = [pair('shop.example.com', 'shop.example.com')]
    const denied = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    asks[0].answer.resolve('deny')
    expect(await denied).toMatchObject({ ok: false, code: 'denied' })
    browser.fillResults = [pair('shop.example.com', 'shop.example.com')]
    const stopped = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    asks[1].answer.resolve('interrupted')
    expect(await stopped).toMatchObject({ ok: false, code: 'cancelled' })
    // Another card already waiting on this browser is not the user's Deny.
    browser.fillResults = [pair('shop.example.com', 'shop.example.com')]
    const busy = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(3))
    asks[2].answer.resolve('pending')
    expect(await busy).toEqual({ ok: false, code: 'approval_pending', message: 'Another vault approval is already waiting for the user.' })
    // A turn with no card to show is not the user's Deny either: nobody could click.
    browser.fillResults = [pair('shop.example.com', 'shop.example.com')]
    const unseen = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(4))
    asks[3].answer.resolve('unavailable')
    expect(await unseen).toEqual({ ok: false, code: 'approval_unavailable', message: 'No approval card could be shown for this turn.' })
    // Only the checking passes reached the page, and each of those stopped at the approval.
    expect(browser.fills).toHaveLength(4)
    expect(added).toEqual([])
  })

  it.each(['grant removed', 'item deleted'] as const)(
    'refuses a fill whose grant was removed while its approval waited: %s',
    async (change) => {
      const own = await owner('a'),
        stamp = await observed(own),
        browser = adapter.instances[0]
      browser.fillResults = [pair('shop.example.com', 'js.stripe.com')]
      const filling = manager.run(own, fillCommand(stamp), signal())
      await vi.waitFor(() => expect(asks).toHaveLength(1))
      if (change === 'grant removed') items[0].agents = []
      else items = []
      asks[0].answer.resolve('allow')
      expect(await filling).toMatchObject({ ok: false, code: 'not_allowed' })
      expect(browser.fills).toHaveLength(1)
      // An Allow given for an agent that lost the card remembers nothing.
      expect(added).toEqual([])
    }
  )

  it('rechecks hosts after an approval', async () => {
    const own = await owner('a'),
      stamp = await observed(own),
      browser = adapter.instances[0]
    // The page moved to another checkout while the first card waited.
    browser.fillResults = [pair('shop.example.com', 'js.stripe.com'), pair('evil.example.net', 'js.stripe.com')]
    const filling = manager.run(own, fillCommand(stamp), signal())
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    asks[0].answer.resolve('allow')
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    expect(asks[1].o).toMatchObject({ site: 'evil.example.net', frameSite: 'js.stripe.com' })
    asks[1].answer.resolve('deny')
    expect(await filling).toMatchObject({ ok: false, code: 'denied' })
    expect(added).toEqual([['c1', 'shop.example.com', 'js.stripe.com']])
    expect(browser.fills).toHaveLength(2)
    // A login re-checked after the wait fails on its own: the worker answers wrong_site.
    items.push({
      id: 'l1',
      updatedAt: 1,
      name: 'Mail',
      agents: ['a'],
      kind: 'login',
      sites: ['mail.example.com'],
      username: 'bob',
      password: 'correct-horse',
      totp: null
    })
    browser.fillResults = [{ ok: false, code: 'wrong_site', message: 'This login is saved for mail.example.com' }]
    expect(await manager.run(own, fillCommand(stamp, 'password', 'l1'), signal())).toEqual({
      ok: false,
      code: 'wrong_site',
      message: 'This login is saved for mail.example.com'
    })
    expect(browser.fills.at(-1)).toMatchObject({
      value: 'correct-horse',
      target: 'password',
      loose: false,
      hosts: { kind: 'login', sites: ['mail.example.com'] }
    })
  })

  it('refuses a fill without a usable vault', async () => {
    const own = await owner('a'),
      stamp = await observed(own),
      browser = adapter.instances[0]
    status = 'keyMismatch'
    expect(await manager.run(own, fillCommand(stamp), signal())).toMatchObject({ ok: false, code: 'vault_unavailable' })
    status = 'ready'
    expect(await manager.run(own, fillCommand(stamp, 'number', 'nope'), signal())).toMatchObject({ ok: false, code: 'not_allowed' })
    expect(await manager.run(own, fillCommand(stamp, 'password'), signal())).toMatchObject({ ok: false, code: 'no_field' })
    expect(browser.fills).toEqual([])
  })

  it('sends an expiry part as not secret but masked, so a select may take it and an input masks it', async () => {
    items[0] = { ...card(), approved: [{ site: 'shop.example.com', frameSite: 'js.stripe.com', at: 1 }] } as VaultItem
    const own = await owner('a'),
      stamp = await observed(own),
      browser = adapter.instances[0]
    browser.fillResults = [{ ok: true, data: { filled: true } }]
    expect(await manager.run(own, { op: 'fillVault', stamp, ref: 'e1', item: 'c1', field: 'expiryYear' }, signal())).toMatchObject({
      ok: true
    })
    expect(browser.fills[0]).toMatchObject({ value: '2029', secret: false, mask: true, target: 'inputOrSelect' })
  })

  it('cuts page strings to their limits only after the scrub', async () => {
    const own = await owner('a')
    await observed(own)
    const browser = adapter.instances[0],
      H = '[hidden by vault]'
    // The instance hands over strings past the final limits, so a secret a limit falls inside is still whole here.
    browser.respond = (command) =>
      command.op === 'observe'
        ? {
            ok: true,
            data: {
              stamp: { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' },
              text: `${'a'.repeat(31995)} correct-horse`,
              elements: [
                {
                  ref: 'e1',
                  role: `${'r'.repeat(75)} correct-horse`,
                  name: `${'x'.repeat(249)} az-pat-value-0001`,
                  text: `${'t'.repeat(250)} 4242 4242 4242 4242`
                }
              ]
            }
          }
        : command.op === 'tabs'
          ? {
              ok: true,
              data: {
                tabs: [
                  { id: 'tab1', title: `${'y'.repeat(495)} correct-horse`, url: `https://x.test/${'p'.repeat(8170)}?k=az-pat-value-0001` }
                ],
                activeTabId: 'tab1',
                dialog: {
                  tabId: 'tab1',
                  type: 'prompt',
                  message: `${'m'.repeat(1995)} correct-horse`,
                  defaultValue: `${'d'.repeat(1995)} az-pat-value-0001`
                },
                fileChooser: null
              }
            }
          : undefined
    const seen = await manager.run(own, { op: 'observe' }, signal())
    const element = {
      ref: 'e1',
      role: `${'r'.repeat(75)} ${H}`.slice(0, 80),
      name: `${'x'.repeat(249)} ${H}`.slice(0, 256),
      text: `${'t'.repeat(250)} ${H}`.slice(0, 256)
    }
    expect(seen).toEqual({
      ok: true,
      data: {
        stamp: { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' },
        elements: [element],
        text: `${'a'.repeat(31995)} ${H}`.slice(0, 32000 - element.role.length - element.name.length - element.text.length)
      }
    })
    expect(await manager.run(own, { op: 'tabs' }, signal())).toEqual({
      ok: true,
      data: {
        tabs: [
          { id: 'tab1', title: `${'y'.repeat(495)} ${H}`.slice(0, 500), url: `https://x.test/${'p'.repeat(8170)}?k=${H}`.slice(0, 8192) }
        ],
        activeTabId: 'tab1',
        dialog: {
          tabId: 'tab1',
          type: 'prompt',
          message: `${'m'.repeat(1995)} ${H}`.slice(0, 2000),
          defaultValue: `${'d'.repeat(1995)} ${H}`.slice(0, 2000)
        },
        fileChooser: null
      }
    })
  })

  it('never shows the start of a secret the worker cut, when replacements before it shortened the string', async () => {
    const own = await owner('a')
    await observed(own)
    const browser = adapter.instances[0],
      H = '[hidden by vault]',
      V = 'k'.repeat(4200)
    // What the replacements took out moves a cut in steps of 256, so the cut's length never tells a secret's length.
    const up = (removed: number) => Math.ceil(removed / 256) * 256
    longValues = [V]
    // All the worker's own cut left of the saved card: its first digits, at the very end of each string it cut. Two 4 200-character
    // values before them shrink the string by 8 366 characters, so a cut at the final limit alone would land past them.
    const start = '4242 42',
      fill = (cap: number, mark: string) => `${V} ${V} ${mark.repeat(cap - 8402 - start.length - 1)} ${start}`
    const stamp = { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' }
    let observation: unknown
    browser.respond = (command) =>
      command.op === 'observe'
        ? { ok: true, data: observation }
        : command.op === 'tabs'
          ? {
              ok: true,
              data: {
                tabs: [{ id: 'tab1', title: fill(500 + 8192, 'y'), url: fill(8192 + 8192, 'p') }],
                activeTabId: 'tab1',
                dialog: { tabId: 'tab1', type: 'prompt', message: fill(2000 + 8192, 'm'), defaultValue: fill(2000 + 8192, 'd') },
                fileChooser: null
              }
            }
          : undefined
    // Page text cut by the worker at 32 000 + 8 192 (no elements): only what lies 7 999 characters before that cut, counted after
    // the replacements, is shown.
    observation = { stamp, text: fill(32000 + 8192, 'a'), elements: [] }
    const texted = await manager.run(own, { op: 'observe' }, signal())
    expect(texted).toEqual({
      ok: true,
      data: { stamp, elements: [], text: `${H} ${H} ${'a'.repeat(32000 + 8192 - 7999 - up(2 * (4200 - H.length)) - 2 * H.length - 2)}` }
    })
    // An element name cut at 256 + 8 192: nothing of it is far enough from that cut. Its page text is not cut, so all of it shows.
    const element = { ref: 'e1', role: 'button', name: fill(256 + 8192, 'x'), text: '' }
    observation = { stamp, text: `Total ${V}`, elements: [element] }
    expect(await manager.run(own, { op: 'observe' }, signal())).toEqual({
      ok: true,
      data: { stamp, elements: [{ ...element, name: '' }], text: `Total ${H}` }
    })
    const tabs = await manager.run(own, { op: 'tabs' }, signal())
    expect(tabs).toEqual({
      ok: true,
      data: {
        tabs: [{ id: 'tab1', title: '', url: `${H} ${H}`.slice(0, 8192 + 8192 - 7999 - up(2 * (4200 - H.length))) }],
        activeTabId: 'tab1',
        dialog: { tabId: 'tab1', type: 'prompt', message: '', defaultValue: '' },
        fileChooser: null
      }
    })
    for (const r of [texted, tabs]) expect(JSON.stringify(r)).not.toContain('4242')
    // A string the worker did not cut keeps its whole limit after the scrub.
    observation = { stamp, text: 'Pay', elements: [{ ...element, name: `${V} ok` }] }
    expect(await manager.run(own, { op: 'observe' }, signal())).toEqual({
      ok: true,
      data: { stamp, elements: [{ ...element, name: `${H} ok` }], text: 'Pay' }
    })
    // So does one it cut whose replacements took out nothing: passwords that grow into the marker.
    const pay = { ref: 'e1', role: 'button', name: 'Pay', text: '' },
      grown = `${'correct-horse '.repeat(10)}`
    observation = { stamp, text: grown + 'a'.repeat(32000 + 8192 - 9 - grown.length), elements: [pay] }
    expect(await manager.run(own, { op: 'observe' }, signal())).toEqual({
      ok: true,
      data: { stamp, elements: [pay], text: `${`${H} `.repeat(10)}${'a'.repeat(32000)}`.slice(0, 32000 - 9) }
    })
    // A 100-character value replaced once takes out 83 characters, which count as 256: the cut moves that far, never by 83.
    const W = 'w'.repeat(100)
    longValues = [V, W]
    const prose = `${W} ${grown}`
    observation = { stamp, text: prose + 'a'.repeat(32000 + 8192 - 9 - prose.length), elements: [pay] }
    expect(await manager.run(own, { op: 'observe' }, signal())).toEqual({
      ok: true,
      data: { stamp, elements: [pay], text: `${H} ${`${H} `.repeat(10)}${'a'.repeat(32000)}`.slice(0, 32000 + 8192 - 9 - 7999 - 256) }
    })
  })

  it('scrubs vault secrets from observations, tab titles and errors', async () => {
    const own = await owner('a')
    await observed(own)
    const browser = adapter.instances[0]
    browser.respond = (command) =>
      command.op === 'observe'
        ? {
            ok: true,
            data: {
              stamp: { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' },
              text: 'Your password: correct-horse',
              elements: [{ ref: 'e1', role: 'textbox', name: 'Card 4242 4242 4242 4242', text: '' }]
            }
          }
        : command.op === 'tabs'
          ? {
              ok: true,
              data: {
                tabs: [{ id: 'tab1', title: 'Paid with 4242-4242-4242-4242', url: 'https://x.test/?key=az-pat-value-0001' }],
                activeTabId: 'tab1'
              }
            }
          : command.op === 'reload'
            ? { ok: false, code: 'command_failed', message: 'Failed near correct-horse' }
            : undefined
    const results = [
      await manager.run(own, { op: 'observe' }, signal()),
      await manager.run(own, { op: 'tabs' }, signal()),
      await manager.run(own, { op: 'reload' }, signal())
    ]
    const json = JSON.stringify(results)
    for (const secret of ['correct-horse', '4242', 'az-pat-value-0001']) expect(json).not.toContain(secret)
    expect(results).toEqual([
      {
        ok: true,
        data: {
          stamp: { generation: browser.generation, tabId: 'tab1', observationId: 'obs0' },
          text: 'Your password: [hidden by vault]',
          elements: [{ ref: 'e1', role: 'textbox', name: 'Card [hidden by vault]', text: '' }]
        }
      },
      {
        ok: true,
        data: {
          tabs: [{ id: 'tab1', title: 'Paid with [hidden by vault]', url: 'https://x.test/?key=[hidden by vault]' }],
          activeTabId: 'tab1'
        }
      },
      { ok: false, code: 'command_failed', message: 'Failed near [hidden by vault]' }
    ])
  })
})

describe('recording a task (teach by demo)', () => {
  type Rec = Omit<BrowserRecordMessage, 'type' | 'watchId'>
  const PW = 'hunter22-correct-horse'
  const granted: GrantedValue[] = [
    { item: 'i1', field: 'username', value: 'ada@example.com', secret: false },
    { item: 'i1', field: 'password', value: PW, secret: true }
  ]
  const field = (name: string, nth = 0) => ({ role: 'textbox', name, nth })
  let ended: { agent: string; steps: BrowserAction[]; startUrl: string }[]
  let titles: (string | undefined)[]
  // What the saving of a draft does: absent returns nothing at once.
  let saving: (() => Promise<string | undefined>) | undefined
  let vaultStatus: VaultStatus
  const recViewer = (id: string) => {
    const messages: Rec[] = []
    return { ...viewer(id), messages, sendRecording: (m: Rec) => void messages.push(structuredClone(m)) }
  }
  const make = async (withVault = true) => {
    await manager.close()
    let id = 0
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => `request${++id}`,
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async (handoff) => {
        handoffs.push({ ...handoff })
      },
      onRecordingEnded: (agent, steps, startUrl, pageTitle) => {
        ended.push({ agent, steps, startUrl })
        titles.push(pageTitle)
        return saving?.()
      },
      ...(withVault
        ? {
            vault: {
              item: () => null,
              status: () => vaultStatus,
              addApproval: async () => {},
              approve: async () => 'deny' as const,
              secrets: () => ({ values: [PW, 'someone-elses-secret'], cards: ['4242424242424242'] }),
              grantedValues: () => structuredClone(granted)
            }
          }
        : {})
    })
  }
  /** A watching viewer, recording, on a page at a known URL. */
  const start = async (id = 'v', url = 'https://shop.test/login') => {
    const v = recViewer(id),
      sub = await manager.watch({ agent: 'a' }, v)
    adapter.instances[0].tabs[0].url = url
    await manager.record(id, true)
    return { v, sub, page: adapter.instances[0], emit: (e: RawRecEvent) => adapter.instances[0].recordCallback?.(e) }
  }
  const last = (v: { messages: Rec[] }) => v.messages.at(-1)!
  beforeEach(async () => {
    ended = []
    titles = []
    saving = undefined
    vaultStatus = 'ready'
    await make()
  })

  it.each(['keyMissing', 'keyMismatch'] as const)(
    'refuses to start while the vault is %s: its secrets are unknown, so a typed card number would be kept',
    async (status) => {
      const v = recViewer('v')
      await manager.watch({ agent: 'a' }, v)
      vaultStatus = status
      await expect(manager.record('v', true)).rejects.toThrow(RECORD_NEEDS_VAULT)
      expect(adapter.instances[0].recordCallback).toBeUndefined()
      expect(v.messages).toEqual([])
      // Nothing was taken: the person is not left in control of a browser they never recorded.
      expect(v.statuses.at(-1)!.control).not.toBe('you')
      vaultStatus = 'ready'
      await manager.record('v', true)
      expect(adapter.instances[0].recordCallback).toBeDefined()
    }
  )
  it('records with no vault at all: there is nothing to hide', async () => {
    await make(false)
    const v = recViewer('v')
    await manager.watch({ agent: 'a' }, v)
    await manager.record('v', true)
    expect(adapter.instances[0].recordCallback).toBeDefined()
  })

  it('takes control when nobody holds it, and starts on the page the person is on', async () => {
    const { v, page } = await start()
    expect(v.statuses.at(-1)!.control).toBe('you')
    expect(page.recordCallback).toBeDefined()
    // Replay starts on the same page: an open step, and nothing else yet.
    expect(last(v)).toEqual({ state: 'on', steps: [{ op: 'open', url: 'https://shop.test/login' }], grab: false })
  })
  it('does not add an open step for a page that is not http(s)', async () => {
    const { v } = await start('v', 'about:blank')
    expect(last(v).steps).toEqual([])
  })
  it('is refused while another viewer holds control, and never starts the recorder', async () => {
    const a = recViewer('a'),
      b = recViewer('b')
    await manager.watch({ agent: 'a' }, a)
    await manager.watch({ agent: 'a' }, b)
    await manager.takeControl('b')
    await expect(manager.record('a', true)).rejects.toThrow()
    expect(adapter.instances[0].recordCallback).toBeUndefined()
    expect(a.messages).toEqual([])
  })
  it('is refused for a viewer that is not watching with frames', async () => {
    await expect(manager.record('nobody', true)).rejects.toThrow()
  })
  it('streams classified steps: clicks, a typed value, a select, a key, a new tab, an upload', async () => {
    const { v, emit } = await start()
    emit({ tabId: 'tab1', kind: 'click', target: field('Email') })
    emit({ tabId: 'tab1', kind: 'value', target: field('Email'), value: 'ada@example.com', password: false })
    emit({ tabId: 'tab1', kind: 'value', target: field('Note'), value: 'March', password: false })
    emit({ tabId: 'tab1', kind: 'select', target: { role: 'combobox', name: 'Plan', nth: 0 }, values: ['pro'] })
    emit({ tabId: 'tab1', kind: 'press', target: field('Note'), key: 'Enter' })
    emit({ tabId: 'tab1', kind: 'fileChooser' })
    expect(last(v).steps).toEqual([
      { op: 'open', url: 'https://shop.test/login' },
      // The click on Email folded into the typing, and the username is a reference to its item.
      { op: 'fill', target: field('Email'), item: 'i1', field: 'username' },
      { op: 'type', target: field('Note'), text: 'March' },
      { op: 'select', target: { role: 'combobox', name: 'Plan', nth: 0 }, values: ['pro'] },
      { op: 'press', target: field('Note'), key: 'Enter' },
      { op: 'unsupported', what: 'upload' }
    ])
  })
  it('never sends or hands over a secret value, and the typed value never appears in a message', async () => {
    const { v, sub, emit } = await start()
    emit({ tabId: 'tab1', kind: 'value', target: field('Password'), value: PW, password: true })
    emit({ tabId: 'tab1', kind: 'value', target: field('Pass 2'), value: 'not-in-vault', password: true })
    emit({ tabId: 'tab1', kind: 'value', target: field('Notes'), value: `my pw is ${PW}`, password: false })
    emit({ tabId: 'tab1', kind: 'value', target: field('Card'), value: '4242 4242 4242 4242', password: false })
    emit({ tabId: 'tab1', kind: 'value', target: field('Other'), value: 'xx someone-elses-secret', password: false })
    // A page that names its button after the password: the target is scrubbed like any page string.
    emit({ tabId: 'tab1', kind: 'click', target: { role: 'button', name: `Use ${PW}`, nth: 0 } })
    expect(last(v).steps.slice(1)).toEqual([
      { op: 'fill', target: field('Password'), item: 'i1', field: 'password' },
      { op: 'fill', target: field('Pass 2'), item: null, field: 'password' },
      { op: 'fill', target: field('Notes'), item: null, field: 'password' },
      { op: 'fill', target: field('Card'), item: null, field: 'number' },
      { op: 'fill', target: field('Other'), item: null, field: 'password' },
      { op: 'click', target: { role: 'button', name: 'Use [hidden by vault]', nth: 0 } }
    ])
    await sub.close()
    const everything = JSON.stringify([v.messages, ended])
    for (const secret of [PW, 'not-in-vault', 'someone-elses-secret', '4242 4242', 'ada@example.com'])
      expect(everything).not.toContain(secret)
    expect(everything).not.toContain('"value"')
    expect(everything).not.toContain('"text"')
  })
  it('puts the panel’s own navigation in as steps, in order, and nothing for a new or closed tab', async () => {
    const { v, page } = await start()
    const nav = (command: BrowserCommand) => manager.navigate('v', command)
    await nav({ op: 'navigate', url: 'https://shop.test/cart' })
    await nav({ op: 'back' })
    await nav({ op: 'forward' })
    await nav({ op: 'reload' })
    await nav({ op: 'newTab' })
    page.tabs.push({ id: 'tab9', title: '', url: 'about:blank' })
    page.activeTabId = 'tab9'
    await nav({ op: 'selectTab', tabId: 'tab9' })
    await nav({ op: 'dialog', accept: true, text: 'Ada' })
    await nav({ op: 'dialog', accept: false })
    expect(last(v).steps).toEqual([
      { op: 'open', url: 'https://shop.test/login' },
      { op: 'open', url: 'https://shop.test/cart' },
      { op: 'back' },
      { op: 'forward' },
      { op: 'reload' },
      { op: 'tab', index: 2 },
      { op: 'dialog', accept: true, text: 'Ada' },
      { op: 'dialog', accept: false }
    ])
  })
  it('keeps a dialog answer that holds a secret as a plain accept, and records no step for a typed URL that holds one', async () => {
    const { v } = await start()
    await manager.navigate('v', { op: 'dialog', accept: true, text: PW })
    await manager.navigate('v', { op: 'navigate', url: `https://shop.test/?k=${PW}` })
    const json = JSON.stringify(last(v).steps)
    expect(json).not.toContain(PW)
    expect(json).not.toContain('hidden by vault')
    expect(last(v).steps.slice(1)).toEqual([{ op: 'dialog', accept: true }])
  })
  it('does not record a panel command that failed', async () => {
    const { v, page } = await start()
    page.respond = () => ({ ok: false, code: 'command_failed', message: 'no' })
    await manager.navigate('v', { op: 'reload' })
    expect(last(v).steps).toHaveLength(1)
  })
  it('puts a tab step before the first thing done in a tab the page opened', async () => {
    const { v, page, emit } = await start()
    page.tabs.push({ id: 'tab2', title: '', url: 'https://pay.test/' })
    emit({ tabId: 'tab2', kind: 'click', target: { role: 'button', name: 'Pay', nth: 0 } })
    emit({ tabId: 'tab2', kind: 'click', target: { role: 'button', name: 'Pay', nth: 0 } })
    emit({ tabId: 'tab1', kind: 'click', target: { role: 'button', name: 'Back', nth: 0 } })
    expect(last(v).steps.slice(1)).toEqual([
      { op: 'tab', index: 1 },
      { op: 'click', target: { role: 'button', name: 'Pay', nth: 0 } },
      { op: 'click', target: { role: 'button', name: 'Pay', nth: 0 } },
      { op: 'tab', index: 0 },
      { op: 'click', target: { role: 'button', name: 'Back', nth: 0 } }
    ])
  })
  it('grab is one-shot: armed, then a grab step named grab1, and the viewer is told it is off', async () => {
    const { v, page, emit } = await start()
    await manager.grab('v', true)
    expect(page.grabbing).toBe(true)
    expect(last(v)).toMatchObject({ state: 'on', grab: true })
    emit({ tabId: 'tab1', kind: 'grab', target: { role: 'heading', name: 'Total', nth: 0 }, text: 'USD 42 and a secret text' })
    page.grabbing = false // the recorder disarms itself
    expect(last(v)).toMatchObject({ state: 'on', grab: false })
    expect(last(v).steps.at(-1)).toEqual({ op: 'grab', target: { role: 'heading', name: 'Total', nth: 0 }, name: 'grab1' })
    await manager.grab('v', true)
    emit({ tabId: 'tab1', kind: 'grab', target: { role: 'heading', name: 'Tax', nth: 0 }, text: 'x' })
    expect(last(v).steps.at(-1)).toMatchObject({ op: 'grab', name: 'grab2' })
    // The grabbed text is not part of any step or message.
    expect(JSON.stringify(v.messages)).not.toContain('USD 42')
  })
  it('grab needs a recording of this viewer', async () => {
    const v = recViewer('v')
    await manager.watch({ agent: 'a' }, v)
    await expect(manager.grab('v', true)).rejects.toThrow()
    expect(adapter.instances[0].grabbing).toBe(false)
  })
  it('stop ends with reason stopped, hands the draft over once, and counts the value still being typed', async () => {
    const { v, page, emit } = await start()
    emit({ tabId: 'tab1', kind: 'click', target: field('Email') })
    // The recorder flushes a focused field first when it is stopped.
    const flush = page.stopRecording.bind(page)
    page.stopRecording = async () => {
      page.recordCallback?.({ tabId: 'tab1', kind: 'value', target: field('Email'), value: 'half typed', password: false })
      await flush()
    }
    await manager.record('v', false)
    const steps: BrowserAction[] = [
      { op: 'open', url: 'https://shop.test/login' },
      { op: 'type', target: field('Email'), text: 'half typed' }
    ]
    expect(last(v)).toEqual({ state: 'off', steps, reason: 'stopped' })
    expect(ended).toEqual([{ agent: 'a', steps, startUrl: 'https://shop.test/login' }])
    expect(page.recordCallback).toBeUndefined()
    // Stopping again, or an event after the stop, changes nothing.
    await manager.record('v', false)
    expect(ended).toHaveLength(1)
    expect(v.messages.filter((m) => m.state === 'off')).toHaveLength(1)
  })
  it('stays under control after a stop: the person can record again', async () => {
    const { page } = await start()
    await manager.record('v', false)
    await manager.record('v', true)
    expect(page.recordCallback).toBeDefined()
    expect((await manager.status('a')).state).toBe('ready')
  })
  it('losing control ends it with reason control, keeps the steps so far, and ignores anything after', async () => {
    const { v, sub, page, emit } = await start()
    emit({ tabId: 'tab1', kind: 'click', target: field('Email') })
    const heard = page.recordCallback!
    await sub.close()
    expect(ended).toEqual([
      {
        agent: 'a',
        steps: [
          { op: 'open', url: 'https://shop.test/login' },
          { op: 'click', target: field('Email') }
        ],
        startUrl: 'https://shop.test/login'
      }
    ])
    expect(last(v)).toMatchObject({ state: 'off', reason: 'control' })
    expect(page.recordCallback).toBeUndefined()
    // A late event from the page (the flush of a value, say) is no step.
    const count = v.messages.length
    heard({ tabId: 'tab1', kind: 'click', target: field('Late') })
    heard({ tabId: 'tab1', kind: 'value', target: field('Late'), value: 'late', password: false })
    expect(v.messages).toHaveLength(count)
    expect(ended).toHaveLength(1)
  })
  it('releasing control ends it with reason control', async () => {
    const { v } = await start()
    await manager.releaseControl('v')
    expect(last(v)).toMatchObject({ state: 'off', reason: 'control' })
    expect(ended).toHaveLength(1)
  })
  it('a browser that restarts ends it with reason restart, once', async () => {
    const { v, page } = await start()
    const heard = page.recordCallback!
    page.closed = true
    page.listeners.forEach((fn) => fn())
    await tick()
    expect(last(v)).toMatchObject({ state: 'off', reason: 'restart' })
    expect(ended).toHaveLength(1)
    const count = v.messages.length
    heard({ tabId: 'tab1', kind: 'click', target: field('Late') })
    expect(v.messages).toHaveLength(count)
  })
  it('clearing the profile ends it with reason restart', async () => {
    const { v } = await start()
    await manager.clear('a')
    expect(last(v)).toMatchObject({ state: 'off', reason: 'restart' })
    expect(ended).toHaveLength(1)
  })
  it('ends with reason full at 200 steps and ignores the rest', async () => {
    const { v, emit } = await start()
    for (let i = 0; i < 250; i++) emit({ tabId: 'tab1', kind: 'click', target: { role: 'button', name: `b${i}`, nth: 0 } })
    expect(last(v)).toMatchObject({ state: 'off', reason: 'full' })
    expect(last(v).steps).toHaveLength(200)
    expect(ended).toHaveLength(1)
    expect(ended[0].steps).toHaveLength(200)
  })
  it('agent commands during a recording are refused or kept waiting, and add no step', async () => {
    const { v, page, emit } = await start()
    const own = await owner('a')
    const ctl = new AbortController()
    const running = manager.run(own, { op: 'observe' }, ctl.signal)
    await tick()
    // The agent never reached the page: the viewer holds control.
    expect(page.commands).toEqual([])
    ctl.abort()
    expect(await running).toMatchObject({ ok: false })
    expect(page.commands).toEqual([])
    expect(last(v).steps).toEqual([{ op: 'open', url: 'https://shop.test/login' }])
    // Recorder events are the person's: the manager only trusts them while it holds the viewer's control.
    emit({ tabId: 'tab1', kind: 'click', target: field('Email') })
    expect(last(v).steps).toHaveLength(2)
  })
  it('never waits for the draft to be kept: control is released while it is still saving', async () => {
    saving = () => new Promise<string | undefined>(() => {})
    const { v, sub } = await start()
    await manager.releaseControl('v')
    expect(last(v)).toMatchObject({ state: 'off', reason: 'control' })
    expect(ended).toHaveLength(1)
    // The same on a stop, and on losing the viewer.
    await manager.takeControl('v')
    await manager.record('v', true)
    await manager.record('v', false)
    await manager.record('v', true)
    await sub.close()
    expect(ended).toHaveLength(3)
  })
  it('tells the viewer the id of the kept recording in a follow-up saved message', async () => {
    saving = async () => 'rec-9'
    const { v, emit } = await start()
    emit({ tabId: 'tab1', kind: 'click', target: field('Email') })
    await manager.record('v', false)
    await tick()
    const states = v.messages.map((m) => m.state)
    expect(states.slice(-2)).toEqual(['off', 'saved'])
    expect(last(v)).toMatchObject({ state: 'saved', recordingId: 'rec-9' })
    expect(last(v).steps).toEqual(v.messages.at(-2)!.steps)
  })
  it('sends no saved message when nothing was kept, or the keeping failed', async () => {
    saving = async () => undefined
    const first = await start()
    await manager.record('v', false)
    await tick()
    expect(first.v.messages.some((m) => m.state === 'saved')).toBe(false)
    saving = async () => {
      throw new Error(`could not write ${PW}`)
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await manager.record('v', true)
      await manager.record('v', false)
      await tick()
      expect(first.v.messages.some((m) => m.state === 'saved')).toBe(false)
      expect(log).toHaveBeenCalledWith('browser recording not kept:', expect.any(String))
    } finally {
      log.mockRestore()
    }
  })
  it('scrubs vault values out of the start page title', async () => {
    const v = recViewer('v')
    await manager.watch({ agent: 'a' }, v)
    adapter.instances[0].tabs[0].title = `Welcome ${PW}`
    await manager.record('v', true)
    await manager.record('v', false)
    expect(titles).toEqual(['Welcome [hidden by vault]'])
    expect(JSON.stringify(titles)).not.toContain(PW)
  })
  it('a start page title is what the recording is named after, even when the page changes title later', async () => {
    const v = recViewer('v')
    await manager.watch({ agent: 'a' }, v)
    const page = adapter.instances[0]
    page.tabs[0].url = 'https://shop.test/login'
    page.tabs[0].title = 'Shop login'
    await manager.record('v', true)
    page.tabs[0].title = 'Order confirmed'
    await manager.record('v', false)
    expect(titles).toEqual(['Shop login'])
  })
  it('a typed URL that holds a secret records no step at all', async () => {
    const { v, page } = await start()
    const before = last(v).steps
    await manager.navigate('v', { op: 'navigate', url: `https://shop.test/?k=${PW}` })
    expect(last(v).steps).toEqual(before)
    // The page still moved: only the recording skipped it.
    expect(page.commands.at(-1)).toMatchObject({ op: 'navigate' })
    // A granted secret that is not in the vault's scrub list (a code) counts too.
    granted.push({ item: 'i2', field: 'code', value: '482913', secret: true })
    await manager.navigate('v', { op: 'navigate', url: 'https://shop.test/?otp=482913' })
    expect(last(v).steps).toEqual(before)
    await manager.navigate('v', { op: 'navigate', url: 'https://shop.test/cart' })
    expect(last(v).steps.at(-1)).toEqual({ op: 'open', url: 'https://shop.test/cart' })
    granted.pop()
  })
  it('a start URL that holds a secret records no open step, and the startUrl kept is scrubbed', async () => {
    const { v } = await start('v', `https://shop.test/?k=${PW}`)
    expect(last(v)).toEqual({ state: 'on', steps: [], grab: false })
    expect(JSON.stringify(v.messages)).not.toContain(PW)
    await manager.record('v', false)
    expect(JSON.stringify(ended)).not.toContain(PW)
  })
  it('a granted secret (a code) typed inside other text does not stay literal', async () => {
    granted.push({ item: 'i2', field: 'code', value: '482913', secret: true })
    const { v, emit } = await start()
    emit({ tabId: 'tab1', kind: 'value', target: field('Note'), value: 'my code is 482913 ok', password: false })
    expect(last(v).steps.at(-1)).toEqual({ op: 'fill', target: field('Note'), item: null, field: 'code' })
    expect(JSON.stringify(v.messages)).not.toContain('482913')
    granted.pop()
  })
  it('records with no vault: every value is literal', async () => {
    await make(false)
    const { v, emit } = await start()
    emit({ tabId: 'tab1', kind: 'value', target: field('Email'), value: 'ada@example.com', password: false })
    expect(last(v).steps.at(-1)).toEqual({ op: 'type', target: field('Email'), text: 'ada@example.com' })
  })
  it('a failed start leaves nothing recording', async () => {
    const v = recViewer('v')
    await manager.watch({ agent: 'a' }, v)
    adapter.instances[0].startRecording = async () => {
      throw new Error('boom')
    }
    await expect(manager.record('v', true)).rejects.toThrow()
    adapter.instances[0].startRecording = async (cb) => void (adapter.instances[0].recordCallback = cb)
    await manager.record('v', true)
    expect(last(v)).toMatchObject({ state: 'on' })
  })
})

describe('pick', () => {
  const CHAT = 'chat-1'
  const SECRET = 'hunter2-secret'
  const at = (generation: string) => ({ generation, tabId: 'tab1', x: 10, y: 10 })
  const element = (over: Record<string, unknown> = {}) => ({
    label: 'button.cta 100×20',
    selectors: ['#go'],
    box: { x: 1, y: 2, width: 100, height: 20, scrollX: 0, scrollY: 0, viewportWidth: 1280, viewportHeight: 720 },
    html: '<button id="go">Go</button>',
    style: { color: 'rgb(0, 0, 0)' },
    url: 'https://x.test/page?token=abc#top',
    title: 'Page',
    base64: FAKE_PNG,
    width: 100,
    height: 20,
    ...over
  })
  const recorded: { chatId: string; profile: { id: string; agent: string }; element: Record<string, unknown> }[] = []
  let recordError: Error | undefined
  const make = async () => {
    await manager.close()
    recorded.length = 0
    recordError = undefined
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => 'request',
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async () => {},
      vault: {
        item: () => null,
        status: () => 'ready',
        addApproval: async () => {},
        approve: async () => 'unavailable',
        secrets: () => ({ values: [SECRET], cards: [] }),
        grantedValues: () => []
      },
      picks: {
        record: async (chatId, profile, el) => {
          if (recordError) throw recordError
          recorded.push({ chatId, profile, element: { ...el } })
          return { id: 'abcdefghij12', role: 'target', label: el.label, page: 'https://x.test/page' }
        }
      }
    })
  }
  const watching = async (chatId: string | null = CHAT) => {
    const v = viewer('v1')
    const sub = await manager.watch({ agent: 'a', ...(chatId ? { chatId } : {}) }, v)
    return { v, sub, browser: adapter.instances[0] }
  }
  beforeEach(make)

  it('needs no control and returns only the chip, never the image', async () => {
    const { v, browser } = await watching()
    browser.pickResult = { ok: true, data: element() }
    const result = await manager.pick('v1', at(browser.generation), false)
    expect(result).toEqual({
      ok: true,
      data: { id: 'abcdefghij12', role: 'target', label: 'button.cta 100×20', page: 'https://x.test/page' }
    })
    expect(JSON.stringify(result)).not.toContain(FAKE_PNG)
    expect(JSON.stringify(result)).not.toContain('token')
    expect(v.statuses.at(-1)?.control).toBe('agent')
    expect(browser.picks).toEqual([{ x: 10, y: 10, hover: false }])
    // The full URL goes to the record only.
    expect(recorded[0]).toMatchObject({ chatId: CHAT, profile: { agent: 'a' }, element: { url: 'https://x.test/page?token=abc#top' } })
  })

  it('answers a hover with the rect and label and records nothing', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: { rect: { x: 1, y: 2, width: 3, height: 4 }, label: 'a 3×4' } }
    expect(await manager.pick('v1', at(browser.generation), true)).toEqual({
      ok: true,
      data: { rect: { x: 1, y: 2, width: 3, height: 4 }, label: 'a 3×4' }
    })
    expect(recorded).toEqual([])
  })

  it('refuses a pick on a viewer whose target has no chat, but allows a hover', async () => {
    const { browser } = await watching(null)
    browser.pickResult = { ok: true, data: { rect: { x: 0, y: 0, width: 1, height: 1 }, label: 'a' } }
    expect(await manager.pick('v1', at(browser.generation), false)).toMatchObject({ ok: false, code: 'no_chat' })
    expect(browser.picks).toEqual([])
    expect(await manager.pick('v1', at(browser.generation), true)).toMatchObject({ ok: true })
  })

  it('refuses a stale generation or tab, and a point outside the viewport', async () => {
    const { browser } = await watching()
    await expect(manager.pick('v1', at('old'), true)).rejects.toThrow('Stale browser pick')
    await expect(manager.pick('v1', { ...at(browser.generation), tabId: 'other' }, true)).rejects.toThrow('Stale browser pick')
    await expect(manager.pick('v1', { ...at(browser.generation), x: 99999 }, true)).rejects.toThrow('Pick outside viewport')
    await expect(manager.pick('nobody', at(browser.generation), true)).rejects.toThrow('Browser viewer is unavailable')
    expect(browser.picks).toEqual([])
  })

  it('masks a vault secret in the html, title, selector, label and a style value', async () => {
    const { browser } = await watching()
    browser.pickResult = {
      ok: true,
      data: element({
        label: `div.${SECRET} 5×5`,
        selectors: [`[data-k="${SECRET}"]`],
        html: `<p>${SECRET}</p>`,
        title: `T ${SECRET}`,
        style: { color: `x${SECRET}` }
      })
    }
    const result = await manager.pick('v1', at(browser.generation), false)
    expect(JSON.stringify([result, recorded])).not.toContain(SECRET)
    expect(recorded[0].element).toMatchObject({
      label: 'div.[hidden by vault] 5×5',
      selectors: ['[data-k="[hidden by vault]"]'],
      html: '<p>[hidden by vault]</p>',
      title: 'T [hidden by vault]',
      style: { color: 'x[hidden by vault]' }
    })
  })

  it('cuts the label to 120, the html to 2 KiB and the selectors to 300 after the scrub', async () => {
    const { browser } = await watching()
    browser.pickResult = {
      ok: true,
      data: element({ label: 'l'.repeat(5000), html: 'h'.repeat(9000), selectors: ['s'.repeat(400)], title: 't'.repeat(900) })
    }
    await manager.pick('v1', at(browser.generation), false)
    const el = recorded[0].element as { label: string; html: string; selectors: string[]; title: string }
    expect(el.label).toHaveLength(120)
    expect(el.html).toHaveLength(2048)
    expect(el.selectors[0]).toHaveLength(300)
    expect(el.title).toHaveLength(500)
  })

  it('passes a failure on, scrubbed and bounded, and records nothing', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: false, code: 'no_element', message: `Nothing near ${SECRET}` }
    expect(await manager.pick('v1', at(browser.generation), false)).toEqual({
      ok: false,
      code: 'no_element',
      message: 'Nothing near [hidden by vault]'
    })
    expect(recorded).toEqual([])
  })

  it('treats a dialog that opened mid-pick as no pick', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: { dialogPending: true } }
    expect(await manager.pick('v1', at(browser.generation), false)).toMatchObject({ ok: false, code: 'dialog_pending' })
    expect(await manager.pick('v1', at(browser.generation), true)).toMatchObject({ ok: false, code: 'dialog_pending' })
    expect(recorded).toEqual([])
  })

  it('fails closed on a result of the wrong shape', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: { label: 7 } }
    expect(await manager.pick('v1', at(browser.generation), false)).toMatchObject({ ok: false, code: 'command_failed' })
    expect(recorded).toEqual([])
  })

  it('maps the shot store refusals to their codes and sentences, and other failures to a fixed one', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: element() }
    recordError = new Error(SHOT_REFUSALS.many)
    expect(await manager.pick('v1', at(browser.generation), false)).toMatchObject({ ok: false, code: 'too_many_shots' })
    recordError = new Error(`ENOSPC at /data/${SECRET}`)
    const failed = await manager.pick('v1', at(browser.generation), false)
    expect(failed).toEqual({ ok: false, code: 'pick_failed', message: 'The pick could not be saved' })
  })

  it('drops a hover, never queues it, while an agent command runs', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: { rect: { x: 0, y: 0, width: 1, height: 1 }, label: 'a' } }
    browser.executeGate = deferred<BrowserResult>()
    const running = manager.run(await owner('a'), { op: 'observe' }, signal())
    await tick()
    expect(await manager.pick('v1', at(browser.generation), true)).toMatchObject({ ok: false, code: 'busy' })
    expect(browser.picks).toEqual([])
    browser.executeGate.resolve({ ok: true, data: null })
    await running
    expect(await manager.pick('v1', at(browser.generation), true)).toMatchObject({ ok: true })
  })

  it('drops a hover while a pick runs, and a pick waits for the agent command and never interleaves', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: element() }
    const order: string[] = []
    const instancePick = browser.pick.bind(browser)
    browser.pick = async (request, s) => {
      order.push('pick')
      return instancePick(request, s)
    }
    const gate = (browser.executeGate = deferred<BrowserResult>())
    // The command's own end, seen from the instance: the gate's answer is the last thing it does.
    browser.executeGate = { ...gate, promise: gate.promise.then((r) => (order.push('command done'), r)) }
    const running = manager.run(await owner('a'), { op: 'observe' }, signal())
    await tick()
    const picking = manager.pick('v1', at(browser.generation), false)
    await tick()
    expect(order).toEqual([])
    gate.resolve({ ok: true, data: null })
    await running
    expect(await picking).toMatchObject({ ok: true })
    expect(order).toEqual(['command done', 'pick'])
  })

  it('does not run a command that arrives during a pick until the pick is done', async () => {
    const { browser } = await watching()
    const gate = deferred<BrowserResult>()
    const order: string[] = []
    browser.pick = async () => {
      order.push('pick start')
      const r = await gate.promise
      order.push('pick end')
      return r
    }
    const picking = manager.pick('v1', at(browser.generation), false)
    await tick()
    const running = manager.run(await owner('a'), { op: 'observe' }, signal())
    await tick()
    expect(browser.commands).toEqual([])
    gate.resolve({ ok: true, data: element() })
    await picking
    await running
    expect(order).toEqual(['pick start', 'pick end'])
    expect(browser.commands.map((c) => c.op)).toEqual(['observe'])
  })

  it('at the shot cap answers too_many_shots and records nothing', async () => {
    const shotsRoot = join(root, 'shots')
    const shots = new BrowserShots(shotsRoot),
      store = new PickStore(shotsRoot)
    for (let i = 0; i < SHOTS_PER_CHAT_MAX; i++) await shots.save(CHAT, `s${i}`, Buffer.from(FAKE_PNG, 'base64'))
    const service = new PickService({
      store,
      shots,
      attachments: { stageBytes: async () => ({ ok: false, name: 'x', error: 'unused' }), discard: async () => {} },
      // Recording a pick never touches the browser: the after-shot's calls are not needed here.
      browser: () => ({}) as never,
      items: async () => [],
      running: () => false,
      broadcast: () => {},
      chatExists: async () => true,
      now: Date.now
    })
    await manager.close()
    manager = new BrowserManager({
      profiles,
      adapter,
      config: loadBrowserConfig({}),
      now: Date.now,
      newId: () => 'request',
      resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
      onHandoff: async () => {},
      picks: service
    })
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: element() }
    const result = await manager.pick('v1', at(browser.generation), false)
    expect(result).toMatchObject({ ok: false, code: 'too_many_shots' })
    expect(JSON.stringify(result)).not.toContain(FAKE_PNG)
    expect(await store.list(CHAT)).toEqual([])
  })

  it('answers no_chat when the chat was deleted while the user picked', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: element() }
    recordError = new Error('no_chat')
    expect(await manager.pick('v1', at(browser.generation), false)).toMatchObject({ ok: false, code: 'no_chat' })
    expect(recorded).toEqual([])
  })

  it('masks a vault secret in a hover label and in the stored url', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: { rect: { x: 0, y: 0, width: 1, height: 1 }, label: `div.${SECRET} 1×1` } }
    expect(await manager.pick('v1', at(browser.generation), true)).toMatchObject({ ok: true, data: { label: 'div.[hidden by vault] 1×1' } })
    browser.pickResult = { ok: true, data: element({ url: `https://x.test/p?key=${SECRET}` }) }
    await manager.pick('v1', at(browser.generation), false)
    expect(recorded[0].element.url).toBe('https://x.test/p?key=[hidden by vault]')
  })

  it('keeps at most five selectors', async () => {
    const { browser } = await watching()
    browser.pickResult = { ok: true, data: element({ selectors: ['#a', '#b', '#c', '#d', '#e', '#f', '#g'] }) }
    await manager.pick('v1', at(browser.generation), false)
    expect(recorded[0].element.selectors).toEqual(['#a', '#b', '#c', '#d', '#e'])
  })

  describe('a pick that waited for its turn', () => {
    const gated = async () => {
      const made = await watching()
      made.browser.pickResult = { ok: true, data: element() }
      const gate = (made.browser.executeGate = deferred<BrowserResult>())
      const running = manager.run(await owner('a'), { op: 'observe' }, signal())
      await tick()
      return { ...made, gate, running }
    }

    it('fails stale when an agent command switched the tab meanwhile, and records nothing', async () => {
      const { browser, gate, running } = await gated()
      const picking = manager.pick('v1', at(browser.generation), false)
      await tick()
      browser.tabs.push({ id: 'tab2', title: '', url: 'https://other.test/' })
      browser.activeTabId = 'tab2'
      gate.resolve({ ok: true, data: null })
      await running
      expect(await picking).toMatchObject({ ok: false, code: 'stale_page' })
      expect(browser.picks).toEqual([])
      expect(recorded).toEqual([])
    })

    it('fails stale when the page was resized meanwhile', async () => {
      const { browser, gate, running } = await gated()
      const picking = manager.pick('v1', { ...at(browser.generation), x: 500 }, false)
      await tick()
      await manager.resize('v1', { width: 390, height: 586, scale: 2 })
      gate.resolve({ ok: true, data: null })
      await running
      expect(await picking).toMatchObject({ ok: false, code: 'stale_page' })
      expect(browser.picks).toEqual([])
      expect(recorded).toEqual([])
    })

    it('leaves the queue, without reading the page, when its viewer disconnects while it waits', async () => {
      const { browser, sub, gate, running } = await gated()
      const picking = manager.pick('v1', at(browser.generation), false)
      await tick()
      await sub.close()
      expect(await picking).toMatchObject({ ok: false, code: 'cancelled' })
      gate.resolve({ ok: true, data: null })
      await running
      expect(browser.picks).toEqual([])
      expect(recorded).toEqual([])
    })
  })

  describe('the instance queue', () => {
    it('keeps its order when a call gives up while it waits', async () => {
      const { browser, sub } = await watching()
      browser.pickResult = { ok: true, data: element() }
      const gate = (browser.executeGate = deferred<BrowserResult>())
      const running = manager.run(await owner('a'), { op: 'observe' }, signal())
      await tick()
      const second = viewer('v2')
      await manager.watch({ agent: 'a', chatId: CHAT }, second)
      const leaving = manager.pick('v1', { ...at(browser.generation), x: 5 }, false)
      const first = manager.pick('v2', { ...at(browser.generation), x: 10 }, false)
      const last = manager.pick('v2', { ...at(browser.generation), x: 20 }, false)
      await tick()
      await sub.close()
      expect(await leaving).toMatchObject({ ok: false, code: 'cancelled' })
      await tick()
      // The one that left freed nothing early: the later calls still wait for the running command.
      expect(browser.picks).toEqual([])
      gate.resolve({ ok: true, data: null })
      await running
      expect(await first).toMatchObject({ ok: true })
      expect(await last).toMatchObject({ ok: true })
      expect(browser.picks.map((p) => p.x)).toEqual([10, 20])
    })

    it('starts the command timer at the call own turn, not when it queued', async () => {
      const { browser } = await watching()
      browser.pickResult = { ok: true, data: element() }
      const slow = (browser.executeGate = deferred<BrowserResult>())
      const running = manager.run(await owner('a'), { op: 'observe' }, signal())
      await tick()
      const own = deferred<BrowserResult>()
      browser.pick = async () => own.promise
      const picking = manager.pick('v1', at(browser.generation), false)
      await tick()
      // Neither call is past its 30 s alone, but together they are.
      await vi.advanceTimersByTimeAsync(20000)
      slow.resolve({ ok: true, data: null })
      await running
      await vi.advanceTimersByTimeAsync(20000)
      own.resolve({ ok: true, data: element() })
      expect(await picking).toMatchObject({ ok: true })
      expect(browser.closed).toBe(false)
    })
  })

  it('a viewer disconnecting mid-pick records nothing and does not retire the browser', async () => {
    const { browser, sub } = await watching()
    const gate = deferred<BrowserResult>()
    browser.pick = async () => gate.promise
    const picking = manager.pick('v1', at(browser.generation), false)
    await tick()
    await sub.close()
    // The pick still runs to its end: the page is not left in an unknown state because a viewer left.
    expect(browser.closed).toBe(false)
    gate.resolve({ ok: true, data: element() })
    expect(await picking).toMatchObject({ ok: false, code: 'cancelled' })
    expect(recorded).toEqual([])
  })
})

describe('after-shot', () => {
  const URL_ = 'https://x.test/page?a=1#h'
  const request = {
    url: URL_,
    selectors: ['#go'],
    box: { x: 1, y: 2, width: 100, height: 20, scrollX: 0, scrollY: 40, viewportWidth: 800, viewportHeight: 600 },
    settleMs: 1000
  }
  const shotOwner = async (id = 'abcdefghij12'): Promise<BrowserOwner> => ({ ...(await owner('a')), turnId: `pick-${id}` })
  /**
   * Starts the agent's browser through one agent command, so an instance exists; the agent's lease stays with its turn. A viewer
   * keeps the instance alive once the lease is let go, as a user watching does.
   */
  const started = async () => {
    await manager.watch({ agent: 'a' }, viewer('keeper'))
    const agentOwner = await owner('a', 'agent-turn')
    await manager.run(agentOwner, { op: 'observe' }, signal())
    return { agentOwner, browser: adapter.instances[0] }
  }

  describe('pickShot', () => {
    it('shoots under a lease of its own and answers the bytes to its caller', async () => {
      const { agentOwner, browser } = await started()
      await manager.run(agentOwner, { op: 'release' }, signal())
      const result = await manager.pickShot(await shotOwner(), request, signal())
      expect(result).toEqual({ ok: true, data: { base64: FAKE_PNG, width: 1, height: 1, matched: 'box', reopened: false } })
      expect(browser.pickShots).toEqual([request])
      // The lease is let go at the end: the agent's next command is not held up.
      expect(await manager.run(agentOwner, { op: 'observe' }, signal())).toMatchObject({ ok: true })
    })

    it('launches a stopped browser for the shot', async () => {
      const result = await manager.pickShot(await shotOwner(), request, signal())
      expect(result).toMatchObject({ ok: true })
      expect(adapter.instances).toHaveLength(1)
    })

    it('holds the pick-time viewport for the lease only', async () => {
      const { agentOwner, browser } = await started()
      await manager.run(agentOwner, { op: 'release' }, signal())
      browser.pickShotGate = deferred<void>()
      const shooting = manager.pickShot(await shotOwner(), request, signal())
      await tick()
      expect(browser.viewports.at(-1)).toEqual({ width: 800, height: 600, scale: 1 })
      browser.pickShotGate.resolve()
      expect(await shooting).toMatchObject({ ok: true })
      await tick()
      expect(browser.viewports.at(-1)).toEqual({ width: 1280, height: 800, scale: 1 })
    })

    it('waits for an agent that holds the browser, and fails with Browser busy after 30 s', async () => {
      const { browser } = await started()
      const shooting = manager.pickShot(await shotOwner(), request, signal())
      await vi.advanceTimersByTimeAsync(29_999)
      expect(browser.pickShots).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(await shooting).toEqual({ ok: false, code: 'busy', message: 'Browser busy' })
      expect(browser.pickShots).toEqual([])
      expect(browser.closed).toBe(false)
    })

    it('goes on once the agent lets go within the 30 s', async () => {
      const { agentOwner, browser } = await started()
      const shooting = manager.pickShot(await shotOwner(), request, signal())
      await vi.advanceTimersByTimeAsync(10_000)
      await manager.run(agentOwner, { op: 'release' }, signal())
      expect(await shooting).toMatchObject({ ok: true })
      expect(browser.pickShots).toHaveLength(1)
    })

    it('queues behind a running agent command and never overlaps it', async () => {
      const { agentOwner, browser } = await started()
      const gate = (browser.executeGate = deferred<BrowserResult>())
      const running = manager.run(agentOwner, { op: 'observe' }, signal())
      await tick()
      const shooting = manager.pickShot(await shotOwner(), request, signal())
      await vi.advanceTimersByTimeAsync(5_000)
      expect(browser.pickShots).toEqual([])
      browser.executeGate = undefined
      gate.resolve({ ok: true, data: null })
      await running
      await manager.run(agentOwner, { op: 'release' }, signal())
      expect(await shooting).toMatchObject({ ok: true })
    })

    it('stops waiting for the lease when its caller gives up', async () => {
      const { browser } = await started()
      const abort = new AbortController()
      const shooting = manager.pickShot(await shotOwner(), request, abort.signal)
      await tick()
      abort.abort()
      expect(await shooting).toMatchObject({ ok: false, code: 'cancelled' })
      expect(browser.pickShots).toEqual([])
    })

    it('refuses a result the worker made up', async () => {
      const { agentOwner, browser } = await started()
      await manager.run(agentOwner, { op: 'release' }, signal())
      for (const data of [
        null,
        { base64: 5, width: 1, height: 1, matched: 'box', reopened: false },
        { base64: FAKE_PNG, width: 0, height: 1, matched: 'box', reopened: false },
        { base64: FAKE_PNG, width: 1, height: 1, matched: 'elsewhere', reopened: false },
        { base64: FAKE_PNG, width: 1, height: 1, matched: 'box' }
      ]) {
        browser.pickShotResult = { ok: true, data }
        expect(await manager.pickShot(await shotOwner(), request, signal())).toEqual({
          ok: false,
          code: 'command_failed',
          message: 'Browser command did not complete'
        })
      }
    })

    it('passes the workers own failures on, and answers a dialog the shot met as a failure', async () => {
      const { agentOwner, browser } = await started()
      await manager.run(agentOwner, { op: 'release' }, signal())
      browser.pickShotResult = { ok: false, code: 'no_element', message: 'Nothing to shoot there' }
      expect(await manager.pickShot(await shotOwner(), request, signal())).toEqual({
        ok: false,
        code: 'no_element',
        message: 'Nothing to shoot there'
      })
      browser.pickShotResult = { ok: true, data: { dialogPending: true } }
      expect(await manager.pickShot(await shotOwner(), request, signal())).toMatchObject({ ok: false, code: 'dialog_pending' })
    })

    it('refuses when the browser waits for the user', async () => {
      const { agentOwner, browser } = await started()
      const waiting = manager.run(agentOwner, { op: 'requestUserAction', reason: 'log in' }, signal())
      await tick()
      expect(await manager.pickShot(await shotOwner(), request, signal())).toMatchObject({ ok: false, code: 'waiting_for_user' })
      expect(browser.pickShots).toEqual([])
      void waiting
    })

    it('refuses an unknown profile and a closed manager', async () => {
      expect(await manager.pickShot({ profileId: 'nope', chatId: 'chat', turnId: 'pick-x' }, request, signal())).toMatchObject({
        ok: false,
        code: 'stale_profile'
      })
      await manager.close()
      expect(await manager.pickShot(await shotOwner(), request, signal())).toMatchObject({ ok: false, code: 'unavailable' })
    })
  })

  describe('waitForLoad', () => {
    const profileId = async () => (await profiles.ensure('a')).id
    const onUrl = (browser: (typeof adapter.instances)[number], url = URL_) => {
      browser.tabs[0].url = url
    }

    it('answers loaded at once when a tab on the url loaded at or after the time', async () => {
      const { browser } = await started()
      onUrl(browser)
      browser.loads = { tab1: { url: URL_, at: 1000 } }
      expect(await manager.waitForLoad(await profileId(), URL_, 1000, 60_000, signal())).toBe('loaded')
      expect(await manager.waitForLoad(await profileId(), URL_, 900, 60_000, signal())).toBe('loaded')
    })

    it('waits for a load after the time, and answers loaded when it comes', async () => {
      const { browser } = await started()
      onUrl(browser)
      browser.loads = { tab1: { url: URL_, at: 1000 } }
      let result: string | undefined
      void manager.waitForLoad(await profileId(), URL_, 2000, 60_000, signal()).then((r) => (result = r))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(result).toBeUndefined()
      browser.loads = { tab1: { url: URL_, at: 2500 } }
      browser.listeners.forEach((fn) => fn())
      await tick()
      expect(result).toBe('loaded')
    })

    it('answers timeout when no load comes in time', async () => {
      const { browser } = await started()
      onUrl(browser)
      let result: string | undefined
      void manager.waitForLoad(await profileId(), URL_, 2000, 60_000, signal()).then((r) => (result = r))
      await vi.advanceTimersByTimeAsync(59_999)
      expect(result).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(result).toBe('timeout')
    })

    it('answers closed when no live tab is on the url, or the browser is not running', async () => {
      expect(await manager.waitForLoad(await profileId(), URL_, 0, 60_000, signal())).toBe('closed')
      const { browser } = await started()
      browser.loads = { tab1: { url: URL_, at: 5000 } }
      expect(await manager.waitForLoad(await profileId(), URL_, 0, 60_000, signal())).toBe('closed')
      expect(await manager.waitForLoad('nope', URL_, 0, 60_000, signal())).toBe('closed')
    })

    it('answers closed when the tab goes away while it waits', async () => {
      const { browser } = await started()
      onUrl(browser)
      let result: string | undefined
      void manager.waitForLoad(await profileId(), URL_, 2000, 60_000, signal()).then((r) => (result = r))
      await tick()
      browser.tabs[0].url = 'https://x.test/elsewhere'
      browser.listeners.forEach((fn) => fn())
      await tick()
      expect(result).toBe('closed')
    })

    it('rejects when its caller gives up, and leaves no timer behind', async () => {
      const { browser } = await started()
      onUrl(browser)
      const abort = new AbortController()
      const waiting = manager.waitForLoad(await profileId(), URL_, 2000, 60_000, abort.signal)
      const caught = waiting.catch((e: Error) => e.message)
      abort.abort()
      expect(await caught).toBe('cancelled')
      expect(browser.listeners.size).toBeLessThanOrEqual(1)
    })
  })

  it('never sends a viewer the loads', async () => {
    const v = viewer('v1')
    await manager.watch({ agent: 'a' }, v)
    const browser = adapter.instances[0]
    browser.loads = { tab1: { url: URL_, at: 1 } }
    browser.listeners.forEach((fn) => fn())
    expect(v.statuses.length).toBeGreaterThan(0)
    expect(JSON.stringify(v.statuses)).not.toMatch(/"loads"/)
  })
})

describe('proof session', () => {
  const hooks = () => ({
    dir: '/unused',
    ffmpeg: null,
    allow: vi.fn(async () => null),
    started: vi.fn(),
    step: vi.fn(),
    finished: vi.fn(async () => {}),
    none: vi.fn()
  })
  it('refuses proof commands outside a proof turn', async () => {
    expect(await manager.run(await owner('a'), { op: 'proofFinish' } as BrowserCommand, signal())).toMatchObject({
      ok: false,
      code: 'proof_off'
    })
    expect(adapter.instances).toHaveLength(0)
  })
  it('checks the allowed address before closing the current browser', async () => {
    const own = await owner('a')
    await manager.run(own, { op: 'observe' }, signal())
    const h = hooks()
    h.allow.mockResolvedValue('Wrong app' as never)
    const dispose = manager.beginProof(own.turnId, h)
    expect(
      await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] } as BrowserCommand, signal())
    ).toMatchObject({ ok: false })
    expect(adapter.instances[0].isClosed()).toBe(false)
    await dispose()
  })
})

it('restarts with film, fixes size, preserves viewers and finishes once on disposal', async () => {
  const own = await owner('a')
  const v = viewer('proof-viewer')
  const subscription = await manager.watch({ agent: 'a' }, v)
  const launch = vi.spyOn(adapter, 'launch')
  const finished = vi.fn(async () => {})
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished,
    none: vi.fn()
  })
  expect(
    await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'], width: 375, height: 667 }, signal())
  ).toMatchObject({ ok: true })
  expect(launch.mock.calls[0][1]).toMatchObject({ film: true })
  expect(adapter.instances.at(-1)!.viewports.at(-1)).toMatchObject({ width: 375, height: 667 })
  expect(await manager.run(own, { op: 'setViewport', width: 500, height: 500 }, signal())).toMatchObject({ code: 'proof_size_fixed' })
  await dispose()
  await dispose()
  expect(finished).toHaveBeenCalledTimes(1)
  expect(adapter.instances.at(-1)!.isClosed()).toBe(true)
  await manager.run(own, { op: 'observe' }, signal())
  expect(launch.mock.calls.at(-1)![1].film).toBeUndefined()
  expect(v.statuses.at(-1)?.state).toBe('ready')
  await subscription.close()
})

it('refuses proof start under viewer control without closing it', async () => {
  const own = await owner('a')
  const subscription = await manager.watch({ agent: 'a' }, viewer('proof-control'))
  await manager.takeControl('proof-control')
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: async () => {},
    none: vi.fn()
  })
  expect(await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] }, signal())).toMatchObject({
    code: 'browser_busy'
  })
  expect(adapter.instances[0].isClosed()).toBe(false)
  await dispose()
  await subscription.close()
})

it('scrubs proof labels and fails closed when Vault reads later fail', async () => {
  let unreadable = false
  await manager.close()
  manager = new BrowserManager({
    profiles,
    adapter,
    config: loadBrowserConfig({}),
    now: Date.now,
    newId: () => 'proof',
    resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
    onHandoff: async () => {},
    vault: {
      item: () => null,
      status: () => 'ready',
      addApproval: async () => {},
      approve: async () => 'deny',
      grantedValues: () => [],
      secrets: () => {
        if (unreadable) throw new Error('vault_unreadable')
        return { values: ['proof-secret'], cards: [] }
      }
    }
  })
  const own = await owner('a')
  const started = vi.fn()
  const step = vi.fn()
  const none = vi.fn()
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started,
    step,
    finished: async () => {},
    none
  })
  const { FakeBrowser } = await import('../support/fakeBrowser')
  let onEvent!: Parameters<typeof FakeBrowser.prototype.startProof>[1]
  vi.spyOn(FakeBrowser.prototype, 'startProof').mockImplementation(async (_options, callback) => {
    onEvent = callback
  })
  const release = vi.spyOn(FakeBrowser.prototype, 'releaseProof')
  try {
    expect(
      await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open proof-secret'] }, signal())
    ).toMatchObject({ ok: true })
    expect(started).toHaveBeenCalledWith(['Open [hidden by vault]'])
    await manager.run(own, { op: 'proofStep', step: 1, state: 'done', note: 'proof-secret' }, signal())
    expect(step).toHaveBeenCalledWith(1, 'done', '[hidden by vault]')
    unreadable = true
    onEvent({ kind: 'check', id: 7, text: ['clean page'] })
    await tick()
    expect(release).toHaveBeenCalledWith(7, false)
    unreadable = false
    await manager.run(own, { op: 'proofNone', reason: 'proof-secret' }, signal())
    expect(none).toHaveBeenCalledWith('[hidden by vault]')
  } finally {
    await dispose()
    vi.restoreAllMocks()
  }
})

it('returns vault_unreadable before restarting when the Vault throws', async () => {
  await manager.close()
  manager = new BrowserManager({
    profiles,
    adapter,
    config: loadBrowserConfig({}),
    now: Date.now,
    newId: () => 'proof',
    resolveTarget: async (target) => ({ agent: target.agent, ...(await profiles.ensure(target.agent)) }),
    onHandoff: async () => {},
    vault: {
      item: () => null,
      status: () => 'ready',
      addApproval: async () => {},
      approve: async () => 'deny',
      grantedValues: () => [],
      secrets: () => {
        throw new Error('vault_unreadable')
      }
    }
  })
  const own = await owner('a')
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: async () => {},
    none: vi.fn()
  })
  expect(await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] }, signal())).toMatchObject({
    code: 'vault_unreadable'
  })
  expect(adapter.instances).toHaveLength(0)
  await dispose()
})

it('holds the proof size across lease expiry and viewer resize', async () => {
  const own = await owner('a')
  const subscription = await manager.watch({ agent: 'a' }, viewer('proof-size'))
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: async () => {},
    none: vi.fn()
  })
  expect(
    await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'], width: 375, height: 667 }, signal())
  ).toMatchObject({ ok: true })
  await vi.advanceTimersByTimeAsync(120000)
  await manager.resize('proof-size', { width: 800, height: 600, scale: 1 })
  await tick()
  expect(adapter.instances.at(-1)!.viewports.at(-1)).toMatchObject({ width: 375, height: 667, scale: 2 })
  await dispose()
  await subscription.close()
})

it('keeps filming paused until both handoff and viewer control end', async () => {
  const own = await owner('a')
  const subscription = await manager.watch({ agent: 'a' }, viewer('proof-overlap'))
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: async () => {},
    none: vi.fn()
  })
  expect(await manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] }, signal())).toMatchObject({ ok: true })
  const pause = vi.spyOn(adapter.instances.at(-1)!, 'pauseProof')
  const waiting = manager.run(own, { op: 'requestUserAction', reason: 'Help' }, signal())
  await tick()
  expect(pause).toHaveBeenLastCalledWith('help')
  await manager.takeControl('proof-overlap')
  await manager.releaseControl('proof-overlap')
  expect(pause.mock.calls.some(([why]) => why === null)).toBe(false)
  await manager.answer('proof-overlap', handoffs[0].id, 'done')
  await waiting
  expect(pause).toHaveBeenLastCalledWith(null)
  await dispose()
  await subscription.close()
})

it('refuses to restart a browser leased by another turn', async () => {
  const previous = await owner('a', 'previous')
  await manager.run(previous, { op: 'observe' }, signal())
  const own = await owner('a', 'proof')
  const dispose = manager.beginProof(own.turnId, {
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: async () => {},
    none: vi.fn()
  })
  let result: BrowserResult | undefined
  const starting = manager.run(own, { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] }, signal()).then((value) => {
    result = value
  })
  await tick()
  try {
    expect(result).toMatchObject({ code: 'browser_busy' })
    expect(adapter.instances[0].isClosed()).toBe(false)
  } finally {
    await manager.endTurn(own.turnId)
    await starting
    await dispose()
  }
})

describe('proof start and end', () => {
  const hooks = () => ({
    dir: root,
    ffmpeg: null,
    allow: async () => null,
    started: vi.fn(),
    step: vi.fn(),
    finished: vi.fn(async () => {}),
    none: vi.fn(),
    refused: vi.fn()
  })
  const start: BrowserCommand = { op: 'proofStart', url: 'http://localhost:3000', steps: ['Open'] }

  it('can start again after the recorder failed to start', async () => {
    const own = await owner('a')
    const h = hooks()
    const dispose = manager.beginProof(own.turnId, h)
    const { FakeBrowser } = await import('../support/fakeBrowser')
    const startProof = vi.spyOn(FakeBrowser.prototype, 'startProof').mockRejectedValueOnce(new Error('proof_unavailable'))
    try {
      expect(await manager.run(own, start, signal())).toMatchObject({ ok: false, code: 'command_failed' })
      expect(adapter.instances.at(-1)!.isClosed()).toBe(true)
      expect(await manager.run(own, start, signal())).toMatchObject({ ok: true })
      expect(h.started).toHaveBeenCalledTimes(1)
    } finally {
      startProof.mockRestore()
      await dispose()
    }
  })

  it('reports only the reason when the agent gives up after filming', async () => {
    const own = await owner('a')
    const h = hooks()
    const dispose = manager.beginProof(own.turnId, h)
    await manager.run(own, start, signal())
    await manager.run(own, { op: 'proofNone', reason: 'No screen' }, signal())
    await dispose()
    expect(h.none).toHaveBeenCalledWith('No screen')
    expect(h.finished).not.toHaveBeenCalled()
  })

  it('names why a start was refused', async () => {
    const own = await owner('a')
    const h = { ...hooks(), allow: async () => 'Wrong app' }
    const dispose = manager.beginProof(own.turnId, h)
    await manager.run(own, start, signal())
    expect(h.refused).toHaveBeenCalledWith('proof_url')
    await dispose()
  })
})
