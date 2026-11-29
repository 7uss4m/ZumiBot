import { SCREEN_COUNTDOWN_MS } from '@zumibot/shared/screen'
import { frameMeta, metaHeaders, needsCountdown, type ScreenFrameMeta, type ScreenSurface } from '../state/screenShare'
import { redirectToLogin } from './signedOut'

export type UploadResult = 'ok' | 'stale' | 'error'

/** POSTs one frame, raw, to the look it answers. 409 means the look is already settled (answered elsewhere, expired). */
export async function uploadScreenFrame(
  fetchImpl: typeof fetch,
  chatId: string,
  requestId: string,
  frame: Blob,
  meta?: ScreenFrameMeta,
  onSignedOut: () => void = redirectToLogin
): Promise<UploadResult> {
  let res: Response
  try {
    res = await fetchImpl(`/api/screen/${encodeURIComponent(chatId)}/${encodeURIComponent(requestId)}`, {
      method: 'POST',
      headers: { 'Content-Type': frame.type, ...(meta ? metaHeaders(meta) : {}) },
      credentials: 'same-origin',
      body: frame
    })
  } catch {
    return 'error'
  }
  if (res.status === 401) {
    onSignedOut()
    return 'error'
  }
  if (res.status === 409) return 'stale'
  return res.ok ? 'ok' : 'error'
}

export interface ScreenCaptureDeps {
  getDisplayMedia: () => Promise<MediaStream>
  /** One frame of the stream, scaled and encoded; rejects when it cannot be encoded small enough. */
  grab: (s: MediaStream) => Promise<Blob>
  upload: (chatId: string, requestId: string, frame: Blob, meta?: ScreenFrameMeta) => Promise<UploadResult>
  answer: (chatId: string, requestId: string, kind: 'deny' | 'stop') => Promise<boolean>
  now: () => number
  setTimeout: (fn: () => void, ms: number) => unknown
  clearTimeout: (id: unknown) => void
  /** The desktop shell's word on what the picked source is; it wins over the track's own settings. */
  shellSourceKind?: () => Promise<'window' | 'monitor' | 'unknown'> | undefined
  /** The looks of a chat still waiting for an answer; the browser's own Stop sharing answers them stop. */
  pendingIds?: (chatId: string) => readonly string[]
}

interface Held {
  stream: MediaStream
  track: MediaStreamTrack
  surface: ScreenSurface
}

// The look a chat is working on: from the click until its frame is uploaded or it ends.
interface Look {
  requestId: string
  // The picker is open or the source is being read: the chat's slot stays taken even if the capture is dropped meanwhile.
  picking: boolean
  // The capture was dropped (chat stopped, Stop sharing, browser's own stop): nothing more may be taken.
  stopped: boolean
  // The look was answered elsewhere (Deny, another tab, timeout): no frame may be taken for it.
  settled: boolean
}

interface Countdown {
  look: Look
  requestId: string
  secondsLeft: number
  endAt: number
  timer: unknown
}

const CAPTURE_FAILED = 'Could not capture the screen. Try again, or Deny.'
const UPLOAD_FAILED = 'The frame did not upload. Try again, or Deny.'

/**
 * Holds at most one display capture per chat, in memory only, for as long as the chat runs. It sits outside React so a card
 * scrolled away does not stop the capture. Every frame it takes belongs to one click: Share screen, Allow or Take now.
 */
export class ScreenCapture {
  private held_ = new Map<string, Held>()
  private counting = new Map<string, Countdown>()
  private errors = new Map<string, string>()
  // A chat with a pick, a countdown or a grab under way: further clicks are ignored.
  private looks = new Map<string, Look>()
  private listeners = new Set<() => void>()
  private unsupported_ = false
  private version_ = 0

  constructor(private readonly deps: ScreenCaptureDeps) {}

  held = (chatId: string): boolean => this.held_.has(chatId)
  heldChats = (): string[] => [...this.held_.keys()]
  countdown = (chatId: string): { requestId: string; secondsLeft: number } | null => {
    const c = this.counting.get(chatId)
    return c ? { requestId: c.requestId, secondsLeft: c.secondsLeft } : null
  }
  error = (chatId: string): string | null => this.errors.get(chatId) ?? null
  /** The shell or browser refused display capture outright (an older shell): the card then shows its update note. */
  unsupported = (): boolean => this.unsupported_
  /** Changes on every state change, for useSyncExternalStore. */
  version = (): number => this.version_

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private notify(): void {
    this.version_++
    for (const fn of [...this.listeners]) fn()
  }

  /** Must be called straight from the click: getDisplayMedia needs the user's activation, so nothing is awaited before it. */
  async share(chatId: string, requestId: string): Promise<void> {
    if (this.looks.has(chatId)) return
    const held = this.held_.get(chatId)
    if (held && held.track.readyState === 'live') return this.begin(chatId, this.start(chatId, requestId, false), held)
    const look = this.start(chatId, requestId, true)
    let stream: MediaStream
    try {
      stream = await this.deps.getDisplayMedia()
    } catch (e) {
      // NotAllowedError (picker cancelled) and the like: the card stays pending, nothing is held.
      if ((e as { name?: string } | null)?.name === 'NotSupportedError') this.unsupported_ = true
      this.release(chatId, look)
      return
    }
    // Stopped while the picker was open: the stream arrives on a chat that no longer shares.
    if (look.stopped) {
      for (const t of stream.getTracks()) t.stop()
      this.release(chatId, look)
      return
    }
    const track = stream.getVideoTracks()[0]
    if (!track) {
      for (const t of stream.getTracks()) t.stop()
      this.errors.set(chatId, CAPTURE_FAILED)
      this.release(chatId, look)
      return
    }
    const entry: Held = { stream, track, surface: 'unknown' }
    this.held_.set(chatId, entry)
    // Before the source lookup, so a track that ends during it is not missed.
    track.addEventListener('ended', () => this.ended(chatId, entry))
    entry.surface = await this.surfaceOf(track)
    look.picking = false
    await this.begin(chatId, look, entry)
  }

  /** The next look in a chat this tab already holds a capture for; a capture that ended meanwhile falls back to Share screen. */
  async allow(chatId: string, requestId: string): Promise<void> {
    if (this.looks.has(chatId)) return
    const held = this.held_.get(chatId)
    if (!held || held.track.readyState !== 'live') {
      this.drop(chatId)
      return this.share(chatId, requestId)
    }
    this.errors.delete(chatId)
    return this.begin(chatId, this.start(chatId, requestId, false), held)
  }

  /** Skips the rest of the countdown. */
  async takeNow(chatId: string): Promise<void> {
    const c = this.counting.get(chatId)
    if (!c) return
    this.deps.clearTimeout(c.timer)
    this.counting.delete(chatId)
    this.notify()
    await this.take(chatId, c.look)
  }

  /** Cancels the countdown: the look is denied and no frame is taken. The capture itself stays open. */
  async cancel(chatId: string, requestId: string): Promise<void> {
    const c = this.counting.get(chatId)
    if (!c || c.requestId !== requestId) return
    this.deps.clearTimeout(c.timer)
    this.counting.delete(chatId)
    c.look.settled = true
    this.release(chatId, c.look)
    await this.reply(chatId, requestId, 'deny')
  }

  /**
   * The look was answered without this click (Deny, another tab, timeout): no frame may be taken for it. The capture stays,
   * since the chat still runs and a later look can use it.
   */
  settled(chatId: string, requestId: string): void {
    const look = this.looks.get(chatId)
    if (!look || look.requestId !== requestId) return
    look.settled = true
    const c = this.counting.get(chatId)
    if (c?.look === look) {
      this.deps.clearTimeout(c.timer)
      this.counting.delete(chatId)
      this.release(chatId, look)
    }
  }

  /** Stop sharing: the looks still waiting are answered stopped, the tracks end. */
  async stop(chatId: string, pendingIds: readonly string[]): Promise<void> {
    this.drop(chatId)
    await Promise.all(pendingIds.map((id) => this.reply(chatId, id, 'stop')))
  }

  /** The chat stopped running: the server has closed its looks already, so only the capture goes. */
  chatStopped(chatId: string): void {
    this.drop(chatId)
  }

  /** The page is leaving; nothing can be answered from here. */
  stopAll(): void {
    for (const chatId of this.heldChats()) this.drop(chatId)
  }

  private start(chatId: string, requestId: string, picking: boolean): Look {
    const look: Look = { requestId, picking, stopped: false, settled: false }
    this.looks.set(chatId, look)
    this.errors.delete(chatId)
    this.notify()
    return look
  }

  // Frees the chat's slot, unless a newer look has taken it.
  private release(chatId: string, look: Look): void {
    look.picking = false
    if (this.looks.get(chatId) === look) this.looks.delete(chatId)
    this.notify()
  }

  private async surfaceOf(track: MediaStreamTrack): Promise<ScreenSurface> {
    let shell: 'window' | 'monitor' | 'unknown' | undefined
    try {
      shell = await this.deps.shellSourceKind?.()
    } catch {
      shell = undefined
    }
    if (shell === 'window' || shell === 'monitor') return shell
    const surface = track.getSettings().displaySurface
    return surface === 'window' || surface === 'monitor' || surface === 'browser' ? surface : 'unknown'
  }

  private async begin(chatId: string, look: Look, held: Held): Promise<void> {
    // Stopped or settled while the picker or the source lookup ran. A settled look leaves the capture for the next one.
    if (look.settled || look.stopped) return this.release(chatId, look)
    if (!needsCountdown(held.surface)) return this.take(chatId, look)
    const c: Countdown = { look, requestId: look.requestId, secondsLeft: 0, endAt: this.deps.now() + SCREEN_COUNTDOWN_MS, timer: null }
    this.counting.set(chatId, c)
    this.tick(chatId, c)
  }

  private tick(chatId: string, c: Countdown): void {
    const left = c.endAt - this.deps.now()
    if (left <= 0) {
      this.counting.delete(chatId)
      this.notify()
      void this.take(chatId, c.look)
      return
    }
    c.secondsLeft = Math.ceil(left / 1000)
    this.notify()
    // Lands exactly when the shown second drops.
    c.timer = this.deps.setTimeout(() => this.tick(chatId, c), left - (c.secondsLeft - 1) * 1000)
  }

  private async take(chatId: string, look: Look): Promise<void> {
    const held = this.held_.get(chatId)
    if (!held || look.stopped || look.settled) return this.release(chatId, look)
    this.notify()
    try {
      let frame: Blob
      try {
        frame = await this.deps.grab(held.stream)
      } catch {
        if (!look.stopped && !look.settled) this.errors.set(chatId, CAPTURE_FAILED)
        return
      }
      // Stopped or answered while the frame was drawn: nothing leaves the browser.
      if (look.stopped || look.settled || this.held_.get(chatId) !== held) return
      const result = await this.deps.upload(chatId, look.requestId, frame, frameMeta(held.track.label, held.surface))
      if (result === 'error') this.errors.set(chatId, UPLOAD_FAILED)
    } finally {
      this.release(chatId, look)
    }
  }

  // The browser's own Stop sharing answers every look still waiting stop, like our button (the countdown's look may not be listed yet).
  private ended(chatId: string, entry: Held): void {
    if (this.held_.get(chatId) !== entry) return
    const ids = new Set(this.deps.pendingIds?.(chatId) ?? [])
    const c = this.counting.get(chatId)
    if (c) ids.add(c.requestId)
    this.drop(chatId)
    for (const id of ids) void this.reply(chatId, id, 'stop')
  }

  private drop(chatId: string): void {
    const held = this.held_.get(chatId)
    const c = this.counting.get(chatId)
    const look = this.looks.get(chatId)
    if (c) this.deps.clearTimeout(c.timer)
    this.counting.delete(chatId)
    this.errors.delete(chatId)
    this.held_.delete(chatId)
    if (look) {
      look.stopped = true
      // An open picker keeps its slot until it answers, so a second one cannot open beside it.
      if (!look.picking) this.looks.delete(chatId)
    }
    // Removed first: stopping a track must not look like the browser's own stop.
    if (held) for (const t of held.stream.getTracks()) t.stop()
    if (held || c || look) this.notify()
  }

  private async reply(chatId: string, requestId: string, kind: 'deny' | 'stop'): Promise<void> {
    try {
      await this.deps.answer(chatId, requestId, kind)
    } catch {
      // The card stays pending, so the user can answer it again.
    }
  }
}
