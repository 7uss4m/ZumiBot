import { useCallback, useEffect, useRef, useState } from 'react'
import { goalLabel, type ChatGoal } from '@zumibot/shared/reachGoal'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'

/**
 * The chat's `/reach-goal` goal in the pickers row (docs/architecture/reach-goal.md): what the agent is working toward,
 * which try it is on, and once it ends, how. Its menu shows the goal and what is left, with Stop (working) or Dismiss.
 */
export function GoalChip({ chatId, goal, disabled }: { chatId: string; goal: ChatGoal | undefined; disabled: boolean }) {
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const close = useCallback(() => {
    setPos(null)
    setError(null)
  }, [])
  const popRef = useRef<HTMLDivElement>(null)
  useDismiss(pos !== null, close, popRef)
  useFitInViewport(popRef, pos)

  // Esc closes only this menu: heard first (window, capture) and stopped, as WatchChip does.
  useEffect(() => {
    if (pos === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pos, close])

  if (!goal) return null
  const label = goalLabel(goal)
  const working = goal.status === 'working'
  const stop = (): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    api.chats.stopGoal(chatId).then(
      () => {
        setBusy(false)
        close()
      },
      (e) => {
        setBusy(false)
        setError(errorMessage(e))
      }
    )
  }

  return (
    <>
      <button
        type="button"
        className={`picker set goal-chip${pos ? ' open' : ''}`}
        data-testid="goal-chip"
        data-tone={label.tone}
        aria-haspopup="dialog"
        aria-expanded={pos !== null}
        data-tip={goal.text}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (pos) return close()
          const r = e.currentTarget.getBoundingClientRect()
          setPos({ left: r.left, bottom: window.innerHeight - r.top + 4 })
        }}
      >
        <span className="check-dot" aria-hidden="true" />
        <span className="picker-text">{label.text}</span>
      </button>
      {pos && (
        <div
          ref={popRef}
          className="menu check-menu"
          role="dialog"
          aria-label="Goal"
          data-testid="goal-menu"
          style={{ left: pos.left, bottom: pos.bottom }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-label">Goal</div>
          <p className="goal-text" data-testid="goal-text">
            {goal.text}
          </p>
          <p className="check-help">
            {working
              ? `The agent keeps going until it says the goal is reached, up to ${goal.max} tries.`
              : goal.status === 'reached'
                ? `The agent reached it in ${goal.tries} ${goal.tries === 1 ? 'try' : 'tries'}.`
                : goal.status === 'gaveUp'
                  ? `The agent tried ${goal.max} times. Tell it what to do next, or send /reach-goal again.`
                  : 'Stopped. Send /reach-goal again to start over.'}
          </p>
          {goal.left && goal.status !== 'reached' && (
            <p className="check-help" data-testid="goal-left">
              Still left: {goal.left}
            </p>
          )}
          <div className="check-actions">
            <button
              type="button"
              className={working ? 'btn small' : 'btn small primary'}
              data-testid={working ? 'goal-stop' : 'goal-dismiss'}
              disabled={busy || disabled}
              onClick={stop}
            >
              {working ? 'Stop' : 'Dismiss'}
            </button>
          </div>
          {error && (
            <div className="check-error" role="alert">
              {error}
            </div>
          )}
        </div>
      )}
    </>
  )
}
