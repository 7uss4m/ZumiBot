import type { CDPSession, Page } from 'playwright-core'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PROOF, ProofClock, ProofTimeline, type ProofManifest, type ProofSkip, type PointerKind } from '@zumibot/shared/proof'
import type { ProofClip, ProofEvent } from './types'
import { ProofEncoder } from './proofEncoder'
import { ProofWatch } from './proofWatch'

type Frame = { at: number; jpeg: Buffer }
/** A bounded hold queue, coalesced before any expensive processing. */
export class ProofBuffer {
  private frames = new Map<number, Frame>()
  private last?: Frame
  private shown = -Infinity // when the last released frame was really painted
  get size() {
    return this.frames.size
  }
  push(at: number, jpeg: Buffer) {
    if (at <= this.shown) return
    // Its tick may be released already. A still page sends no other frame, so it takes the next tick (and the next check).
    const tick = Math.max(Math.ceil(at / 40) * 40, this.last ? this.last.at + 40 : -Infinity)
    // Under load Chrome may deliver a frame after a newer one.
    if (this.frames.has(tick) && this.frames.get(tick)!.at > at) return
    this.frames.set(tick, { at, jpeg })
    while (this.frames.size > 50) this.frames.delete(Math.min(...this.frames.keys()))
  }
  release(before: number, clean: boolean): Frame[] {
    if (!clean) {
      this.frames.clear()
      this.last = undefined
      this.shown = -Infinity
      return []
    }
    const frames: Frame[] = []
    // By time, not arrival: the clip must never step back.
    for (const [tick, frame] of [...this.frames].sort(([a], [b]) => a - b)) {
      // A future tick can still receive a newer frame before the next check.
      if (frame.at >= before || tick > before) continue
      if (this.last) for (let at = this.last.at + 40; at < tick; at += 40) frames.push({ at, jpeg: this.last.jpeg })
      frames.push({ ...frame, at: tick })
      this.last = { ...frame, at: tick }
      this.shown = frame.at
      this.frames.delete(tick)
    }
    if (this.last && Number.isFinite(before)) {
      for (let at = this.last.at + 40; at <= Math.floor(before / 40) * 40; at += 40) frames.push({ at, jpeg: this.last.jpeg })
      if (frames.length) this.last = frames.at(-1)
    }
    return frames
  }
}

/** Holds all frames until a later server decision certifies their text history. */
export class ProofCapture {
  private buffer = new ProofBuffer()
  private timeline = new ProofTimeline()
  private clock = new ProofClock()
  private start = Date.now()
  private session?: CDPSession
  private watch?: ProofWatch
  private page?: Page
  private epoch = 0
  private nextId = 0
  private pending?: { id: number; at: number; epoch: number; timer: ReturnType<typeof setTimeout>; done: () => void }
  private checking?: Promise<void>
  private interval: ReturnType<typeof setInterval>
  private paused: string | null = null
  private automaticPaused = false
  private vaultPaused = false
  private limited = false
  private stopped = false
  private tailUntil = 0
  private step: number | null = null
  private marks: { at: number; pictureAt?: number; picture?: Buffer; skip?: ProofSkip }[] = []
  private approved: Frame[] = []
  private encoder?: ProofEncoder
  private wrote = false
  private poster = false
  private lastClean?: Frame
  // Frames count only when stamped after this; Infinity while the screen may still show what was dropped.
  private openAt = Infinity
  private wanted = 0
  private reopening?: Promise<void>
  private attachment = Promise.resolve()
  private manifest: ProofManifest
  constructor(
    private o: { dir: string; origin: string; ffmpeg: string | null },
    private on: (e: ProofEvent) => void,
    width: number,
    height: number
  ) {
    this.manifest = { v: 1, width, height, durationMs: 0, pointer: [], skips: [] }
    if (o.ffmpeg) this.encoder = new ProofEncoder({ ffmpeg: o.ffmpeg, out: join(o.dir, 'clip.mp4') })
    this.interval = setInterval(() => {
      void this.check()
    }, 250)
  }
  private now() {
    return Date.now() - this.start
  }
  private skip(why: ProofSkip) {
    this.manifest.skips.push({ atMs: this.now(), why })
  }
  attach(page: Page): Promise<void> {
    const work = this.attachment
      .then(() => this.attachPage(page))
      .catch(async (error: unknown) => {
        await this.detach()
        throw error
      })
    this.attachment = work.catch(() => {})
    return work
  }
  private async attachPage(page: Page) {
    if (this.page === page && this.session) return
    this.epoch++
    this.lastClean = undefined
    this.buffer.release(Infinity, false)
    await this.detach()
    this.page = page
    const session = await page.context().newCDPSession(page)
    if (this.stopped) {
      await session.detach()
      return
    }
    this.session = session
    this.watch = new ProofWatch(session, page)
    await session.send('Page.enable')
    await this.watch.start()
    page.once('close', () => {
      this.epoch++
      this.buffer.release(Infinity, false)
    })
    session.on('Page.frameNavigated', (event) => {
      // A child frame leaves the page's own picture and Vault fill in place; the watch fails its next check.
      if (event.frame.parentId) return
      this.vaultPaused = false
      this.epoch++
      this.buffer.release(Infinity, false)
      void this.reopen()
    })
    session.on('Page.screencastFrame', (frame) => {
      void session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {})
      if (this.stopped || this.session !== session || this.paused || this.automaticPaused || this.vaultPaused || this.limited) return
      try {
        if (new URL(page.url()).origin !== this.o.origin) return
      } catch {
        return
      }
      const at = frame.metadata.timestamp! * 1000 - this.start
      if (!Number.isFinite(at) || Math.abs(at - this.now()) > 2000 || at <= this.openAt) return
      this.buffer.push(at, Buffer.from(frame.data, 'base64'))
    })
    void this.reopen()
  }
  private async detach() {
    const session = this.session
    this.session = undefined
    await this.watch?.stop().catch(() => {})
    this.watch = undefined
    await session?.send('Page.stopScreencast').catch(() => {})
    await session?.detach().catch(() => {})
  }
  check(): Promise<void> {
    if (this.checking) return this.checking
    const work = this.runCheck()
    this.checking = work
    void work.finally(() => {
      if (this.checking === work) this.checking = undefined
    })
    return work
  }
  private async runCheck() {
    if (!this.watch || this.stopped) return
    const id = ++this.nextId
    const at = this.now()
    const epoch = this.epoch
    if (this.openAt === Infinity && !this.held()) void this.reopen()
    await new Promise<void>((done) => {
      const timer = setTimeout(() => {
        void this.release(id, false)
      }, 2000)
      this.pending = { id, at, epoch, timer, done }
      void this.watch!.read().then(
        (value) => {
          if (this.pending?.id !== id) return
          if (this.vaultPaused && !value.fields) {
            this.vaultPaused = false
            void this.reopen()
          }
          if (value.signIn) {
            if (!this.automaticPaused && !this.paused) this.skip('signIn')
            this.buffer.release(Infinity, false)
            this.automaticPaused = true
          } else {
            const resumed = this.automaticPaused
            this.automaticPaused = false
            if (resumed) void this.reopen()
          }
          try {
            this.on({ kind: 'check', id, text: value.text })
          } catch {
            void this.release(id, false)
          }
        },
        (error: unknown) => {
          // A frame that merely went away is dropped quietly: nothing says it held a secret.
          void this.release(id, false, String(error).includes('frame_lost'))
        }
      )
    })
  }
  async release(id: number, clean: boolean, quiet = false) {
    const pending = this.pending
    if (!pending || pending.id !== id) return
    this.pending = undefined
    clearTimeout(pending.timer)
    const denied = !clean && !quiet
    clean &&= pending.epoch === this.epoch && !this.held()
    if (!clean) {
      if (denied) this.skip('secret')
      this.lastClean = undefined
    }
    this.watch?.release(clean)
    const frames = this.buffer.release(pending.at, clean)
    if (!clean) void this.reopen()
    this.approved.push(...frames)
    try {
      await this.flush(pending.at)
    } finally {
      pending.done()
    }
  }
  private async flush(now: number) {
    while (this.approved.length) {
      const frame = this.approved[0]
      const kept = this.timeline.kept(frame.at, now)
      if (kept === null) break
      this.approved.shift()
      if (!kept || this.limited) continue
      if (this.clock.durationMs() >= PROOF.maxMs) {
        this.limited = true
        this.on({ kind: 'limit' })
        continue
      }
      if (!this.poster && this.marks.some((m) => m && frame.at >= m.at)) {
        await writeFile(join(this.o.dir, 'poster.jpg'), frame.jpeg, { mode: 0o600 })
        this.poster = true
      }
      this.lastClean = frame
      for (const mark of this.marks) if (mark?.pictureAt !== undefined && frame.at <= mark.pictureAt) mark.picture = frame.jpeg
      if (this.encoder) {
        const result = this.encoder.write(frame.jpeg)
        if (result === 'limit') {
          this.limited = true
          this.on({ kind: 'limit' })
          continue
        }
        if (result === 'failed') {
          await this.encoder.kill()
          this.encoder = undefined
          this.on({ kind: 'failed' })
        }
      }
      this.clock.wrote(frame.at)
      this.wrote = true
    }
  }
  async mark(m: { step: number; state: 'start' | 'done' | 'failed' }) {
    const at = this.now()
    // A step may be marked done without a start: it begins with the part of the film its done mark keeps.
    this.marks[m.step - 1] ??= { at: m.state === 'start' ? at : at - PROOF.before }
    if (this.limited) this.marks[m.step - 1].skip = 'limit'
    if (this.paused || this.automaticPaused || this.vaultPaused) this.marks[m.step - 1].skip = 'signIn'
    if (m.state === 'start') this.step = m.step
    else {
      this.step = null
      this.tailUntil = at + 1200
      this.marks[m.step - 1].pictureAt = at
      this.marks[m.step - 1].picture = this.lastClean?.jpeg
      this.timeline.begin('mark-' + m.step, at)
      this.timeline.end('mark-' + m.step, at)
    }
    void this.check()
  }
  async action(id: string, end = false) {
    if (this.step === null) return
    if (end) {
      this.tailUntil = this.now() + 1200
      this.timeline.end(id, this.now())
    } else {
      this.timeline.begin(id, this.now())
      // An in-flight check started too early to certify the complete pre-action window.
      if (this.checking) await this.checking
      await this.check()
    }
  }
  pointer(x: number, y: number, kind: PointerKind) {
    if (this.step !== null)
      this.manifest.pointer.push({ atMs: this.now(), x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)), kind })
  }
  /** A fill stays private until its fields disappear or a new document loads. */
  vaultFill() {
    if (!this.vaultPaused && !this.paused && !this.automaticPaused) this.skip('signIn')
    this.vaultPaused = true
    this.buffer.release(Infinity, false)
  }
  async pause(why: 'signIn' | 'control' | 'help' | null) {
    const previous = this.paused
    const resumed = this.paused !== null && why === null
    this.paused = why
    if (why) {
      if (!previous && !this.automaticPaused) this.skip('signIn')
      this.buffer.release(Infinity, false)
    }
    if (resumed) void this.reopen()
  }
  private held(): boolean {
    return this.paused !== null || this.automaticPaused || this.vaultPaused
  }
  /**
   * After a drop: waits until the screen shows the page as it is now, then restarts the screencast, since Chrome sends
   * nothing for a still page. Overlapping calls join, and the last drop decides.
   */
  private reopen(): Promise<void> {
    this.openAt = Infinity
    this.wanted++
    return (this.reopening ??= this.openAgain().finally(() => {
      this.reopening = undefined
    }))
  }
  private async openAgain() {
    for (;;) {
      const want = this.wanted
      const { session, watch } = this
      if (!session || !watch || this.stopped) return
      // Still closed when it does not settle: the next check tries again.
      const shown = await watch.presented()
      if (want !== this.wanted) continue
      if (!shown) return
      await session.send('Page.stopScreencast').catch(() => {})
      if (want !== this.wanted) continue
      this.openAt = this.now()
      await session.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 }).catch(() => {
        this.openAt = Infinity
      })
      if (want === this.wanted) return
    }
  }
  async finish(): Promise<ProofClip> {
    const tail = this.tailUntil - this.now()
    if (tail > 0) await new Promise<void>((resolve) => setTimeout(resolve, tail))
    clearInterval(this.interval)
    await this.checking
    await this.check()
    this.stopped = true
    await this.detach()
    await this.flush(Infinity)
    const result = await this.encoder?.finish()
    const kind = result?.ok ? 'clip' : this.wrote ? 'pictures' : null
    if (kind === 'pictures')
      for (const [index, mark] of this.marks.entries())
        if (mark?.picture) await writeFile(join(this.o.dir, `step-${index + 1}.jpg`), mark.picture, { mode: 0o600 })
    this.manifest.durationMs = this.clock.durationMs()
    this.manifest.skips = this.manifest.skips
      .map((skip) => ({
        ...skip,
        atMs: this.clock.clipMs(skip.atMs) ?? this.manifest.durationMs
      }))
      .filter((skip, index, all) => index === 0 || skip.atMs !== all[index - 1].atMs || skip.why !== all[index - 1].why)
    this.manifest.pointer = this.manifest.pointer.flatMap((p) => {
      const atMs = this.clock.clipMs(p.atMs)
      return atMs === null ? [] : [{ ...p, atMs }]
    })
    return {
      kind,
      manifest: this.manifest,
      steps: Array.from(this.marks, (m) => ({ atMs: m ? this.clock.clipMs(m.at) : null, ...(m?.skip ? { skip: m.skip } : {}) }))
    }
  }
  async kill() {
    this.stopped = true
    clearInterval(this.interval)
    if (this.pending) await this.release(this.pending.id, false)
    await this.detach()
    await this.encoder?.kill()
  }
}
