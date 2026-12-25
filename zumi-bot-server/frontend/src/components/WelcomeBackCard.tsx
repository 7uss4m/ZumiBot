import { useEffect, useState } from 'react'
import { usd, type WelcomeDigest, type WelcomeLine, type WelcomeSection, type WelcomeTarget } from '@zumibot/shared/welcomeBack'
import { awayLine, digestKey, lineTime, welcomeCount } from '../state/welcomeBack'

interface Props {
  digest: WelcomeDigest
  onOpen(target: WelcomeTarget): void
  onDismiss(): void
}

/**
 * After hours away, one card over the current view of what every agent did (docs/architecture/welcome-back.md). A line
 * opens its chat, card, report or run and folds the card into a pill, so the rest stays one click away; Dismiss drops
 * it on every tab.
 */
export function WelcomeBackCard({ digest, onOpen, onDismiss }: Props) {
  const key = digestKey(digest)
  const [foldedFor, setFoldedFor] = useState<string | null>(null)
  const folded = foldedFor === key

  useEffect(() => {
    if (folded) return
    // Captured and marked handled, so the Esc that folds the card does not also close what it sits on.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setFoldedFor(key)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [folded, key])

  if (folded) {
    const n = welcomeCount(digest)
    return (
      <div className="welcome-pill" data-testid="welcome-pill">
        <button type="button" className="welcome-pill-open" onClick={() => setFoldedFor(null)}>
          Welcome back{n > 0 ? ` · ${n}` : ''}
        </button>
        <button type="button" className="welcome-pill-close" aria-label="Dismiss the welcome back card" onClick={onDismiss}>
          ×
        </button>
      </div>
    )
  }

  const open = (t: WelcomeTarget): void => {
    setFoldedFor(key)
    onOpen(t)
  }

  return (
    <div className="modal-backdrop welcome-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setFoldedFor(key)}>
      <div className="modal welcome-card" role="dialog" aria-modal="true" aria-labelledby="welcome-title" data-testid="welcome-card">
        <h2 id="welcome-title" className="modal-title">
          Welcome back
        </h2>
        <p className="welcome-away">{awayLine(digest)}</p>
        <Section title="Waiting on you" testId="welcome-waiting" section={digest.waiting} until={digest.until} onOpen={open} />
        <Section title="Shipped" testId="welcome-shipped" section={digest.shipped} until={digest.until} onOpen={open} />
        <Section title="Failed" testId="welcome-failed" section={digest.failed} until={digest.until} onOpen={open} tone="bad" />
        <section className="welcome-section" data-testid="welcome-cost">
          <h3 className="welcome-head">Cost</h3>
          <p className="welcome-cost">
            <strong>{usd(digest.cost.totalUsd)}</strong>
            {digest.cost.agents.map((a) => (
              <span key={a.label} className="welcome-cost-agent">
                {a.label} {usd(a.usd)}
              </span>
            ))}
          </p>
        </section>
        <div className="modal-buttons">
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={() => setFoldedFor(key)}>
            Later
          </button>
          <button type="button" className="btn primary" autoFocus onClick={onDismiss} data-testid="welcome-dismiss">
            Dismiss
          </button>
        </div>
      </div>
    </div>
  )
}

function Section(p: {
  title: string
  testId: string
  section: WelcomeSection
  until: number
  tone?: 'bad'
  onOpen(t: WelcomeTarget): void
}) {
  const { lines, more } = p.section
  if (lines.length === 0) return null
  return (
    <section className={`welcome-section${p.tone ? ` ${p.tone}` : ''}`} data-testid={p.testId}>
      <h3 className="welcome-head">
        {p.title} <span className="welcome-count">{lines.length + more}</span>
      </h3>
      <ul className="welcome-lines">
        {lines.map((l, n) => (
          <li key={n}>
            <Line line={l} until={p.until} onOpen={p.onOpen} />
          </li>
        ))}
      </ul>
      {more > 0 && <p className="welcome-more">and {more} more</p>}
    </section>
  )
}

function Line({ line, until, onOpen }: { line: WelcomeLine; until: number; onOpen(t: WelcomeTarget): void }) {
  return (
    <button type="button" className="welcome-line" onClick={() => onOpen(line.target)}>
      <span className="welcome-text">{line.text}</span>
      {line.who && <span className="welcome-who">{line.who}</span>}
      {line.tag && <span className="welcome-tag">{line.tag}</span>}
      <span className="welcome-time">{lineTime(line.at, until)}</span>
    </button>
  )
}
