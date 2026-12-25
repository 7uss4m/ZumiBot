import { useCallback, useEffect, useRef, useState } from 'react'
import { WRAPPED_PERIODS, type WrappedPeriod, type WrappedReport } from '@zumibot/shared/wrapped'
import { api } from '../api'
import { pageZone, saveBlob } from '../net/chatExport'
import { cardBlob, copyCard, drawShareCard } from '../net/wrappedCard'
import {
  formatCount,
  formatHours,
  formatMoney,
  hourLabel,
  nightLabel,
  PERIOD_LABEL,
  periodNoun,
  rhythmLine,
  shareCard,
  shareFileName,
  stepSlide,
  wrappedHeadline,
  wrappedSlides,
  type WrappedSlide
} from '../state/wrapped'

interface Props {
  onClose: () => void
}

/** December is the year's recap; any other month opens on that month. */
const defaultPeriod = (): WrappedPeriod => (new Date().getMonth() === 11 ? 'year' : 'month')

/** ZumiBot Wrapped (docs/architecture/wrapped.md): a full-screen story of the period, ending on a share card. */
export function WrappedView({ onClose }: Props) {
  const [period, setPeriod] = useState<WrappedPeriod>(defaultPeriod)
  const [report, setReport] = useState<WrappedReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    setReport(null)
    setError(null)
    setIndex(0)
    api.wrapped.get(period, pageZone() ?? 'UTC').then(
      (r) => live && setReport(r),
      (e: unknown) => live && setError(e instanceof Error && e.message ? e.message : 'Could not load your Wrapped')
    )
    return () => {
      live = false
    }
  }, [period])

  const slides = report ? wrappedSlides(report) : []
  const slide: WrappedSlide | undefined = slides[index]
  const go = useCallback((d: number) => setIndex((i) => stepSlide(i, d, slides.length)), [slides.length])

  useEffect(() => {
    root.current?.focus()
  }, [])
  // On the window in the capture phase, as Dialog.tsx does: Wrapped is topmost, so its keys never reach the views behind
  // (Esc closing Mission Control or Settings too, Ctrl+K opening the palette under it), and a Next button that turns
  // disabled, dropping focus to the body, still leaves the keys working.
  const keys = useRef({ go, onClose })
  keys.current = { go, onClose }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const box = root.current
      if (!box) return
      const swallow = (): void => {
        e.preventDefault()
        e.stopPropagation()
      }
      const onControl = (e.target as HTMLElement | null)?.closest?.('button, input') != null
      if (e.key === 'Escape') {
        swallow()
        keys.current.onClose()
      } else if (e.key === 'Tab') {
        // Focus stays in the dialog: the app behind it is still in the page.
        const items = [...box.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)')]
        if (items.length === 0) return swallow()
        const at = items.indexOf(document.activeElement as HTMLElement)
        const next = at === -1 ? (e.shiftKey ? items.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length
        swallow()
        items[next].focus()
      } else if (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey)) {
        swallow()
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !onControl)) {
        swallow()
        keys.current.go(1)
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        swallow()
        keys.current.go(-1)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // The last slide disables Next, which drops focus to the body: bring it back to the dialog.
  useEffect(() => {
    const a = document.activeElement
    if (a === document.body || (a instanceof HTMLButtonElement && a.disabled)) root.current?.focus()
  }, [index])
  // A tap on the left third goes back, anywhere else forward, as in story apps; controls inside stop it.
  const onTap = (e: React.MouseEvent<HTMLDivElement>): void => {
    if ((e.target as HTMLElement).closest('button, input, label, a, canvas')) return
    const box = e.currentTarget.getBoundingClientRect()
    go(e.clientX - box.left < box.width / 3 ? -1 : 1)
  }

  return (
    <div className="wrp" role="dialog" aria-modal="true" aria-label="ZumiBot Wrapped" data-testid="wrapped" tabIndex={-1} ref={root}>
      <div className="wrp-top">
        <div className="wrp-progress" aria-hidden="true">
          {slides.map((s, i) => (
            <span key={s} className={i <= index ? 'on' : ''} />
          ))}
        </div>
        <div className="wrp-bar">
          <div className="wrp-periods" role="group" aria-label="Period">
            {WRAPPED_PERIODS.map((p) => (
              <button key={p} type="button" aria-pressed={p === period} data-testid={`wrapped-${p}`} onClick={() => setPeriod(p)}>
                {PERIOD_LABEL[p]}
              </button>
            ))}
          </div>
          <button type="button" className="wrp-close" aria-label="Close" data-testid="wrapped-close" onClick={onClose}>
            ✕
          </button>
        </div>
      </div>

      <div className="wrp-stage" onClick={onTap}>
        {error !== null ? (
          <div className="wrp-slide" role="alert">
            <p className="wrp-kicker">Something went wrong</p>
            <p className="wrp-sub">{error}</p>
          </div>
        ) : !report || !slide ? (
          <div className="wrp-slide" aria-busy="true">
            <p className="wrp-kicker">Wrapping up your {periodNoun(period)}…</p>
          </div>
        ) : (
          <div className={`wrp-slide wrp-${slide}`} key={`${period}:${slide}`} aria-live="polite">
            <Slide slide={slide} r={report} />
          </div>
        )}
      </div>

      {report && slides.length > 1 && (
        <div className="wrp-nav">
          <button type="button" data-testid="wrapped-prev" disabled={index === 0} onClick={() => go(-1)}>
            Back
          </button>
          <span className="wrp-count">
            {index + 1} / {slides.length}
          </span>
          <button type="button" data-testid="wrapped-next" disabled={index === slides.length - 1} onClick={() => go(1)}>
            Next
          </button>
        </div>
      )}
    </div>
  )
}

function Slide({ slide, r }: { slide: WrappedSlide; r: WrappedReport }) {
  switch (slide) {
    case 'intro':
      return r.empty ? (
        <>
          <p className="wrp-kicker">{wrappedHeadline(r)}</p>
          <h1 className="wrp-big">Nothing to wrap yet</h1>
          <p className="wrp-sub">Chat with your agents this {periodNoun(r.period)} and come back for your recap.</p>
        </>
      ) : (
        <>
          <p className="wrp-kicker">ZumiBot Wrapped</p>
          <h1 className="wrp-big">{wrappedHeadline(r)}, wrapped.</h1>
          <p className="wrp-sub">Your agents had a busy {periodNoun(r.period)}. Tap to see it.</p>
        </>
      )
    case 'totals':
      return (
        <>
          <p className="wrp-kicker">Your agents worked</p>
          <h1 className="wrp-big" data-testid="wrapped-hours">
            {formatHours(r.totals.hours)}
          </h1>
          <ul className="wrp-facts">
            <li>
              <b>{formatCount(r.totals.turns)}</b> turns
            </li>
            <li>
              <b>{formatCount(r.totals.messages)}</b> messages from you
            </li>
            <li>
              <b>{formatCount(r.totals.chats)}</b> chats
            </li>
          </ul>
          <p className="wrp-note">Hours your agents spent running, added up across every chat.</p>
        </>
      )
    case 'agents':
      return (
        <>
          <p className="wrp-kicker">Your top agents</p>
          <ol className="wrp-rank">
            {r.topAgents.map((a) => (
              <li key={a.agent}>
                <span className="wrp-name">{a.label}</span>
                <span className="wrp-meta">
                  {formatCount(a.turns)} turns · {formatHours(a.hours)}
                </span>
              </li>
            ))}
          </ol>
        </>
      )
    case 'money':
      return (
        <>
          <p className="wrp-kicker">You invested</p>
          <h1 className="wrp-big">{formatMoney(r.totals.usd)}</h1>
          {r.totals.hours > 0 && <p className="wrp-sub">About {formatMoney(r.totals.usd / r.totals.hours)} per agent hour.</p>}
          {r.topAgents[0] && r.topAgents[0].usd > 0 && (
            <p className="wrp-note">
              {r.topAgents[0].label} took {Math.round((r.topAgents[0].usd / r.totals.usd) * 100)}% of it.
            </p>
          )}
        </>
      )
    case 'night':
      return (
        <>
          {r.busiestNight ? (
            <>
              <p className="wrp-kicker">Your busiest night</p>
              <h1 className="wrp-big wrp-mid">{nightLabel(r.busiestNight.day)}</h1>
              <p className="wrp-sub">
                {formatCount(r.busiestNight.turns)} agent {r.busiestNight.turns === 1 ? 'turn' : 'turns'} after dark.
              </p>
            </>
          ) : (
            <p className="wrp-kicker">Your rhythm</p>
          )}
          {r.peakHour && (
            <p className="wrp-note">
              Peak hour: <b>{hourLabel(r.peakHour.hour)}</b>. {rhythmLine(r)}
            </p>
          )}
        </>
      )
    case 'shift':
      return r.longestShift ? (
        <>
          <p className="wrp-kicker">Your longest Night Shift</p>
          <h1 className="wrp-big">{formatHours(r.longestShift.hours)}</h1>
          <p className="wrp-sub">
            {formatCount(r.longestShift.cards)} {r.longestShift.cards === 1 ? 'card' : 'cards'} worked, {formatCount(r.longestShift.prs)}{' '}
            pull {r.longestShift.prs === 1 ? 'request' : 'requests'} by morning.
          </p>
          <p className="wrp-note">
            {formatCount(r.shifts)} {r.shifts === 1 ? 'shift' : 'shifts'} this {periodNoun(r.period)} while you slept.
          </p>
        </>
      ) : null
    case 'replies':
      return (
        <>
          <p className="wrp-kicker">Replies you loved</p>
          <div className="wrp-quotes">
            {r.bestReplies.map((b) => (
              <figure key={`${b.agent}:${b.at}`}>
                <blockquote>{b.excerpt}</blockquote>
                <figcaption>
                  {b.label}
                  {b.note && <span> · “{b.note}”</span>}
                </figcaption>
              </figure>
            ))}
          </div>
          <p className="wrp-note">
            {formatCount(r.ratings.up)} thumbs up this {periodNoun(r.period)}. Only you see these; they never go on the share card.
          </p>
        </>
      )
    case 'personality':
      return (
        <>
          <p className="wrp-kicker">Meet your agents</p>
          <div className="wrp-people">
            {r.topAgents.map((a) => (
              <div key={a.agent} className="wrp-person" data-testid="wrapped-personality">
                <span className="wrp-name">{a.label}</span>
                <span className="wrp-title">{a.personality.title}</span>
                <span className="wrp-meta">{a.personality.line}</span>
              </div>
            ))}
          </div>
        </>
      )
    case 'share':
      return <ShareSlide r={r} />
  }
}

function ShareSlide({ r }: { r: WrappedReport }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [withSpend, setWithSpend] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const card = shareCard(r, withSpend)

  useEffect(() => {
    if (canvas.current) drawShareCard(canvas.current, card)
    // card is derived from these two; redraw only when they change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r, withSpend])

  const download = (): void => {
    if (!canvas.current) return
    cardBlob(canvas.current).then(
      (b) => {
        saveBlob(shareFileName(r), b)
        setStatus('Saved.')
      },
      (e: unknown) => setStatus(e instanceof Error ? e.message : 'Could not save the image')
    )
  }
  const copy = (): void => {
    if (!canvas.current) return
    copyCard(canvas.current).then(
      () => setStatus('Copied. Paste it into your post.'),
      (e: unknown) => setStatus(e instanceof Error ? e.message : 'Could not copy the image')
    )
  }

  return (
    <>
      <p className="wrp-kicker">Share your {periodNoun(r.period)}</p>
      <canvas
        ref={canvas}
        className="wrp-card"
        data-testid="wrapped-card"
        role="img"
        aria-label={`${card.headline}: ${card.stats.map((s) => `${s.value} ${s.label}`).join(', ')}`}
      />
      <label className="wrp-check">
        <input type="checkbox" checked={withSpend} data-testid="wrapped-spend" onChange={(e) => setWithSpend(e.target.checked)} />
        Show what I spent
      </label>
      <div className="wrp-actions">
        <button type="button" className="wrp-primary" data-testid="wrapped-download" onClick={download}>
          Download image
        </button>
        <button type="button" data-testid="wrapped-copy" onClick={copy}>
          Copy image
        </button>
      </div>
      <p className="wrp-note" role="status">
        {status ?? 'Made on this device. Nothing is uploaded.'}
      </p>
    </>
  )
}
