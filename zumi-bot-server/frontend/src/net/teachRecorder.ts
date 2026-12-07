import { TEACH_MAX_MS, TEACH_MAX_STEPS } from '@zumibot/shared/teach'
import { MIN_CLIP_MS, NO_KEY, SAMPLE_H, SAMPLE_MS, SAMPLE_W, feedSample, keyTaken, toGrey, type KeyState } from '../state/teach'
import { pickRecorderType } from '../state/voice'

/** The long edge of a kept frame: enough to read a label, small enough that ten fit one message. */
const FRAME_EDGE = 1600
const FRAME_QUALITY = 0.85
const AUDIO_BITS = 32_000

export interface RecordedStep {
  frame: Blob
  audio: Blob | null
  audioType: string
}

export interface TeachRecorderEvents {
  /** A step was kept (or the limit was reached): the bar's counter changes. */
  onStep(count: number): void
  /** The capture ended by itself: the browser's own Stop sharing, or the time limit. The caller then calls stop(). */
  onEnded(): void
}

const stopTracks = (s: MediaStream | null): void => s?.getTracks().forEach((t) => t.stop())
const toBlob = (c: HTMLCanvasElement, type: string, q?: number): Promise<Blob | null> => new Promise((r) => c.toBlob(r, type, q))

interface Segment {
  startedAt: number
  done: Promise<Blob | null>
  rec: MediaRecorder
}

/**
 * One teach-by-showing capture: the screen in a hidden video, a small grey sample every SAMPLE_MS to find key frames, and the
 * mic cut into one clip per step. Everything stays in this page's memory until the review sends it. DOM only, so the
 * decisions it makes live in state/teach.ts, where they are tested.
 */
export class TeachRecorder {
  private readonly video = document.createElement('video')
  private readonly sampleCanvas = document.createElement('canvas')
  private timer: number | undefined
  private limitTimer: number | undefined
  private key: KeyState = NO_KEY
  private grabbing = false
  private ended = false
  private readonly frames: Blob[] = []
  private readonly clips: Array<Promise<Blob | null>> = []
  private segment: Segment | null = null
  private readonly audioType: string

  private constructor(
    private readonly screen: MediaStream,
    private readonly mic: MediaStream | null,
    private readonly events: TeachRecorderEvents
  ) {
    this.audioType = mic ? (pickRecorderType((t) => MediaRecorder.isTypeSupported(t)) ?? '') : ''
  }

  /**
   * Must be called straight from the click: getDisplayMedia needs the user's activation, so nothing is awaited before it.
   * A mic that cannot be had (denied, none) leaves `micFailed` set and the capture goes on without narration.
   */
  static async start(withMic: boolean, events: TeachRecorderEvents): Promise<{ recorder: TeachRecorder; micFailed: boolean }> {
    const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    let mic: MediaStream | null = null,
      micFailed = false
    if (withMic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        micFailed = true
      }
    }
    const recorder = new TeachRecorder(screen, mic, events)
    try {
      await recorder.begin()
    } catch (e) {
      recorder.release()
      throw e
    }
    return { recorder, micFailed }
  }

  get count(): number {
    return this.frames.length
  }

  private async begin(): Promise<void> {
    this.video.muted = true
    this.video.playsInline = true
    this.video.srcObject = this.screen
    await this.video.play()
    if (this.video.videoWidth === 0) {
      await new Promise<void>((resolve, reject) => {
        const t = window.setTimeout(() => reject(new Error('no frame')), 3000)
        this.video.addEventListener('loadeddata', () => (window.clearTimeout(t), resolve()), { once: true })
      })
    }
    this.sampleCanvas.width = SAMPLE_W
    this.sampleCanvas.height = SAMPLE_H
    // The browser's own Stop sharing ends the track; that ends the demo like Stop.
    this.screen.getVideoTracks()[0]?.addEventListener('ended', () => this.endedByItself())
    this.limitTimer = window.setTimeout(() => this.endedByItself(), TEACH_MAX_MS)
    this.startSegment()
    this.timer = window.setInterval(() => void this.tick(false), SAMPLE_MS)
    await this.tick(false)
  }

  /** Mark step: keep the screen as it is now, whatever the sampler thinks. */
  mark(): void {
    void this.tick(true)
  }

  private endedByItself(): void {
    if (this.ended) return
    this.ended = true
    this.events.onEnded()
  }

  private sample(): Uint8Array | null {
    const ctx = this.sampleCanvas.getContext('2d', { willReadFrequently: true })
    if (!ctx || this.video.videoWidth === 0) return null
    ctx.drawImage(this.video, 0, 0, SAMPLE_W, SAMPLE_H)
    return toGrey(ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H).data)
  }

  private async tick(force: boolean): Promise<void> {
    if (this.ended || this.grabbing || this.frames.length >= TEACH_MAX_STEPS) return
    const sample = this.sample()
    if (!sample) return
    const now = Date.now()
    const r = feedSample(this.key, sample, now)
    this.key = r.state
    if (!r.take && !force) return
    this.grabbing = true
    try {
      const frame = await this.grab()
      // Stopped while encoding: the frame came after the user's Stop, so it is not part of the demo.
      if (this.ended || !frame) return
      this.key = keyTaken(this.key, sample, now)
      // The clip running so far belongs to the step before this one; the first frame has none before it.
      if (this.frames.length > 0) this.nextSegment()
      this.frames.push(frame)
      this.events.onStep(this.frames.length)
    } finally {
      this.grabbing = false
    }
  }

  private async grab(): Promise<Blob | null> {
    const w = this.video.videoWidth,
      h = this.video.videoHeight
    if (w === 0 || h === 0) return null
    const scale = Math.min(1, FRAME_EDGE / Math.max(w, h))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * scale))
    c.height = Math.max(1, Math.round(h * scale))
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(this.video, 0, 0, c.width, c.height)
    return toBlob(c, 'image/jpeg', FRAME_QUALITY)
  }

  // ---- narration: one clip per step ----

  private startSegment(): void {
    if (!this.mic || !this.audioType) return
    const rec = new MediaRecorder(this.mic, { mimeType: this.audioType, audioBitsPerSecond: AUDIO_BITS })
    const chunks: Blob[] = []
    const startedAt = Date.now()
    const done = new Promise<Blob | null>((resolve) => {
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data)
      }
      rec.onstop = () =>
        resolve(Date.now() - startedAt < MIN_CLIP_MS || chunks.length === 0 ? null : new Blob(chunks, { type: this.audioType }))
      rec.onerror = () => resolve(null)
    })
    rec.start()
    this.segment = { startedAt, done, rec }
  }

  private closeSegment(): void {
    const s = this.segment
    this.segment = null
    if (!s) {
      this.clips.push(Promise.resolve(null))
      return
    }
    if (s.rec.state !== 'inactive') s.rec.stop()
    this.clips.push(s.done)
  }

  private nextSegment(): void {
    this.closeSegment()
    this.startSegment()
  }

  /** Ends the capture and hands back the steps, each with the clip said over it. */
  async stop(): Promise<RecordedStep[]> {
    this.ended = true
    this.closeSegment()
    this.release()
    const clips = await Promise.all(this.clips)
    return this.frames.map((frame, i) => ({ frame, audio: clips[i] ?? null, audioType: this.audioType }))
  }

  /** Ends the capture and drops everything. */
  cancel(): void {
    this.ended = true
    if (this.segment && this.segment.rec.state !== 'inactive') this.segment.rec.stop()
    this.segment = null
    this.release()
    this.frames.length = 0
  }

  private release(): void {
    window.clearInterval(this.timer)
    window.clearTimeout(this.limitTimer)
    stopTracks(this.screen)
    stopTracks(this.mic)
    this.video.pause()
    this.video.srcObject = null
  }
}
