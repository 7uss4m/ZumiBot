import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import type { ProofManifest, ProofStep } from '@zumibot/shared/proof'
import { activeStep, pictureBox, pictureStep, pictureStops, pointerAt, proofTime, seekTime, skipText } from '../state/proof'

/** Lets the review panel pause and seek without owning playback state. */
export interface ProofSeekHandle {
  pause(): void
  currentMs(): number
  seekTo(ms: number): void
}
/** Media URLs and the sidecar annotations for one proof. */
export interface ProofPlayerProps {
  src?: string
  poster?: string
  pictures?: string[]
  manifest: ProofManifest
  steps: ProofStep[]
  seek?: Ref<ProofSeekHandle>
}

/** Draws review annotations separately so the stored media stays untouched. */
export function ProofPlayer({ src, poster, pictures, manifest, steps, seek }: ProofPlayerProps) {
  const root = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const picture = useRef<HTMLDivElement>(null)
  const [ms, setMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const [full, setFull] = useState(false)
  const [box, setBox] = useState({ left: 0, top: 0, width: 0, height: 0 })
  const duration = manifest.durationMs
  const index = activeStep(steps, ms)
  const shown = pictureStep(steps, ms)
  const stops = pictures ? pictureStops(steps) : null
  const pointer = pictures ? null : pointerAt(manifest.pointer, ms)
  const seekTo = (value: number) => {
    const at = seekTime(value, duration)
    if (video.current) video.current.currentTime = at / 1000
    setMs(at)
  }
  useImperativeHandle(seek, () => ({
    pause: () => video.current?.pause(),
    currentMs: () => (video.current ? video.current.currentTime * 1000 : ms),
    seekTo
  }))
  useEffect(() => {
    setFailed(false)
    setPlaying(false)
    setMs(0)
  }, [src, pictures])
  useEffect(() => {
    const element = picture.current
    if (!element) return
    const update = () => setBox(pictureBox(element.clientWidth, element.clientHeight, manifest.width, manifest.height))
    const observer = new ResizeObserver(update)
    observer.observe(element)
    update()
    return () => observer.disconnect()
  }, [manifest.width, manifest.height])
  useEffect(() => {
    const element = video.current
    if (!playing || !element) return
    const frameCallback = typeof element.requestVideoFrameCallback === 'function'
    let frame = 0
    let stopped = false
    const tick = () => {
      if (stopped) return
      setMs(element.currentTime * 1000)
      frame = frameCallback ? element.requestVideoFrameCallback(tick) : requestAnimationFrame(tick)
    }
    tick()
    return () => {
      stopped = true
      if (frameCallback) element.cancelVideoFrameCallback(frame)
      else cancelAnimationFrame(frame)
    }
  }, [playing])
  useEffect(() => {
    const update = () => setFull(document.fullscreenElement !== null && document.fullscreenElement === root.current)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  const toggle = () => {
    if (!video.current) return
    if (video.current.paused) void video.current.play().catch(() => setFailed(true))
    else video.current.pause()
  }
  return (
    <div
      ref={root}
      className="proof-player"
      data-testid="proof-player"
      tabIndex={0}
      aria-label="Proof player"
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === ' ') {
          event.preventDefault()
          toggle()
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const back = event.key === 'ArrowLeft'
          if (!stops) seekTo(ms + (back ? -5000 : 5000))
          else seekTo((back ? stops.findLast((at) => at < ms) : stops.find((at) => at > ms)) ?? ms)
        }
      }}
    >
      <div className="proof-picture" ref={picture} style={{ aspectRatio: `${manifest.width} / ${manifest.height}` }}>
        {failed ? (
          <p role="status">This proof could not be loaded.</p>
        ) : pictures ? (
          <img src={pictures[shown]} alt={steps[shown]?.title ?? 'Proof picture'} onError={() => setFailed(true)} />
        ) : (
          <video
            ref={video}
            src={src}
            poster={poster}
            preload="metadata"
            playsInline
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onTimeUpdate={() => setMs((video.current?.currentTime ?? 0) * 1000)}
            onError={() => {
              setPlaying(false)
              setFailed(true)
            }}
          />
        )}
        {!failed && (
          <div className="proof-overlay" style={box} aria-hidden="true">
            {pointer && (
              <svg className="proof-pointer" viewBox="0 0 20 20" style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}>
                <path d="M1 1v14.5l4-3.8 2.7 6 2.7-1.2-2.6-5.8h5.5z" />
              </svg>
            )}
            {pointer?.ring != null && (
              <span
                className="proof-ring"
                style={{
                  left: `${pointer.ring.x * 100}%`,
                  top: `${pointer.ring.y * 100}%`,
                  transform: `translate(-50%, -50%) scale(${1 + pointer.ring.t})`,
                  opacity: 1 - pointer.ring.t
                }}
              />
            )}
            {index !== null && (
              <span className="proof-caption">
                {index + 1} · {steps[index].title}
              </span>
            )}
          </div>
        )}
      </div>
      <div className="proof-controls">
        {!pictures && (
          <button type="button" onClick={toggle} disabled={failed}>
            {playing ? 'Pause' : 'Play'}
          </button>
        )}
        <div className="proof-scrubber">
          <input
            aria-label="Proof position"
            type="range"
            min={0}
            max={stops ? Math.max(0, stops.length - 1) : duration}
            step={1}
            value={stops ? Math.max(0, stops.filter((at) => at <= ms).length - 1) : Math.round(ms)}
            aria-valuetext={stops ? `Picture ${shown + 1}` : proofTime(ms)}
            onChange={(event) => {
              const value = Number(event.target.value)
              seekTo(stops ? (stops[value] ?? 0) : value)
            }}
          />
          {(stops ? [] : manifest.skips).map((skip, i) => (
            <button
              type="button"
              className="proof-skip"
              key={i}
              style={{ left: `${duration ? (skip.atMs / duration) * 100 : 0}%` }}
              aria-label={`${skipText[skip.why]}, ${proofTime(skip.atMs)}`}
              data-tip={skipText[skip.why]}
              onClick={() => seekTo(skip.atMs)}
            />
          ))}
        </div>
        <span>{stops ? `Picture ${shown + 1}` : `${proofTime(ms)} / ${proofTime(duration)}`}</span>
        {/* An iPhone has no full screen for a page's own elements. */}
        {document.fullscreenEnabled && (
          <button
            type="button"
            onClick={() => {
              void (full ? document.exitFullscreen() : root.current?.requestFullscreen())?.catch(() => {})
            }}
          >
            {full ? 'Exit full screen' : 'Full screen'}
          </button>
        )}
      </div>
    </div>
  )
}
