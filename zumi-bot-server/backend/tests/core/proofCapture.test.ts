import { afterEach, expect, it, vi } from 'vitest'
import { ProofBuffer } from '../../src/core/browser/proofCapture'
vi.mock('../../src/core/browser/proofEncoder', () => ({
  ProofEncoder: class {
    write() {
      return 'limit'
    }
    async kill() {}
    async finish() {
      return { ok: false }
    }
  }
}))
afterEach(() => vi.useRealTimers())
it('coalesces uneven frames into ticks and bounds five seconds at 60 fps', () => {
  const b = new ProofBuffer()
  for (let n = 0; n < 300; n++) b.push((n * 1000) / 60, Buffer.from([n % 256]))
  expect(b.size).toBeLessThanOrEqual(60)
})
it('releases only frames stamped before check start and drops dirty intervals', () => {
  const b = new ProofBuffer()
  b.push(40, Buffer.from('a'))
  b.push(80, Buffer.from('b'))
  expect(b.release(60, true).map((f) => f.at)).toEqual([40])
  b.push(120, Buffer.from('c'))
  expect(b.release(100, false)).toEqual([])
  expect(b.size).toBe(0)
})
it('keeps the newest frame per tick', () => {
  const b = new ProofBuffer()
  b.push(41, Buffer.from('old'))
  b.push(59, Buffer.from('new'))
  expect(b.release(80, true).map((f) => f.jpeg.toString())).toEqual(['new'])
})

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import { ProofCapture } from '../../src/core/browser/proofCapture'
import type { ProofEvent } from '../../src/core/browser/types'

async function capture(ffmpeg: string | null = null) {
  vi.useFakeTimers()
  const dir = await mkdtemp(join(tmpdir(), 'proof-capture-'))
  const events: ProofEvent[] = []
  const listeners = new Map<string, (value: any) => void>()
  const session = {
    on: (name: string, cb: (value: any) => void) => listeners.set(name, cb),
    detach: vi.fn(async () => {}),
    send: vi.fn(async (name: string, args?: { awaitPromise?: boolean }) => {
      if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (name === 'Page.createIsolatedWorld') return { executionContextId: 1 }
      // The wait for the next painted picture is the only awaited promise.
      if (args?.awaitPromise) return { result: { value: true } } as never
      return { result: { value: { text: [] as string[], signIn: false } } }
    })
  }
  const page = {
    frames: () => [{}],
    once: vi.fn(),
    url: () => 'http://localhost/',
    context: () => ({ newCDPSession: async () => session })
  } as unknown as Page
  const c = new ProofCapture({ dir, origin: 'http://localhost', ffmpeg }, (e) => events.push(e), 100, 100)
  await c.attach(page)
  return {
    c,
    events,
    session,
    listeners,
    cleanup: async () => {
      await c.kill()
      await rm(dir, { recursive: true, force: true })
    }
  }
}
it('treats an unanswered check as dirty after two seconds', async () => {
  const { c, events, cleanup } = await capture()
  try {
    const check = c.check()
    await vi.advanceTimersByTimeAsync(2001)
    await check
    const finish = c.finish()
    await vi.advanceTimersByTimeAsync(4500)
    const clip = await finish
    expect(events.some((e) => e.kind === 'check')).toBe(true)
    expect(clip.kind).toBeNull()
    expect(clip.manifest.skips).toContainEqual(expect.objectContaining({ why: 'secret' }))
  } finally {
    await cleanup()
  }
})
it('pause and resume produce one sign-in skip and finish without a step', async () => {
  const { c, cleanup } = await capture()
  try {
    await c.pause('signIn')
    await c.pause('signIn')
    await c.pause(null)
    const finish = c.finish()
    await vi.advanceTimersByTimeAsync(4500)
    const clip = await finish
    expect(clip.kind).toBeNull()
    expect(clip.manifest.skips.filter((s) => s.why === 'signIn')).toHaveLength(1)
  } finally {
    await cleanup()
  }
})
it('fills missing 40 ms ticks with the newest preceding frame', () => {
  const b = new ProofBuffer()
  b.push(40, Buffer.from('a'))
  b.push(160, Buffer.from('b'))
  expect(b.release(200, true).map((f) => [f.at, f.jpeg.toString()])).toEqual([
    [40, 'a'],
    [80, 'a'],
    [120, 'a'],
    [160, 'b'],
    [200, 'b']
  ])
})

it('marks steps after the encoder limit as not filmed', async () => {
  const { c, events, listeners, cleanup } = await capture('fake')
  try {
    await c.mark({ step: 1, state: 'start' })
    c.action('click')
    await vi.advanceTimersByTimeAsync(10)
    listeners.get('Page.screencastFrame')!({
      sessionId: 1,
      metadata: { timestamp: Date.now() / 1000 },
      data: Buffer.from('frame').toString('base64')
    })
    await vi.advanceTimersByTimeAsync(250)
    const check = events.find((e) => e.kind === 'check')!
    if (check.kind !== 'check') throw new Error('missing_check')
    await c.release(check.id, true)
    await vi.advanceTimersByTimeAsync(250)
    const next = events.filter((e) => e.kind === 'check').at(-1)!
    if (next.kind !== 'check') throw new Error('missing_check')
    await c.release(next.id, true)
    await c.mark({ step: 2, state: 'start' })
    const finish = c.finish()
    await vi.advanceTimersByTimeAsync(4500)
    expect((await finish).steps[1].skip).toBe('limit')
    expect(events).toContainEqual({ kind: 'limit' })
  } finally {
    await cleanup()
  }
})

it('returns explicit null entries for sparse marks', async () => {
  const { c, cleanup } = await capture()
  try {
    await c.mark({ step: 2, state: 'start' })
    const finish = c.finish()
    await vi.advanceTimersByTimeAsync(4500)
    expect((await finish).steps[0]).toEqual({ atMs: null })
  } finally {
    await cleanup()
  }
})

it('requests a fresh still frame after resuming', async () => {
  const { c, session, cleanup } = await capture()
  try {
    await vi.advanceTimersByTimeAsync(0)
    await c.pause('signIn')
    await c.pause(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(session.send.mock.calls.filter(([name]) => name === 'Page.startScreencast')).toHaveLength(2)
  } finally {
    await cleanup()
  }
})

it('ends a step at done so later actions do not record pointers', async () => {
  const { c, cleanup } = await capture()
  try {
    await c.mark({ step: 1, state: 'start' })
    await c.mark({ step: 1, state: 'done' })
    c.pointer(0.5, 0.5, 'click')
    expect((c as any).manifest.pointer).toEqual([])
  } finally {
    await cleanup()
  }
})

it('starts certification when an action begins', async () => {
  const { c, events, cleanup } = await capture()
  try {
    await c.mark({ step: 1, state: 'start' })
    await vi.advanceTimersByTimeAsync(0)
    const first = events.find((e) => e.kind === 'check')!
    if (first.kind !== 'check') throw new Error('missing_check')
    await c.release(first.id, true)
    await vi.advanceTimersByTimeAsync(0)
    const before = events.length
    c.action('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(events.length).toBeGreaterThan(before)
  } finally {
    await cleanup()
  }
})

import { ProofWatch } from '../../src/core/browser/proofWatch'
it('fails closed when the CDP tree omits a Playwright child frame', async () => {
  const { session, cleanup } = await capture()
  try {
    const watch = new ProofWatch(session as never, { frames: () => [{}, {}] } as Page)
    await expect(watch.read()).rejects.toThrow('proof_unreadable')
  } finally {
    await cleanup()
  }
})

it('only deduplicates text certified by a clean answer', async () => {
  const { session, cleanup } = await capture()
  try {
    session.send.mockImplementation(async (name: string) => {
      if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } } as never
      if (name === 'Page.createIsolatedWorld') return { executionContextId: 1 } as never
      return { result: { value: { text: ['repeated text'], signIn: false } } }
    })
    const watch = new ProofWatch(session as never, { frames: () => [{}] } as Page)
    expect((await watch.read()).text).toEqual(['repeated text'])
    watch.release(false)
    expect((await watch.read()).text).toEqual(['repeated text'])
    watch.release(true)
    expect((await watch.read()).text).toEqual([])
  } finally {
    await cleanup()
  }
})

it('does not label a changed navigation epoch as a secret', async () => {
  const { c, events, listeners, cleanup } = await capture()
  try {
    const checking = c.check()
    await vi.advanceTimersByTimeAsync(0)
    const event = events.find((e) => e.kind === 'check')!
    listeners.get('Page.frameNavigated')!({ frame: { id: 'main' } })
    if (event.kind !== 'check') throw new Error('missing_check')
    await c.release(event.id, true)
    await checking
    expect((c as any).manifest.skips).toEqual([])
  } finally {
    await cleanup()
  }
})

it('maps skips to clip time, preserves separate sign-ins and clamps a trailing skip', async () => {
  const { c, cleanup } = await capture()
  try {
    const clock = (c as unknown as { clock: { wrote(at: number): void } }).clock
    for (const at of [40, 300, 600]) clock.wrote(at)
    await vi.advanceTimersByTimeAsync(100)
    await c.pause('signIn')
    await c.pause('signIn')
    await c.pause(null)
    await vi.advanceTimersByTimeAsync(400)
    await c.pause('signIn')
    await c.pause(null)
    await vi.advanceTimersByTimeAsync(200)
    await c.pause('signIn')
    const finish = c.finish()
    await vi.advanceTimersByTimeAsync(4500)
    expect((await finish).manifest.skips.filter((skip) => skip.why === 'signIn').map((skip) => skip.atMs)).toEqual([40, 80, 120])
  } finally {
    await cleanup()
  }
})

it('carries only newly read dirty text for exactly one following check', async () => {
  const { session, cleanup } = await capture()
  let text = ['planted-proof-secret']
  session.send.mockImplementation(async (name: string) => {
    if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } } as never
    if (name === 'Page.createIsolatedWorld') return { executionContextId: 1 } as never
    return { result: { value: { text, signIn: false } } }
  })
  try {
    const watch = new ProofWatch(session as never, { frames: () => [{}] } as Page)
    await watch.read()
    watch.release(false)
    text = []
    expect((await watch.read()).text).toContain('planted-proof-secret')
    watch.release(false)
    expect((await watch.read()).text).toEqual([])
  } finally {
    await cleanup()
  }
})

it.each(['Page.frameDetached', 'Page.frameNavigated'])('fails once after %s', async (event) => {
  const { session, listeners, cleanup } = await capture()
  try {
    const watch = new ProofWatch(session as never, { frames: () => [{}] } as Page)
    await watch.start()
    listeners.get(event)!({ frameId: 'child', frame: { id: 'child', parentId: 'main' } })
    await expect(watch.read()).rejects.toThrow('proof_unreadable')
    await expect(watch.read()).resolves.toBeDefined()
  } finally {
    await cleanup()
  }
})

it('fails once more after unreadable history, then recovers', async () => {
  const { session, cleanup } = await capture()
  let count = 2
  try {
    const watch = new ProofWatch(session as never, { frames: () => Array(count).fill({}) } as Page)
    await expect(watch.read()).rejects.toThrow('proof_unreadable')
    count = 1
    await expect(watch.read()).rejects.toThrow('proof_unreadable')
    await expect(watch.read()).resolves.toBeDefined()
  } finally {
    await cleanup()
  }
})

it('refuses late and stale frames after a drop until the page has presented', async () => {
  const { c, session, listeners, cleanup } = await capture()
  try {
    let show!: () => void
    session.send.mockImplementation(async (name: string, args?: { awaitPromise?: boolean }) => {
      if (name === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } } as never
      if (name === 'Page.createIsolatedWorld') return { executionContextId: 1 } as never
      if (args?.awaitPromise) await new Promise<void>((resolve) => (show = resolve))
      return { result: { value: args?.awaitPromise ? true : { text: [], signIn: false } } } as never
    })
    const inner = c as unknown as { buffer: ProofBuffer; start: number }
    const frame = (stamp: number) =>
      listeners.get('Page.screencastFrame')!({ sessionId: 1, data: 'AA==', metadata: { timestamp: stamp / 1000 } })
    await vi.advanceTimersByTimeAsync(100)
    const before = Date.now()
    listeners.get('Page.frameNavigated')!({ frame: { id: 'main' } })
    await vi.advanceTimersByTimeAsync(40)
    frame(before - 20)
    frame(Date.now())
    expect(inner.buffer.size).toBe(0)
    show()
    await vi.advanceTimersByTimeAsync(1)
    frame(before + 10)
    expect(inner.buffer.size).toBe(0)
    await vi.advanceTimersByTimeAsync(40)
    frame(Date.now())
    expect(inner.buffer.size).toBe(1)
  } finally {
    await cleanup()
  }
})

it('puts frames that Chrome delivered late back in time order', () => {
  const b = new ProofBuffer()
  b.push(10, Buffer.from('a'))
  b.push(90, Buffer.from('c'))
  b.push(50, Buffer.from('b'))
  expect(b.release(130, true).map((f) => [f.at, f.jpeg.toString()])).toEqual([
    [40, 'a'],
    [80, 'b'],
    [120, 'c']
  ])
})

it('keeps the newest frame of a tick, whichever arrives last', () => {
  const b = new ProofBuffer()
  b.push(30, Buffer.from('new'))
  b.push(10, Buffer.from('old'))
  expect(b.release(50, true).map((f) => f.jpeg.toString())).toEqual(['new'])
})

it('shows a frame that arrived after its own tick was released in the next one', () => {
  const b = new ProofBuffer()
  b.push(10, Buffer.from('a'))
  b.release(130, true)
  b.push(110, Buffer.from('late'))
  expect(b.release(170, true).map((f) => [f.at, f.jpeg.toString()])).toEqual([[160, 'late']])
})

it('drops a late frame older than the one already shown', () => {
  const b = new ProofBuffer()
  b.push(90, Buffer.from('new'))
  b.release(130, true)
  b.push(50, Buffer.from('old'))
  expect(b.release(170, true).map((f) => f.jpeg.toString())).toEqual(['new'])
})
