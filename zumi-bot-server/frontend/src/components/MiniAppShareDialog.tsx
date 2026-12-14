import { useEffect, useRef, useState } from 'react'
import type { MiniAppShareLink, MiniAppShareReview } from '@zumibot/shared/miniAppShare'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import { SHARE_TTL_LABEL, SHARE_TTLS, type ShareTtl } from '@zumibot/shared/share'
import { api } from '../api'
import { nextTrapIndex } from '../net/folderPicker'
import { useMiniAppShares } from '../net/useMiniAppShares'
import { probeMiniAppTheme } from '../state/miniAppTheme'
import { AI_FAILED_LINE, LOCAL_LINK_NOTE, canShare, fixMessage, reportView } from '../state/miniAppShare'
import { MiniAppShareLinks, miniAppLinkUrl } from './MiniAppShareLinks'
import { SearchSelect } from './SearchSelect'

type Phase = 'reviewing' | 'report' | 'error'

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)'
const menuOpen = (): boolean => document.querySelector('.search-select-menu') !== null
const failure = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)

interface Props {
  app: PinnedMiniApp
  /** A code-paused link to bring back after the fresh review, in place of making a new one. */
  resume?: MiniAppShareLink | null
  /** Null when the source chat is gone: Ask agent to fix is hidden. */
  onAskFix: ((message: string) => void) | null
  onClose: () => void
}

/** Share app: a security review first (scan, then AI), then a private live link the owner can pick an expiry for. */
export function MiniAppShareDialog({ app, resume = null, onAskFix, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>('reviewing')
  const [review, setReview] = useState<MiniAppShareReview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ttl, setTtl] = useState<ShareTtl>('1d')
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<string | null>(null)
  const [local, setLocal] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const { links } = useMiniAppShares(app.id)
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let live = true
    setPhase('reviewing')
    setError(null)
    api.miniapps.reviewShare(app.id).then(
      (r) => {
        if (!live) return
        setReview(r)
        setAck(false)
        setPhase('report')
      },
      (e: unknown) => {
        if (!live) return
        setError(failure(e, 'The review could not run. Try again.'))
        setPhase('error')
      }
    )
    return () => {
      live = false
    }
  }, [app.id, attempt])

  useEffect(() => {
    let live = true
    api.session.mode().then(
      (m) => live && setLocal(m === 'local'),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [])

  const view = review === null ? null : reportView(review)

  const copyUrl = (l: MiniAppShareLink): void => {
    navigator.clipboard.writeText(miniAppLinkUrl(l)).catch(() => setError('Could not copy. Select the link and copy it.'))
  }

  const share = (): void => {
    if (busy || review === null || view === null || !canShare(view, ack)) return
    setBusy(true)
    setError(null)
    const theme = probeMiniAppTheme()
    const done = (l: MiniAppShareLink): void => {
      setBusy(false)
      setMade(l.id)
      copyUrl(l)
      if (resume) onClose()
    }
    const fail = (e: unknown): void => {
      setBusy(false)
      setError(failure(e, 'Could not create the link. Try again.'))
    }
    const p = resume
      ? api.miniapps.resumeShare(resume.id, { reviewId: review.reviewId, theme })
      : api.miniapps.share(app.id, { reviewId: review.reviewId, ttl, theme })
    p.then(done, fail)
  }

  const keys = useRef({ onClose })
  keys.current = { onClose }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || menuOpen()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        keys.current.onClose()
      } else if (e.key === 'Tab') {
        const els = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(els.length, els.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          els[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    dialog.current?.focus()
  }, [])

  return (
    <div
      className="modal-backdrop export-backdrop"
      data-testid="miniapp-share-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal export-dialog miniapp-share-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="miniapp-share-title"
        aria-busy={phase === 'reviewing' || busy}
        data-testid="miniapp-share-dialog"
      >
        <h2 id="miniapp-share-title" className="modal-title">
          {resume ? 'Resume shared link' : 'Share app'}
        </h2>
        <p className="export-for" dir="auto">
          {app.title}
        </p>

        {phase === 'reviewing' && (
          <p className="clone-hint" data-testid="miniapp-share-reviewing" role="status">
            Checking the app for anything private before it is shared…
          </p>
        )}

        {phase === 'error' && (
          <p className="clone-error" role="alert" data-testid="miniapp-share-review-error">
            {error}
          </p>
        )}

        {phase === 'report' && view !== null && (
          <div className="miniapp-share-report" data-testid="miniapp-share-report">
            {view.aiFailed ? (
              <p className="clone-hint" data-testid="miniapp-share-ai-failed">
                {AI_FAILED_LINE}
              </p>
            ) : (
              <>
                <p className="miniapp-share-summary">{view.summary}</p>
                {view.exposes.length > 0 && (
                  <>
                    <h3 className="share-links-title">Anyone with the link can see</h3>
                    <ul className="miniapp-share-list" data-testid="miniapp-share-exposes">
                      {view.exposes.map((x, i) => (
                        <li key={i}>
                          <strong>{x.what}</strong>: {x.detail}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </>
            )}
            {view.liveLine !== null && <p className="clone-hint">{view.liveLine}</p>}
            {view.issues.length === 0 ? (
              <p className="clone-hint" data-testid="miniapp-share-no-issues">
                No security issues found.
              </p>
            ) : (
              <ul className="miniapp-share-issues" data-testid="miniapp-share-issues">
                {view.issues.map((i, n) => (
                  <li key={n} className={`miniapp-share-issue ${i.severity}`} data-testid="miniapp-share-issue">
                    <div className="miniapp-share-issue-head">
                      <span className={`miniapp-share-sev ${i.severity}`}>{i.severity}</span>
                      <strong>{i.title}</strong>
                      {i.source === 'scan' && <span className="miniapp-share-tag">Found by scan</span>}
                    </div>
                    <p>{i.detail}</p>
                    <p className="miniapp-share-fix">Fix: {i.fix}</p>
                  </li>
                ))}
              </ul>
            )}
            {view.hasHigh && (
              <label className="export-check">
                <input
                  type="checkbox"
                  data-testid="miniapp-share-ack"
                  checked={ack}
                  disabled={busy}
                  onChange={(e) => setAck(e.target.checked)}
                />
                I understand what this link exposes
              </label>
            )}
            {!resume && (
              <div className="export-check">
                <span>Expires after</span>
                <SearchSelect
                  aria-label="Expires after"
                  data-testid="miniapp-share-ttl"
                  value={ttl}
                  disabled={busy}
                  onChange={(v) => setTtl(v as ShareTtl)}
                >
                  {SHARE_TTLS.map((t) => (
                    <option key={t} value={t}>
                      {SHARE_TTL_LABEL[t]}
                    </option>
                  ))}
                </SearchSelect>
              </div>
            )}
            <p className="clone-hint">
              Anyone with the link can use the app, without signing in. It can't read your files or ask agents.
              {local ? ` ${LOCAL_LINK_NOTE}.` : ''}
            </p>
          </div>
        )}

        {error !== null && phase !== 'error' && (
          <p className="clone-error" role="alert" data-testid="miniapp-share-error">
            {error}
          </p>
        )}

        {!resume && <MiniAppShareLinks links={links} made={made} onError={setError} />}

        <div className="modal-buttons clone-buttons">
          {phase === 'report' && view !== null && view.issues.length > 0 && onAskFix !== null && (
            <button
              type="button"
              className="btn"
              data-testid="miniapp-share-fix"
              disabled={busy}
              onClick={() => {
                onAskFix(fixMessage(app.title, view.issues))
                onClose()
              }}
            >
              Ask agent to fix
            </button>
          )}
          {phase === 'error' && (
            <button type="button" className="btn" data-testid="miniapp-share-retry" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          )}
          <span className="modal-spacer" />
          <button type="button" className="btn" data-testid="miniapp-share-cancel" onClick={onClose}>
            Cancel
          </button>
          {phase === 'report' && view !== null && (
            <button
              type="button"
              className="btn primary"
              data-testid="miniapp-share-confirm"
              disabled={busy || !canShare(view, ack)}
              onClick={share}
            >
              {busy ? 'Creating…' : resume ? 'Resume anyway' : view.issues.length > 0 ? 'Share anyway' : 'Share'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
