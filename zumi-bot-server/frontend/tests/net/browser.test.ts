import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBrowserClient } from '../../src/net/browser'
import { encodeBrowserFrame, type BrowserStatus } from '@zumibot/shared/browser'
import { FakeSocket } from './fakeSocket'
const status: BrowserStatus = {
  agent: 'a',
  profileId: 'p',
  generation: 'g',
  state: 'ready',
  tabs: [{ id: 't', url: 'about:blank', title: '' }],
  activeTabId: 't',
  control: 'agent',
  pendingRequestId: null,
  error: null
}
const sent = (s: FakeSocket) => s.sent.map((x) => JSON.parse(x))
function setup() {
  const states: Array<BrowserStatus | null> = [],
    frames: unknown[] = [],
    recordings: unknown[] = []
  const c = createBrowserClient({
    url: 'ws://fixture/ws/browser',
    makeSocket: (u) => new FakeSocket(u) as unknown as WebSocket,
    onStatus: (s) => states.push(s),
    onFrame: (f) => frames.push(f),
    onRecording: (m) => recordings.push(m),
    onSignedOut: vi.fn()
  })
  return { c, states, frames, recordings }
}
beforeEach(() => {
  FakeSocket.reset()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())
describe('on-demand browser client', () => {
  it('does not connect or watch on mount and subscribes only after explicit open', async () => {
    const { c } = setup()
    expect(FakeSocket.instances).toHaveLength(0)
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    expect(sent(s)).toEqual([{ id: 1, op: 'watch', target: { agent: 'a' } }])
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watch
    c.close()
  })
  it('accepts early status and shared binary frames but ignores replaced watches', async () => {
    const { c, states, frames } = setup()
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    expect(states.at(-1)).toEqual(status)
    s.onmessage?.({
      data: encodeBrowserFrame(1, { generation: 'g', tabId: 't', sequence: 1, width: 100, height: 100, jpeg: new Uint8Array([1]) }).buffer
    } as never)
    expect(frames).toHaveLength(1)
    const done = watch.catch(() => {})
    c.unwatch()
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await done
    s.receive({ type: 'status', watchId: 1, status })
    expect(states.at(-1)).toBeNull()
    c.close()
  })
  it('cancels an in-flight takeover on unwatch and refuses stale input', async () => {
    const { c } = setup()
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watch
    const control = c.takeControl(true).catch(() => {})
    c.unwatch()
    s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
    s.receive({ type: 'response', id: 2, ok: true, value: null })
    await control
    await expect(c.input({ type: 'text', text: 'private', generation: 'g', tabId: 't' })).rejects.toThrow()
    expect(sent(s).some((r) => r.op === 'input')).toBe(false)
    c.close()
  })
  it('returns to read-only after disconnect and does not replay input or watch', async () => {
    const { c } = setup()
    const watch = c.watch({ agent: 'a' }).catch(() => {})
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.drop()
    await watch
    await vi.runOnlyPendingTimersAsync()
    FakeSocket.last().open()
    await Promise.resolve()
    expect(FakeSocket.last().sent).toHaveLength(0)
    await expect(c.takeControl(true)).rejects.toThrow()
    c.close()
  })
  it('failed control stays observer and navigation includes the expected page', async () => {
    const { c } = setup()
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watch
    const control = c.takeControl(true)
    s.receive({ type: 'response', id: 2, ok: false, error: 'Controlled elsewhere' })
    await expect(control).rejects.toThrow('Controlled elsewhere')
    await expect(c.navigate({ op: 'reload' })).rejects.toThrow()
    const owned = c.takeControl(true)
    s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
    s.receive({ type: 'response', id: 3, ok: true, value: null })
    await owned
    const nav = c.navigate({ op: 'reload' })
    expect(sent(s).at(-1)).toMatchObject({ op: 'navigate', watchId: 1, generation: 'g', tabId: 't', command: { op: 'reload' } })
    s.receive({ type: 'response', id: 4, ok: true, value: { ok: true, data: null } })
    await nav
    c.close()
  })
  it('pick sends without control and carries the stamp', async () => {
    const { c } = setup()
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watch
    const hit = c.pick({ x: 12, y: 34 }, true)
    expect(sent(s).at(-1)).toEqual({ id: 2, op: 'pick', watchId: 1, generation: 'g', tabId: 't', x: 12, y: 34, hover: true })
    s.receive({ type: 'response', id: 2, ok: true, value: { ok: true, data: { rect: 1 } } })
    await expect(hit).resolves.toEqual({ ok: true, data: { rect: 1 } })
    const none = c.pick({ x: 1, y: 2 }, false)
    s.receive({ type: 'response', id: 3, ok: true, value: null })
    await expect(none).resolves.toBeNull()
    const refused = c.pick({ x: 1, y: 2 }, false)
    s.receive({ type: 'response', id: 4, ok: true, value: { ok: false, code: 'x', message: 'No element there' } })
    await expect(refused).rejects.toThrow('No element there')
    c.close()
  })
  it('pick before ready rejects', async () => {
    const { c } = setup()
    await expect(c.pick({ x: 1, y: 1 }, false)).rejects.toThrow()
    const watch = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watch
    await expect(c.pick({ x: 1, y: 1 }, false)).rejects.toThrow()
    expect(sent(s).some((r) => r.op === 'pick')).toBe(false)
    c.close()
  })
  it('Done without a viewer uses only an answer request', async () => {
    const { c } = setup()
    const answer = c.answer('request', 'done', { agent: 'a', chatId: 'chat', requestId: 'request' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    expect(sent(s)).toEqual([
      { id: 1, op: 'answer', target: { agent: 'a', chatId: 'chat', requestId: 'request' }, requestId: 'request', decision: 'done' }
    ])
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await answer
    c.close()
  })
  it('cancels before socket open and never sends a hidden watch', async () => {
    const { c } = setup()
    const opening = c.watch({ agent: 'a' }).catch(() => {})
    c.unwatch()
    const s = FakeSocket.last()
    s.open()
    await opening
    expect(s.sent).toHaveLength(0)
    c.close()
  })
  it('drops control on generation change and ignores stale control responses', async () => {
    const { c } = setup()
    const watching = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watching
    const control = c.takeControl(true)
    s.receive({ type: 'status', watchId: 1, status: { ...status, generation: 'new', control: 'you' } })
    s.receive({ type: 'response', id: 2, ok: true, value: null })
    await control
    await expect(c.input({ type: 'text', text: 'private', generation: 'new', tabId: 't' })).rejects.toThrow()
    c.close()
  })
  it('signed-out closes once without reconnecting', async () => {
    const signedOut = vi.fn()
    const c = createBrowserClient({
      url: 'ws://fixture',
      makeSocket: (u) => new FakeSocket(u) as unknown as WebSocket,
      onStatus: () => {},
      onFrame: () => {},
      onSignedOut: signedOut
    })
    const watch = c.watch({ agent: 'a' }).catch(() => {})
    FakeSocket.last().open()
    await Promise.resolve()
    FakeSocket.last().drop(4401)
    await watch
    await vi.runOnlyPendingTimersAsync()
    expect(signedOut).toHaveBeenCalledTimes(1)
    expect(FakeSocket.instances).toHaveLength(1)
    c.close()
  })

  it('answering another agent does not drop the unrelated viewer control', async () => {
    const { c } = setup()
    const watching = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watching
    const control = c.takeControl(true)
    s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
    s.receive({ type: 'response', id: 2, ok: true, value: null })
    await control
    const answer = c.answer('r', 'cancel', { agent: 'b', chatId: 'c', requestId: 'r' })
    await Promise.resolve()
    s.receive({ type: 'response', id: 3, ok: true, value: null })
    await answer
    const input = c.input({ type: 'text', text: 'synthetic', generation: 'g', tabId: 't' })
    expect(sent(s).at(-1)).toMatchObject({ op: 'input' })
    s.receive({ type: 'response', id: 4, ok: true, value: null })
    await input
    c.close()
  })

  it('keeps already acknowledged control when a manual tab selection changes the current tab', async () => {
    const { c } = setup()
    const watching = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status })
    s.receive({ type: 'response', id: 1, ok: true, value: null })
    await watching
    const control = c.takeControl(true)
    s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
    s.receive({ type: 'response', id: 2, ok: true, value: null })
    await control
    s.receive({ type: 'status', watchId: 1, status: { ...status, activeTabId: 'new', control: 'you' } })
    const input = c.input({ type: 'text', text: 'synthetic', generation: 'g', tabId: 'new' }).catch((e) => {
      throw e
    })
    input.catch(() => {})
    expect(sent(s).at(-1)).toMatchObject({ op: 'input', input: { tabId: 'new' } })
    s.receive({ type: 'response', id: 3, ok: true, value: null })
    await input
    c.close()
  })

  it('keeps unavailable launch guidance when the failed watch is retired', async () => {
    const { c } = setup()
    const watching = c.watch({ agent: 'a' })
    const s = FakeSocket.last()
    s.open()
    await Promise.resolve()
    s.receive({ type: 'status', watchId: 1, status: { ...status, state: 'unavailable', error: 'Browser could not be started' } })
    s.receive({ type: 'response', id: 1, ok: false, error: 'Browser request failed' })
    await expect(watching).rejects.toThrow(/server.*setup/)
    c.close()
  })

  describe('recording', () => {
    async function watching() {
      const t = setup()
      const watch = t.c.watch({ agent: 'a' })
      const s = FakeSocket.last()
      s.open()
      await Promise.resolve()
      s.receive({ type: 'status', watchId: 1, status })
      s.receive({ type: 'response', id: 1, ok: true, value: null })
      await watch
      return { ...t, s }
    }
    it('sends record and grab for the watch, and refuses with no page', async () => {
      const { c } = setup()
      await expect(c.record(true)).rejects.toThrow('Browser page is unavailable')
      await expect(c.grab(true)).rejects.toThrow('Browser page is unavailable')
      const { c: w, s } = await watching()
      const rec = w.record(true)
      expect(sent(s).at(-1)).toEqual({ id: 2, op: 'record', watchId: 1, on: true })
      s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
      s.receive({ type: 'response', id: 2, ok: true, value: null })
      await rec
      const grab = w.grab(true)
      expect(sent(s).at(-1)).toEqual({ id: 3, op: 'grab', watchId: 1, on: true })
      s.receive({ type: 'response', id: 3, ok: true, value: null })
      await grab
      w.close()
    })
    it('record takes control for input once the server says you hold it', async () => {
      const { c, s } = await watching()
      const rec = c.record(true)
      s.receive({ type: 'status', watchId: 1, status: { ...status, control: 'you' } })
      s.receive({ type: 'response', id: 2, ok: true, value: null })
      await rec
      const input = c.input({ type: 'text', text: 'x', generation: 'g', tabId: 't' })
      s.receive({ type: 'response', id: 3, ok: true, value: null })
      await input
      c.close()
    })
    it('a refused record leaves the viewer an observer', async () => {
      const { c, s } = await watching()
      const rec = c.record(true)
      s.receive({ type: 'response', id: 2, ok: false, error: 'Browser is already recording' })
      await expect(rec).rejects.toThrow('Browser is already recording')
      await expect(c.input({ type: 'text', text: 'x', generation: 'g', tabId: 't' })).rejects.toThrow()
      c.close()
    })
    it('passes recording messages of this watch on, and ignores any other watch', async () => {
      const { c, s, recordings } = await watching()
      s.receive({ type: 'recording', watchId: 1, state: 'on', steps: [], grab: false })
      s.receive({ type: 'recording', watchId: 9, state: 'on', steps: [] })
      s.receive({ type: 'recording', watchId: 1, state: 'saved', steps: [], recordingId: 'r1' })
      expect(recordings).toEqual([
        { type: 'recording', watchId: 1, state: 'on', steps: [], grab: false },
        { type: 'recording', watchId: 1, state: 'saved', steps: [], recordingId: 'r1' }
      ])
      c.close()
    })
    it('a malformed recording message is dropped', async () => {
      const { c, s, recordings } = await watching()
      s.receive({ type: 'recording', watchId: 1, state: 'bogus', steps: [] })
      s.receive({ type: 'recording', watchId: 1, state: 'on', steps: 'nope' })
      expect(recordings).toEqual([])
      c.close()
    })
  })
})
