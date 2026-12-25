import { useEffect, useMemo, useRef, useState } from 'react'
import type { DiffTour as Tour, TourHunk } from '@zumibot/shared/diffTour'
import {
  clampPos,
  hunkPick,
  lastPos,
  lastRows,
  leftOutLine,
  posLabel,
  screenAt,
  stopFiles,
  tourKey,
  type StopFile
} from '../state/diffTour'
import { splitPath } from '../state/filesPanel'
import { KIND } from '../state/gitChanges'
import { languageOf } from '../state/syntax'
import { TYPING_FIELD } from '../typingHold'
import type { DiffTourState } from '../useDiffTour'
import { Lines } from './FilePreview'

type LinePick = { from: number; to: number; old: boolean; text: string }

interface Props {
  tour: DiffTourState
  pos: number
  onPos: (pos: number) => void
  /** Paths the panel lists now: the others can't be opened. */
  listed: ReadonlySet<string>
  /** The agent is working: a new tour is refused until it ends. */
  inFlight: boolean
  onBack: () => void
  onOpenFile: (path: string) => void
  onComment: (path: string, pick: LinePick) => void
  onQuote: (block: string) => void
  onExplain: ((block: string, member?: string) => void) | null
}

// A field, or anything that has its own use for the arrow keys or sits over the tour.
const KEYS_TAKEN = `${TYPING_FIELD}, input, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="tablist"]`
const keysTaken = (target: EventTarget | null): boolean =>
  (target instanceof Element && target.closest(KEYS_TAKEN) !== null) ||
  document.activeElement?.closest(KEYS_TAKEN) != null ||
  document.querySelector('.modal-backdrop, [role="dialog"], .menu, [role="menu"]') !== null

function StopFileView({ file, onComment, onQuote, onExplain }: { file: StopFile } & Pick<Props, 'onComment' | 'onQuote' | 'onExplain'>) {
  const { name, dir } = splitPath(file.path)
  const comment = (h: TourHunk): void => {
    const pick = hunkPick(h)
    if (pick) onComment(file.path, pick)
  }
  return (
    <section className="tour-file" data-testid="tour-file" data-path={file.path} aria-label={file.path}>
      <div className="tour-file-head">
        <span className="change-kind" data-kind={file.kind} aria-label={KIND[file.kind].label}>
          {KIND[file.kind].letter}
        </span>
        <span className="file-name">{name}</span>
        <span className="file-dir" data-tip={file.from !== undefined ? `${file.from} → ${file.path}` : file.path}>
          {file.from !== undefined ? `from ${file.from}` : dir}
        </span>
        {file.hunks.map((h, i) => (
          <button
            key={h.id}
            type="button"
            className="btn small"
            data-testid="tour-comment"
            aria-label={file.hunks.length === 1 ? `Comment on ${name}` : `Comment on part ${i + 1} of ${name}`}
            data-tip="Comment on this whole part, or select lines to comment on just those"
            onClick={() => comment(h)}
          >
            {file.hunks.length === 1 ? 'Comment' : `Comment ${i + 1}`}
          </button>
        ))}
      </div>
      <Lines
        rows={file.rows}
        status="loading"
        shown={file.path}
        view="diff"
        member={undefined}
        onQuote={onQuote}
        onExplain={onExplain}
        onComment={(pick) => onComment(file.path, pick)}
        lang={languageOf(file.path)}
      />
    </section>
  )
}

function Overview({ tour, onPos }: { tour: Tour; onPos: (pos: number) => void }) {
  const left = leftOutLine(tour.leftOut)
  const n = tour.stops.length
  return (
    <div className="tour-text" data-testid="tour-overview">
      <h3 className="tour-title">What changed</h3>
      {n === 0 ? (
        <p>Every changed file was left out, so there is nothing to walk through.</p>
      ) : (
        <>
          {tour.summary !== '' && <p dir="auto">{tour.summary}</p>}
          <p className="tour-facts" data-testid="tour-facts">
            {n} {n === 1 ? 'stop' : 'stops'} · {tour.files} {tour.files === 1 ? 'file' : 'files'} changed
          </p>
        </>
      )}
      {left !== '' && (
        <p className="tour-facts" data-testid="tour-left-out">
          {left}{' '}
          <button type="button" className="link-btn" data-testid="tour-see-rest" onClick={() => onPos(lastPos(tour))}>
            See them
          </button>
        </p>
      )}
      {tour.chatCut && n > 0 && (
        <p className="tour-facts" data-testid="tour-chat-cut">
          The chat is long, so its oldest or longest messages were not all read for the reasons given.
        </p>
      )}
      {n > 0 && (
        <>
          <StopList tour={tour} pos={0} onPos={onPos} />
          <p className="tour-facts">A reading guide, not a verdict. It can be wrong, so judge the code itself.</p>
        </>
      )}
    </div>
  )
}

function StopList({ tour, pos, onPos }: { tour: Tour; pos: number; onPos: (pos: number) => void }) {
  return (
    <ol className="tour-stops" data-testid="tour-stops">
      {tour.stops.map((s, i) => (
        <li key={s.hunkIds[0]}>
          <button type="button" aria-current={pos === i + 1 ? 'step' : undefined} onClick={() => onPos(i + 1)}>
            <span className="tour-stop-n">{i + 1}</span>
            <span className="tour-stop-title" dir="auto">
              {s.title}
            </span>
          </button>
        </li>
      ))}
      <li>
        <button type="button" aria-current={pos === lastPos(tour) ? 'step' : undefined} onClick={() => onPos(lastPos(tour))}>
          <span className="tour-stop-n">·</span>
          <span className="tour-stop-title">Files not covered</span>
        </button>
      </li>
    </ol>
  )
}

function Rest({ tour, listed, onOpenFile }: { tour: Tour } & Pick<Props, 'listed' | 'onOpenFile'>) {
  const rows = lastRows(tour, listed)
  return (
    <div className="tour-text" data-testid="tour-rest">
      <h3 className="tour-title">Files not covered</h3>
      {rows.length === 0 ? (
        <p>Every changed line was in one of the stops.</p>
      ) : (
        <>
          <p>The stops did not show these files, or showed only part of them. Read them yourself.</p>
          <ul className="tour-rest">
            {rows.map((r) => (
              <li key={r.path} data-testid="tour-rest-row" data-path={r.path}>
                {r.link ? (
                  <button type="button" className="link-btn tour-rest-path" onClick={() => onOpenFile(r.path)}>
                    {r.path}
                  </button>
                ) : (
                  <span className="tour-rest-path">{r.path}</span>
                )}
                <span className="tour-rest-note">{r.note}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/** The Changes panel's guided walk through a diff (docs/architecture/diff-tour.md). All code shown is the diff's own. */
export function DiffTour({ tour: state, pos: at, onPos, listed, inFlight, onBack, onOpenFile, onComment, onQuote, onExplain }: Props) {
  const { view } = state
  const tour = view?.tour ?? null
  const running = view?.running ?? false
  const error = state.error ?? view?.error ?? null
  const shown = tour !== null && !running
  const pos = tour ? clampPos(tour, at) : 0
  const screen = tour ? screenAt(tour, pos) : null
  const stop = tour && screen?.kind === 'stop' ? tour.stops[screen.index] : null
  const files = useMemo(() => (tour && stop ? stopFiles(tour, stop) : []), [tour, stop])
  const [listOpen, setListOpen] = useState(false)
  const body = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  // The button that opened the tour is gone, so the keyboard starts from here.
  useEffect(() => root.current?.focus({ preventScroll: true }), [])
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [pos, tour])
  const go = (to: number): void => {
    setListOpen(false)
    if (tour) onPos(clampPos(tour, to))
  }
  const move = useRef(go)
  move.current = go
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent): void => {
      const by = tourKey(e, keysTaken(e.target))
      if (by === 0) return
      e.preventDefault()
      move.current(pos + by)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, pos])
  const again = (label: string, testid: string) => (
    <button
      type="button"
      className="btn small"
      data-testid={testid}
      disabled={inFlight || (view?.otherRunning ?? false)}
      data-tip={inFlight ? 'Wait for the agent to finish' : 'Makes a new tour. Uses Claude, so it has a cost'}
      onClick={state.start}
    >
      {label}
    </button>
  )
  return (
    <div className="tour" data-testid="tour" role="region" aria-label="Diff tour" tabIndex={-1} ref={root}>
      <div className="tour-head">
        <button type="button" className="btn small" data-testid="tour-back-to-files" onClick={onBack}>
          All files
        </button>
        {shown && tour.stops.length > 0 && (
          <button
            type="button"
            className="btn small"
            data-testid="tour-list-toggle"
            aria-expanded={listOpen}
            onClick={() => setListOpen((v) => !v)}
          >
            Stops {listOpen ? '▴' : '▾'}
          </button>
        )}
      </div>
      {shown && listOpen && <StopList tour={tour} pos={pos} onPos={go} />}
      {shown && view?.stale && (
        <div className="tour-note stale" role="status" data-testid="tour-stale">
          <span>Out of date: the code has changed since. This is the code as the tour read it.</span>
          {again('Refresh', 'tour-refresh')}
        </div>
      )}
      {!running && error !== null && (
        <div className="tour-note error" role="alert" data-testid="tour-error">
          <span>{error}</span>
          {again('Retry', 'tour-retry')}
        </div>
      )}
      {running ? (
        <div className="tour-note" role="status" data-testid="tour-running">
          <span className="spinner" aria-hidden="true" />
          <span>Reading the changes. A big diff can take a few minutes.</span>
          <button type="button" className="btn small" data-testid="tour-cancel" onClick={state.cancel}>
            Cancel
          </button>
        </div>
      ) : (
        tour && (
          <>
            <div className="tour-body" ref={body} data-testid="tour-body">
              {screen?.kind === 'overview' && <Overview tour={tour} onPos={go} />}
              {screen?.kind === 'rest' && <Rest tour={tour} listed={listed} onOpenFile={onOpenFile} />}
              {stop && (
                <article data-testid="tour-stop">
                  <div className="tour-text">
                    <h3 className="tour-title" data-testid="tour-title" dir="auto">
                      {stop.title}
                    </h3>
                    <p dir="auto">{stop.what}</p>
                    <p data-testid="tour-why" className={stop.why === null ? 'tour-facts' : undefined} dir="auto">
                      <strong>Why:</strong> {stop.why ?? 'the chat does not state a reason.'}
                    </p>
                    {stop.check !== undefined && (
                      <p className="tour-check" data-testid="tour-check" dir="auto">
                        <strong>Check this:</strong> {stop.check}
                      </p>
                    )}
                  </div>
                  {files.map((f) => (
                    <StopFileView key={`${pos}:${f.path}`} file={f} onComment={onComment} onQuote={onQuote} onExplain={onExplain} />
                  ))}
                </article>
              )}
            </div>
            <nav className="tour-nav" aria-label="Tour steps">
              <button type="button" className="btn small" data-testid="tour-prev" disabled={pos === 0} onClick={() => go(pos - 1)}>
                Back
              </button>
              <span className="tour-pos" data-testid="tour-pos" aria-live="polite">
                {posLabel(tour, pos)}
              </span>
              <button
                type="button"
                className="btn small primary"
                data-testid="tour-next"
                disabled={pos === lastPos(tour)}
                onClick={() => go(pos + 1)}
              >
                Next
              </button>
            </nav>
          </>
        )
      )}
    </div>
  )
}
