import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScreenCapture, uploadScreenFrame, type ScreenCaptureDeps } from '../../src/net/screenShare'

class FakeTrack {
  label = ''
  readyState: 'live' | 'ended' = 'live'
  stopped = 0
  private ended: (() => void)[] = []
  constructor(readonly surface: string | undefined) {}
  getSettings = () => ({ displaySurface: this.surface })
  addEventListener = (type: string, fn: () => void) => {
    if (type === 'ended') this.ended.push(fn)
  }
  stop = () => {
    this.stopped++
    this.readyState = 'ended' // a stopped track fires no `ended` event, as in browsers
  }
  end = () => {
    this.readyState = 'ended'
    for (const fn of this.ended) fn()
  }
}
const streamOf = (track: FakeTrack): MediaStream => ({ getVideoTracks: () => [track], getTracks: () => [track] }) as unknown as MediaStream
const blob = new Blob(['x'], { type: 'image/png' })

function setup(surface: string | undefined | null = 'window', over: Partial<ScreenCaptureDeps> = {}) {
  const tracks: FakeTrack[] = []
  const getDisplayMedia = vi.fn(async () => {
    const t = new FakeTrack(surface ?? undefined)
    tracks.push(t)
    return streamOf(t)
  })
  const grab = vi.fn(async () => blob)
  const upload = vi.fn(async () => 'ok' as const)
  const answer = vi.fn(async () => true)
  const capture = new ScreenCapture({
    getDisplayMedia,
    grab,
    upload,
    answer,
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
    ...over
  })
  return { capture, tracks, getDisplayMedia, grab, upload, answer }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('screen share ScreenCapture', () => {
  it('share on a window grabs at once and keeps the stream', async () => {
    const { capture, grab, upload, tracks } = setup('window')
    await capture.share('c', 'r1')
    expect(grab).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith('c', 'r1', blob, expect.objectContaining({ surface: expect.any(String) }))
    expect(capture.held('c')).toBe(true)
    expect(tracks[0]!.stopped).toBe(0)
  })

  it('uploads the held track label and surface with each frame', async () => {
    const { capture, upload, getDisplayMedia } = setup('window')
    getDisplayMedia.mockImplementationOnce(async () => {
      const t = new FakeTrack('window')
      t.label = '  RedApp  '
      return streamOf(t)
    })
    await capture.share('c', 'r1')
    expect(upload).toHaveBeenCalledWith('c', 'r1', blob, { source: 'RedApp', surface: 'window' })
  })

  it('a raw source id label is not sent as a name', async () => {
    const { capture, upload, getDisplayMedia } = setup('window')
    getDisplayMedia.mockImplementationOnce(async () => {
      const t = new FakeTrack('window')
      t.label = 'window:123:0'
      return streamOf(t)
    })
    await capture.share('c', 'r1')
    expect(upload).toHaveBeenCalledWith('c', 'r1', blob, { surface: 'window' })
  })

  it('a browser tab counts as a window', async () => {
    const { capture, grab } = setup('browser')
    await capture.share('c', 'r1')
    expect(grab).toHaveBeenCalledTimes(1)
  })

  it('share on a monitor counts down 3000 ms then grabs', async () => {
    const { capture, grab, upload } = setup('monitor')
    const seen: (number | null)[] = []
    capture.subscribe(() => seen.push(capture.countdown('c')?.secondsLeft ?? null))
    await capture.share('c', 'r1')
    expect(grab).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toEqual({ requestId: 'r1', secondsLeft: 3 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(capture.countdown('c')?.secondsLeft).toBe(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(capture.countdown('c')?.secondsLeft).toBe(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(grab).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(grab).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith('c', 'r1', blob, expect.objectContaining({ surface: expect.any(String) }))
    expect(capture.countdown('c')).toBeNull()
    expect(seen).toContain(3)
  })

  it('an unknown source counts down too', async () => {
    const { capture, grab } = setup(null)
    await capture.share('c', 'r1')
    expect(grab).not.toHaveBeenCalled()
    expect(capture.countdown('c')).not.toBeNull()
  })

  it('the shell reports the source kind ahead of the track settings', async () => {
    const { capture, grab } = setup('monitor', { shellSourceKind: async () => 'window' })
    await capture.share('c', 'r1')
    expect(grab).toHaveBeenCalledTimes(1)
  })

  it('a shell that cannot tell falls back to the track settings', async () => {
    const { capture, grab } = setup('window', { shellSourceKind: async () => 'unknown' })
    await capture.share('c', 'r1')
    expect(grab).toHaveBeenCalledTimes(1)
  })

  it('takeNow skips the rest of the countdown', async () => {
    const { capture, grab, upload } = setup('monitor')
    await capture.share('c', 'r1')
    await capture.takeNow('c')
    expect(grab).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith('c', 'r1', blob, expect.objectContaining({ surface: expect.any(String) }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(grab).toHaveBeenCalledTimes(1)
  })

  it('cancel during the countdown answers deny and uploads nothing', async () => {
    const { capture, grab, upload, answer } = setup('monitor')
    await capture.share('c', 'r1')
    await capture.cancel('c', 'r1')
    await vi.advanceTimersByTimeAsync(5000)
    expect(answer).toHaveBeenCalledWith('c', 'r1', 'deny')
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toBeNull()
    expect(capture.held('c')).toBe(true)
  })

  it('allow reuses the held stream without calling getDisplayMedia', async () => {
    const { capture, getDisplayMedia, upload } = setup('window')
    await capture.share('c', 'r1')
    await capture.allow('c', 'r2')
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenLastCalledWith('c', 'r2', blob, expect.anything())
  })

  it('allow on a held whole screen counts down as well', async () => {
    const { capture, grab } = setup('monitor')
    await capture.share('c', 'r1')
    await capture.takeNow('c')
    await capture.allow('c', 'r2')
    expect(grab).toHaveBeenCalledTimes(1)
    expect(capture.countdown('c')?.requestId).toBe('r2')
  })

  it('allow after the track ended falls back to share', async () => {
    const { capture, getDisplayMedia, tracks } = setup('window')
    await capture.share('c', 'r1')
    tracks[0]!.end()
    expect(capture.held('c')).toBe(false)
    await capture.allow('c', 'r2')
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
    expect(capture.held('c')).toBe(true)
  })

  it('track ended mid-countdown answers stop and uploads nothing', async () => {
    const { capture, grab, upload, answer, tracks } = setup('monitor')
    await capture.share('c', 'r1')
    tracks[0]!.end()
    await vi.advanceTimersByTimeAsync(5000)
    expect(answer).toHaveBeenCalledWith('c', 'r1', 'stop')
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toBeNull()
    expect(capture.held('c')).toBe(false)
  })

  it('track ended with a look pending and no countdown answers it stop, with no upload', async () => {
    const { capture, upload, grab, answer, tracks } = setup('window', { pendingIds: (c) => (c === 'c' ? ['r2', 'r3'] : []) })
    await capture.share('c', 'r1')
    tracks[0]!.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(answer).toHaveBeenCalledTimes(2)
    expect(answer).toHaveBeenCalledWith('c', 'r2', 'stop')
    expect(answer).toHaveBeenCalledWith('c', 'r3', 'stop')
    expect(grab).toHaveBeenCalledTimes(1) // only the first look's own frame
    expect(upload).toHaveBeenCalledTimes(1)
    expect(capture.held('c')).toBe(false)
  })

  it('track ended mid-countdown answers the countdown look once even when it is also listed pending', async () => {
    const { capture, answer, tracks } = setup('monitor', { pendingIds: () => ['r1', 'r2'] })
    await capture.share('c', 'r1')
    tracks[0]!.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(answer.mock.calls.map((c) => c[1]).sort()).toEqual(['r1', 'r2'])
  })

  it('our own stop or a chat stop does not answer through the pending getter', async () => {
    const pendingIds = vi.fn(() => ['r2'])
    const { capture, answer } = setup('window', { pendingIds })
    await capture.share('c', 'r1')
    await capture.stop('c', ['r2'])
    expect(answer).toHaveBeenCalledTimes(1) // only stop()'s own answer
    expect(pendingIds).not.toHaveBeenCalled()
    await capture.share('c', 'r3')
    capture.chatStopped('c')
    expect(answer).toHaveBeenCalledTimes(1)
    expect(pendingIds).not.toHaveBeenCalled()
  })

  it('stop answers each pending id with stop and stops tracks', async () => {
    const { capture, answer, tracks } = setup('window')
    await capture.share('c', 'r1')
    await capture.stop('c', ['r2', 'r3'])
    expect(answer.mock.calls).toEqual([
      ['c', 'r2', 'stop'],
      ['c', 'r3', 'stop']
    ])
    expect(tracks[0]!.stopped).toBe(1)
    expect(capture.held('c')).toBe(false)
  })

  it('stop mid-countdown ends the countdown', async () => {
    const { capture, grab, tracks } = setup('monitor')
    await capture.share('c', 'r1')
    await capture.stop('c', ['r1'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(grab).not.toHaveBeenCalled()
    expect(tracks[0]!.stopped).toBe(1)
    expect(capture.countdown('c')).toBeNull()
  })

  it('chatStopped stops tracks and drops the stream, answering nothing', async () => {
    const { capture, answer, tracks } = setup('window')
    await capture.share('c', 'r1')
    capture.chatStopped('c')
    expect(tracks[0]!.stopped).toBe(1)
    expect(capture.held('c')).toBe(false)
    expect(answer).not.toHaveBeenCalled()
  })

  it('chatStopped on a chat this tab holds nothing for does nothing', () => {
    const { capture, tracks } = setup('window')
    capture.chatStopped('other')
    expect(tracks).toHaveLength(0)
  })

  it('keeps one capture per chat', async () => {
    const { capture, tracks } = setup('window')
    await capture.share('a', 'r1')
    await capture.share('b', 'r2')
    capture.chatStopped('a')
    expect(capture.held('a')).toBe(false)
    expect(capture.held('b')).toBe(true)
    expect(tracks[1]!.stopped).toBe(0)
  })

  it('getDisplayMedia NotAllowedError leaves the card pending and holds nothing', async () => {
    const denied = Object.assign(new Error('x'), { name: 'NotAllowedError' })
    const { capture, grab, upload, answer } = setup('window', { getDisplayMedia: async () => Promise.reject(denied) })
    await capture.share('c', 'r1')
    expect(capture.held('c')).toBe(false)
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
    expect(capture.unsupported()).toBe(false)
  })

  it('getDisplayMedia NotSupportedError marks sharing unsupported', async () => {
    const e = Object.assign(new Error('x'), { name: 'NotSupportedError' })
    const { capture } = setup('window', { getDisplayMedia: async () => Promise.reject(e) })
    await capture.share('c', 'r1')
    expect(capture.unsupported()).toBe(true)
  })

  it('a frame that fails to encode keeps the stream, uploads nothing and says so', async () => {
    const { capture, upload } = setup('window', { grab: async () => Promise.reject(new Error('too big')) })
    await capture.share('c', 'r1')
    expect(upload).not.toHaveBeenCalled()
    expect(capture.held('c')).toBe(true)
    expect(capture.error('c')).toBe('Could not capture the screen. Try again, or Deny.')
  })

  it('a failed upload says so, and the next try clears it', async () => {
    const results: ('error' | 'ok')[] = ['error', 'ok']
    const { capture } = setup('window', { upload: async () => results.shift()! })
    await capture.share('c', 'r1')
    expect(capture.error('c')).toBe('The frame did not upload. Try again, or Deny.')
    await capture.allow('c', 'r1')
    expect(capture.error('c')).toBeNull()
  })

  it('a stale upload (the look was answered elsewhere) shows no error', async () => {
    const { capture } = setup('window', { upload: async () => 'stale' })
    await capture.share('c', 'r1')
    expect(capture.error('c')).toBeNull()
  })

  it('stopAll stops every track without answering (the page is leaving)', async () => {
    const { capture, answer, tracks } = setup('window')
    await capture.share('a', 'r1')
    await capture.share('b', 'r2')
    capture.stopAll()
    expect(tracks.map((t) => t.stopped)).toEqual([1, 1])
    expect(answer).not.toHaveBeenCalled()
  })

  it('a second click during a countdown or grab is ignored', async () => {
    const { capture, getDisplayMedia } = setup('monitor')
    await capture.share('c', 'r1')
    await capture.share('c', 'r1')
    await capture.allow('c', 'r1')
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
  })
})

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

describe('screen share stops and settles that race a picker, a source lookup or a grab', () => {
  // A picker that stays open until the test picks.
  function withPicker(surface: string | undefined | null = 'window', over: Partial<ScreenCaptureDeps> = {}) {
    const picker = deferred<MediaStream>()
    const track = new FakeTrack(surface ?? undefined)
    const getDisplayMedia = vi.fn(() => picker.promise)
    const s = setup(surface, { getDisplayMedia, ...over })
    return { ...s, getDisplayMedia, track, pick: () => picker.resolve(streamOf(track)) }
  }
  const flush = () => vi.advanceTimersByTimeAsync(0)

  it('chatStopped while the picker is open leaves nothing held and stops the late stream', async () => {
    const { capture, track, pick, grab, upload } = withPicker()
    const pending = capture.share('c', 'r1')
    capture.chatStopped('c')
    pick()
    await pending
    expect(capture.held('c')).toBe(false)
    expect(track.stopped).toBe(1)
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
  })

  it('Stop sharing while the picker is open is not lost either', async () => {
    const { capture, track, pick, answer } = withPicker()
    const pending = capture.share('c', 'r1')
    await capture.stop('c', ['r1'])
    pick()
    await pending
    expect(answer).toHaveBeenCalledWith('c', 'r1', 'stop')
    expect(capture.held('c')).toBe(false)
    expect(track.stopped).toBe(1)
  })

  it('a stop while the picker is open does not let a second picker open beside it', async () => {
    const { capture, pick, getDisplayMedia } = withPicker()
    const pending = capture.share('c', 'r1')
    capture.chatStopped('c')
    void capture.share('c', 'r2')
    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    pick()
    await pending
    // The old picker is closed: the chat can share again.
    await capture.share('c', 'r3')
    expect(getDisplayMedia).toHaveBeenCalledTimes(2)
  })

  it('chatStopped during the source lookup leaves nothing held and stops the tracks', async () => {
    const lookup = deferred<'window'>()
    const { capture, tracks, grab, upload } = setup('window', { shellSourceKind: () => lookup.promise })
    const pending = capture.share('c', 'r1')
    await flush()
    expect(capture.held('c')).toBe(true)
    capture.chatStopped('c')
    lookup.resolve('window')
    await pending
    expect(capture.held('c')).toBe(false)
    expect(tracks.every((t) => t.stopped === 1)).toBe(true)
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toBeNull()
  })

  it('a track that ends during the source lookup is not missed', async () => {
    const lookup = deferred<'monitor'>()
    const { capture, tracks, grab } = setup('monitor', { shellSourceKind: () => lookup.promise })
    const pending = capture.share('c', 'r1')
    await flush()
    tracks[0]!.end()
    lookup.resolve('monitor')
    await pending
    expect(capture.held('c')).toBe(false)
    expect(grab).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toBeNull()
  })

  it('a look settled while the picker is open takes no frame, and the capture stays for the next look', async () => {
    const { capture, track, pick, grab, upload } = withPicker()
    const pending = capture.share('c', 'r1')
    capture.settled('c', 'r1') // Deny, or an answer from another tab
    pick()
    await pending
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(capture.held('c')).toBe(true)
    expect(track.stopped).toBe(0)
    await capture.allow('c', 'r2')
    expect(upload).toHaveBeenCalledWith('c', 'r2', blob, expect.objectContaining({ surface: expect.any(String) }))
  })

  it('settling another look does not touch the one under way', async () => {
    const { capture, grab } = setup('monitor')
    await capture.share('c', 'r1')
    capture.settled('c', 'other')
    await capture.takeNow('c')
    expect(grab).toHaveBeenCalledTimes(1)
  })

  it('a look settled mid-countdown takes no frame and frees the chat for the next look', async () => {
    const { capture, grab, upload, answer, tracks } = setup('monitor')
    await capture.share('c', 'r1')
    capture.settled('c', 'r1')
    await vi.advanceTimersByTimeAsync(5000)
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
    expect(capture.countdown('c')).toBeNull()
    expect(capture.held('c')).toBe(true)
    expect(tracks[0]!.stopped).toBe(0)
    await capture.allow('c', 'r2')
    expect(capture.countdown('c')?.requestId).toBe('r2')
  })

  it('chatStopped mid-countdown ends it: no frame, tracks stopped, nothing answered', async () => {
    const { capture, grab, upload, answer, tracks } = setup('monitor')
    await capture.share('c', 'r1')
    capture.chatStopped('c')
    await vi.advanceTimersByTimeAsync(5000)
    expect(grab).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(answer).not.toHaveBeenCalled()
    expect(tracks[0]!.stopped).toBe(1)
    expect(capture.countdown('c')).toBeNull()
    expect(capture.held('c')).toBe(false)
  })

  // A grab that stays in flight until the test finishes it.
  function withSlowGrab(surface = 'window') {
    const frame = deferred<Blob>()
    const s = setup(surface, { grab: vi.fn(() => frame.promise) })
    return { ...s, finish: () => frame.resolve(blob) }
  }

  it('nothing is uploaded when the chat stops while a grab is in flight', async () => {
    const { capture, finish, upload, tracks } = withSlowGrab()
    const pending = capture.share('c', 'r1')
    await flush()
    capture.chatStopped('c')
    finish()
    await pending
    expect(upload).not.toHaveBeenCalled()
    expect(tracks[0]!.stopped).toBe(1)
    expect(capture.held('c')).toBe(false)
  })

  it('nothing is uploaded when Stop sharing comes while a grab is in flight', async () => {
    const { capture, finish, upload } = withSlowGrab()
    const pending = capture.share('c', 'r1')
    await flush()
    await capture.stop('c', [])
    finish()
    await pending
    expect(upload).not.toHaveBeenCalled()
  })

  it('nothing is uploaded when the track ends while a grab is in flight', async () => {
    const { capture, finish, upload, tracks } = withSlowGrab()
    const pending = capture.share('c', 'r1')
    await flush()
    tracks[0]!.end()
    finish()
    await pending
    expect(upload).not.toHaveBeenCalled()
    expect(capture.held('c')).toBe(false)
  })

  it('nothing is uploaded when the look is settled while a grab is in flight', async () => {
    const { capture, finish, upload } = withSlowGrab()
    const pending = capture.share('c', 'r1')
    await flush()
    capture.settled('c', 'r1')
    finish()
    await pending
    expect(upload).not.toHaveBeenCalled()
    expect(capture.held('c')).toBe(true)
  })

  it('a new share after a stop is not blocked by the old grab, and the old frame still goes nowhere', async () => {
    const [f1, f2] = [deferred<Blob>(), deferred<Blob>()]
    const queue = [f1, f2]
    const grab = vi.fn(() => queue.shift()!.promise)
    const { capture, upload } = setup('window', { grab })
    const first = capture.share('c', 'r1')
    await flush()
    capture.chatStopped('c')
    const second = capture.share('c', 'r2')
    await flush()
    f1.resolve(blob)
    await first
    expect(upload).not.toHaveBeenCalled()
    f2.resolve(blob)
    await second
    expect(upload).toHaveBeenCalledTimes(1)
    expect(upload).toHaveBeenCalledWith('c', 'r2', blob, expect.objectContaining({ surface: expect.any(String) }))
  })
})

describe('screen share uploadScreenFrame', () => {
  const f = (status: number) => vi.fn(async () => new Response(null, { status }))
  it('posts the raw image to the chat and request', async () => {
    const fetchImpl = f(204)
    expect(await uploadScreenFrame(fetchImpl as unknown as typeof fetch, 'c 1', 'r/1', blob)).toBe('ok')
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/screen/c%201/r%2F1')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(blob)
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('image/png')
    expect(init.credentials).toBe('same-origin')
  })
  it('sends the source name URI-encoded and the surface as headers', async () => {
    const fetchImpl = f(204)
    await uploadScreenFrame(fetchImpl as unknown as typeof fetch, 'c', 'r', blob, { source: 'Claude Code — "x"', surface: 'window' })
    const headers = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>
    expect(headers['X-Screen-Source']).toBe(encodeURIComponent('Claude Code — "x"'))
    expect(headers['X-Screen-Surface']).toBe('window')
  })
  it('sends no source header when there is no name, and survives a lone surrogate', async () => {
    const fetchImpl = f(204)
    await uploadScreenFrame(fetchImpl as unknown as typeof fetch, 'c', 'r', blob, { surface: 'monitor' })
    await uploadScreenFrame(fetchImpl as unknown as typeof fetch, 'c', 'r', blob, { source: 'bad\ud800', surface: 'unknown' })
    for (const call of fetchImpl.mock.calls) {
      const headers = (call as unknown as [string, RequestInit])[1].headers as Record<string, string>
      expect('X-Screen-Source' in headers).toBe(false)
    }
  })
  it('maps 409 to stale and other failures to error', async () => {
    expect(await uploadScreenFrame(f(409) as unknown as typeof fetch, 'c', 'r', blob)).toBe('stale')
    for (const s of [400, 403, 413, 500]) expect(await uploadScreenFrame(f(s) as unknown as typeof fetch, 'c', 'r', blob)).toBe('error')
  })
  it('401 signs out; a network failure is an error', async () => {
    const out = vi.fn()
    expect(await uploadScreenFrame(f(401) as unknown as typeof fetch, 'c', 'r', blob, undefined, out)).toBe('error')
    expect(out).toHaveBeenCalled()
    const boom = vi.fn(async () => Promise.reject(new Error('net')))
    expect(await uploadScreenFrame(boom as unknown as typeof fetch, 'c', 'r', blob)).toBe('error')
  })
})
