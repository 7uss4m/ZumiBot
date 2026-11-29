import { describe, expect, it, vi } from 'vitest'
import {
  createDisplayMedia,
  isDisplayCaptureAllowed,
  isWaylandPortal,
  pickerSources,
  PENDING_PICK_MS,
  type DisplayMediaDeps,
  type DisplayRequestLike,
  type PermissionAsk,
  type PickerSource
} from '../src/main/displayMedia'
import { isPermissionAllowed } from '../src/main/navigation'

const o = 'http://127.0.0.1:1234'

describe('isDisplayCaptureAllowed', () => {
  it('allows the connected origin main frame with no audio', () => {
    expect(isDisplayCaptureAllowed(o + '/chat/1', true, o, false)).toBe(true)
    expect(isDisplayCaptureAllowed(o + '/island', true, o, false)).toBe(true)
  })

  it('refuses another origin, a subframe or audio', () => {
    expect(isDisplayCaptureAllowed('https://evil.test/', true, o, false)).toBe(false)
    expect(isDisplayCaptureAllowed('file:///x/picker.html', true, o, false)).toBe(false)
    expect(isDisplayCaptureAllowed(o + '/', false, o, false)).toBe(false)
    expect(isDisplayCaptureAllowed(o + '/', true, o, true)).toBe(false)
  })

  it('refuses when no server is connected', () => {
    expect(isDisplayCaptureAllowed(o + '/', true, '', false)).toBe(false)
  })
})

describe('camera video stays refused in isPermissionAllowed', () => {
  it('refuses video and display-capture whatever the media asks', () => {
    expect(isPermissionAllowed('media', o + '/', o, { mediaTypes: ['video'] })).toBe(false)
    expect(isPermissionAllowed('media', o + '/', o, { mediaTypes: ['audio', 'video'] })).toBe(false)
    expect(isPermissionAllowed('display-capture', o + '/', o, { mediaTypes: ['video'] })).toBe(false)
    expect(isPermissionAllowed('display-capture', o + '/', o, { mediaType: 'video' })).toBe(false)
  })
})

describe('isWaylandPortal', () => {
  it('is true only for a wayland session', () => {
    expect(isWaylandPortal({ XDG_SESSION_TYPE: 'wayland' })).toBe(true)
    expect(isWaylandPortal({ XDG_SESSION_TYPE: 'x11' })).toBe(false)
    expect(isWaylandPortal({})).toBe(false)
  })
})

describe('pickerSources', () => {
  const s = (id: string, name = id) => ({ id, name, thumbnail: 'data:image/png;base64,AA' })

  it('lists screens first, then windows, keeping each group in order', () => {
    const out = pickerSources([
      s('window:1:0', 'Editor'),
      s('screen:1:0', 'Screen 1'),
      s('window:2:0', 'Terminal'),
      s('screen:2:0', 'Screen 2')
    ])
    expect(out.map((x) => [x.id, x.kind])).toEqual([
      ['screen:1:0', 'monitor'],
      ['screen:2:0', 'monitor'],
      ['window:1:0', 'window'],
      ['window:2:0', 'window']
    ])
  })

  it('drops ids that match neither prefix', () => {
    expect(pickerSources([s('foo:1'), s('screen:1:0'), s('')]).map((x) => x.id)).toEqual(['screen:1:0'])
  })

  it('drops ZumiBot own windows by title or by id, but keeps screens', () => {
    const raw = [s('window:1:0', 'ZumiBot'), s('window:2:0', 'Notes'), s('window:3:0', 'Whatever'), s('screen:1:0', 'ZumiBot')]
    const out = pickerSources(raw, { titles: ['ZumiBot', 'Sync ZumiBot'], ids: ['window:3:0'] })
    expect(out.map((x) => x.id)).toEqual(['screen:1:0', 'window:2:0'])
  })

  it('keeps name and thumbnail', () => {
    expect(pickerSources([s('window:2:0', 'Notes')])).toEqual([
      { id: 'window:2:0', name: 'Notes', kind: 'window', thumbnail: 'data:image/png;base64,AA' }
    ])
  })
})

describe('createDisplayMedia', () => {
  type W = { id: number }
  const win: W = { id: 1 }
  const frame = { url: o + '/chat/1', parent: null as unknown }
  const request = (over: Partial<DisplayRequestLike> = {}): DisplayRequestLike => ({
    frame,
    videoRequested: true,
    audioRequested: false,
    ...over
  })
  const raw = [
    { id: 'window:7:0', name: 'Notes', thumbnail: 't' },
    { id: 'screen:0:0', name: 'Entire Screen', thumbnail: 't' }
  ]
  function make(over: Partial<DisplayMediaDeps<W>> = {}) {
    const deps: DisplayMediaDeps<W> = {
      origin: () => o,
      windowOf: () => win,
      getSources: vi.fn(async () => raw),
      own: () => ({ titles: [], ids: [] }),
      wayland: false,
      pick: vi.fn(async (_w: W, _list: PickerSource[]) => 'window:7:0'),
      ...over
    }
    return { deps, dm: createDisplayMedia(deps) }
  }
  const run = (dm: ReturnType<typeof make>['dm'], req = request()) => new Promise<unknown>((resolve) => dm.handle(req, (r) => resolve(r)))

  it('shares the picked source and remembers its kind for that window', async () => {
    const { dm, deps } = make()
    expect(dm.kindFor(win)).toBe('unknown')
    expect(await run(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(dm.kindFor(win)).toBe('window')
    expect(dm.kindFor({ id: 2 })).toBe('unknown')
    expect(vi.mocked(deps.pick).mock.calls[0]![1].map((x) => x.id)).toEqual(['screen:0:0', 'window:7:0'])
  })

  it('answers monitor for a screen', async () => {
    const { dm } = make({ pick: async () => 'screen:0:0' })
    await run(dm)
    expect(dm.kindFor(win)).toBe('monitor')
  })

  it('cancel gives an empty answer and keeps the earlier kind', async () => {
    let answer: string | null = 'window:7:0'
    const { dm } = make({ pick: async () => answer })
    await run(dm)
    answer = null
    expect(await run(dm)).toEqual({})
    expect(dm.kindFor(win)).toBe('window')
  })

  it('refuses an id the picker was never shown', async () => {
    const { dm } = make({ pick: async () => 'window:999:0' })
    expect(await run(dm)).toEqual({})
  })

  it('refuses a foreign origin, a subframe, audio, no video, no frame and no window without opening the picker', async () => {
    const { dm, deps } = make()
    expect(await run(dm, request({ frame: { url: 'https://evil.test/', parent: null } }))).toEqual({})
    expect(await run(dm, request({ frame: { url: o + '/', parent: {} } }))).toEqual({})
    expect(await run(dm, request({ audioRequested: true }))).toEqual({})
    expect(await run(dm, request({ videoRequested: false }))).toEqual({})
    expect(await run(dm, request({ frame: null }))).toEqual({})
    const none = make({ windowOf: () => null })
    expect(await run(none.dm)).toEqual({})
    expect(deps.getSources).not.toHaveBeenCalled()
    expect(deps.pick).not.toHaveBeenCalled()
  })

  it('refuses when there is nothing to show', async () => {
    const { dm, deps } = make({ getSources: async () => [{ id: 'foo:1', name: 'x', thumbnail: 't' }] })
    expect(await run(dm)).toEqual({})
    expect(deps.pick).not.toHaveBeenCalled()
  })

  it('refuses when listing the sources fails', async () => {
    const { dm } = make({
      getSources: async () => {
        throw new Error('no capturer')
      }
    })
    expect(await run(dm)).toEqual({})
  })

  it('opens one picker at a time: a second request is refused while one is open', async () => {
    let finish: (id: string | null) => void = () => {}
    const { dm, deps } = make({ pick: vi.fn(() => new Promise<string | null>((r) => (finish = r))) })
    const first = run(dm)
    await vi.waitFor(() => expect(deps.pick).toHaveBeenCalled())
    expect(await run(dm)).toEqual({})
    finish('window:7:0')
    expect(await first).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    // Free again afterwards.
    const again = run(dm)
    await vi.waitFor(() => expect(deps.pick).toHaveBeenCalledTimes(2))
    finish(null)
    expect(await again).toEqual({})
  })

  it('on a wayland portal takes the single source the portal returns, with no picker', async () => {
    const { dm, deps } = make({ wayland: true, getSources: async () => [{ id: 'screen:0:0', name: 'Portal', thumbnail: 't' }] })
    expect(await run(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Portal' } })
    expect(dm.kindFor(win)).toBe('monitor')
    expect(deps.pick).not.toHaveBeenCalled()
  })

  it('on a wayland portal refuses when it returns nothing', async () => {
    const { dm } = make({ wayland: true, getSources: async () => [] })
    expect(await run(dm)).toEqual({})
  })

  it('calls back exactly once', async () => {
    const { dm } = make()
    const cb = vi.fn()
    dm.handle(request(), cb)
    await vi.waitFor(() => expect(cb).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 5))
    expect(cb).toHaveBeenCalledTimes(1)
  })
})

describe('display-capture permission and the pick it leaves', () => {
  type W = { id: number }
  const a: W = { id: 1 }
  const b: W = { id: 2 }
  const frame = { url: o + '/chat/1', parent: null as unknown }
  const req: DisplayRequestLike = { frame, videoRequested: true, audioRequested: false }
  const ask: PermissionAsk = { requestingUrl: o + '/chat/1', isMainFrame: true, mediaTypes: ['video'] }
  const raw = [
    { id: 'window:7:0', name: 'Notes', thumbnail: 't' },
    { id: 'screen:0:0', name: 'Entire Screen', thumbnail: 't' }
  ]
  let clock = 1_000
  function make(over: Partial<DisplayMediaDeps<W>> = {}) {
    const deps: DisplayMediaDeps<W> = {
      origin: () => o,
      windowOf: () => a,
      getSources: vi.fn(async () => raw),
      own: () => ({}),
      wayland: false,
      pick: vi.fn(async (_w: W, _l: PickerSource[]) => 'window:7:0'),
      now: () => clock,
      ...over
    }
    return { deps, dm: createDisplayMedia<W>(deps) }
  }
  type DM = ReturnType<typeof make>['dm']
  const perm = (dm: DM, w: W | null = a, p: PermissionAsk = ask) => new Promise<boolean>((r) => dm.permission(w, p, r))
  const media = (dm: DM, r: DisplayRequestLike = req) => new Promise<unknown>((resolve) => dm.handle(r, resolve))

  it('opens the picker for the asking window and grants after a pick', async () => {
    const { dm, deps } = make()
    expect(await perm(dm)).toBe(true)
    expect(deps.pick).toHaveBeenCalledTimes(1)
    expect(vi.mocked(deps.pick).mock.calls[0]![0]).toBe(a)
    expect(vi.mocked(deps.pick).mock.calls[0]![1].map((x) => x.id)).toEqual(['screen:0:0', 'window:7:0'])
  })

  it('refuses on cancel, an unoffered id, no sources or a failing listing, storing nothing', async () => {
    for (const over of [
      { pick: async () => null },
      { pick: async () => 'window:999:0' },
      { getSources: async () => [{ id: 'foo:1', name: 'x', thumbnail: 't' }] },
      {
        getSources: async (): Promise<never> => {
          throw new Error('no capturer')
        }
      }
    ] as Partial<DisplayMediaDeps<W>>[]) {
      const { dm } = make(over)
      expect(await perm(dm)).toBe(false)
      // Nothing was stored: the same failing setup gives the display-media request no source either.
      expect(await media(dm)).toEqual({})
    }
  })

  it('refuses another origin, a subframe, audio, no server and no window without opening a picker', async () => {
    const { dm, deps } = make()
    expect(await perm(dm, a, { ...ask, requestingUrl: 'https://evil.test/' })).toBe(false)
    expect(await perm(dm, a, { ...ask, isMainFrame: false })).toBe(false)
    expect(await perm(dm, a, { ...ask, mediaTypes: ['video', 'audio'] })).toBe(false)
    expect(await perm(dm, a, { ...ask, mediaTypes: undefined })).toBe(false)
    expect(await perm(dm, a, { ...ask, mediaTypes: [] })).toBe(false)
    expect(await perm(dm, a, { ...ask, mediaTypes: ['audio'] })).toBe(false)
    expect(await perm(dm, null)).toBe(false)
    const none = make({ origin: () => '' })
    expect(await perm(none.dm)).toBe(false)
    expect(deps.getSources).not.toHaveBeenCalled()
    expect(deps.pick).not.toHaveBeenCalled()
    expect(none.deps.pick).not.toHaveBeenCalled()
  })

  it('refuses while a picker is open, and is free again afterwards', async () => {
    let finish: (id: string | null) => void = () => {}
    const { dm, deps } = make({ pick: vi.fn(() => new Promise<string | null>((r) => (finish = r))) })
    const first = perm(dm)
    await vi.waitFor(() => expect(deps.pick).toHaveBeenCalled())
    expect(await perm(dm, b)).toBe(false)
    expect(await media(dm)).toEqual({})
    expect(deps.pick).toHaveBeenCalledTimes(1)
    finish('window:7:0')
    expect(await first).toBe(true)
    const again = perm(dm)
    await vi.waitFor(() => expect(deps.pick).toHaveBeenCalledTimes(2))
    finish(null)
    expect(await again).toBe(false)
  })

  it('a display-media request after a granted pick uses that source and shows no second picker', async () => {
    const { dm, deps } = make({ pick: vi.fn(async () => 'screen:0:0') })
    expect(await perm(dm)).toBe(true)
    expect(dm.kindFor(a)).toBe('unknown')
    expect(await media(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Entire Screen' } })
    expect(dm.kindFor(a)).toBe('monitor')
    expect(deps.pick).toHaveBeenCalledTimes(1)
    expect(deps.getSources).toHaveBeenCalledTimes(1)
  })

  it('a pick serves one request: the next display-media request picks again', async () => {
    const { dm, deps } = make()
    await perm(dm)
    await media(dm)
    expect(await media(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(deps.pick).toHaveBeenCalledTimes(2)
  })

  it('display-media with no pending pick falls back to the picker', async () => {
    const { dm, deps } = make()
    expect(await media(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(dm.kindFor(a)).toBe('window')
    expect(deps.pick).toHaveBeenCalledTimes(1)
    const cancelled = make({ pick: async () => null })
    expect(await media(cancelled.dm)).toEqual({})
  })

  it('on a wayland portal the permission takes the portal source with no picker', async () => {
    const { dm, deps } = make({ wayland: true, getSources: async () => [{ id: 'screen:0:0', name: 'Portal', thumbnail: 't' }] })
    expect(await perm(dm)).toBe(true)
    expect(await media(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Portal' } })
    expect(deps.pick).not.toHaveBeenCalled()
    const empty = make({ wayland: true, getSources: async () => [] })
    expect(await perm(empty.dm)).toBe(false)
  })

  it('a pending pick expires after 5000 ms and then the picker is shown again', async () => {
    const { dm, deps } = make()
    await perm(dm)
    clock += PENDING_PICK_MS
    expect(await media(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(deps.pick).toHaveBeenCalledTimes(2) // the stale pick was not reused
    // Just inside the window it is still taken.
    await perm(dm)
    clock += PENDING_PICK_MS - 1
    await media(dm)
    expect(deps.pick).toHaveBeenCalledTimes(3)
  })

  it('another webContents cannot consume the pick', async () => {
    let asker: W = a
    const { dm, deps } = make({ windowOf: () => asker, pick: vi.fn(async () => 'screen:0:0') })
    await perm(dm, a)
    asker = b
    expect(await media(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Entire Screen' } })
    expect(deps.pick).toHaveBeenCalledTimes(2) // b picked for itself
    asker = a
    // a's pick is still there for a.
    expect(await media(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Entire Screen' } })
    expect(deps.pick).toHaveBeenCalledTimes(2)
  })

  it('a disallowed display-media request still drops the pending pick and gets nothing', async () => {
    const { dm, deps } = make()
    await perm(dm)
    expect(await media(dm, { ...req, audioRequested: true })).toEqual({})
    expect(await media(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(deps.pick).toHaveBeenCalledTimes(2)
  })

  it('only a video-only ask opens the picker', async () => {
    const { dm, deps } = make()
    expect(await perm(dm, a, { ...ask, mediaTypes: undefined })).toBe(false)
    expect(deps.pick).not.toHaveBeenCalled()
    expect(await perm(dm, a, { ...ask, mediaTypes: ['video'] })).toBe(true)
    expect(deps.pick).toHaveBeenCalledTimes(1)
  })

  it('busy is released after a getSources or pick rejection', async () => {
    for (const over of [
      {
        getSources: vi
          .fn()
          .mockRejectedValueOnce(new Error('x'))
          .mockResolvedValue(raw)
      },
      { pick: vi.fn().mockRejectedValueOnce(new Error('y')).mockResolvedValue('window:7:0') }
    ] as Partial<DisplayMediaDeps<W>>[]) {
      const { dm, deps } = make(over)
      expect(await perm(dm)).toBe(false)
      expect(await perm(dm)).toBe(true)
      expect(deps.pick).toHaveBeenCalled()
    }
  })

  it('a pick that rejects refuses both entry points and stores nothing', async () => {
    const { dm } = make({
      pick: async () => {
        throw new Error('window closed')
      }
    })
    expect(await perm(dm)).toBe(false)
    expect(await media(dm)).toEqual({})
  })

  it('a second permission call overwrites the pending pick', async () => {
    const answers = ['window:7:0', 'screen:0:0']
    const { dm } = make({ pick: async () => answers.shift() ?? null })
    await perm(dm)
    await perm(dm)
    expect(await media(dm)).toEqual({ video: { id: 'screen:0:0', name: 'Entire Screen' } })
    expect(dm.kindFor(a)).toBe('monitor')
  })

  it('a frame that throws on read answers nothing and drops the pending pick', async () => {
    const { dm, deps } = make()
    await perm(dm)
    const bad = {
      get url(): string {
        throw new Error('Render frame was disposed')
      },
      parent: null as unknown
    }
    expect(await media(dm, { ...req, frame: bad })).toEqual({})
    expect(await media(dm)).toEqual({ video: { id: 'window:7:0', name: 'Notes' } })
    expect(deps.pick).toHaveBeenCalledTimes(2) // the pick was dropped, not reused
    const throwing = make({
      windowOf: () => {
        throw new Error('gone')
      }
    })
    expect(await media(throwing.dm)).toEqual({})
  })

  it('calls back exactly once', async () => {
    const { dm } = make()
    const cb = vi.fn()
    dm.permission(a, ask, cb)
    await vi.waitFor(() => expect(cb).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 5))
    expect(cb).toHaveBeenCalledTimes(1)
  })
})
