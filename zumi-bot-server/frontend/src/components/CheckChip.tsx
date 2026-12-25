import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import {
  CHECK_ROUNDS_DEFAULT,
  CHECK_ROUNDS_MAX,
  CHECK_ROUNDS_MIN,
  checkError,
  checkLabel,
  type ChatCheck,
  type ChatCheckState
} from '@zumibot/shared/chatCheck'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { RunLinkContext } from './runLink'

/**
 * The chat's check command in the pickers row (docs/architecture/chat-check.md): after each turn the server runs it, and
 * a failure goes back to the agent, up to N rounds. The chip shows where the loop stands; its menu changes or clears it.
 * Only on a chat that has a check (Autopilot sets one): a goal of the user's own is `/reach-goal`.
 */
export function CheckChip({
  chatId,
  check,
  state,
  disabled
}: {
  chatId: string
  check: ChatCheck | undefined
  state: ChatCheckState | undefined
  disabled: boolean
}) {
  const runLink = useContext(RunLinkContext)
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const [command, setCommand] = useState('')
  const [rounds, setRounds] = useState(String(CHECK_ROUNDS_DEFAULT))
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

  if (!check) return null
  const label = checkLabel(check, state)
  const save = (next: ChatCheck | null): void => {
    if (busy) return
    if (next) {
      const bad = checkError(next)
      if (bad) return setError(bad)
    }
    setBusy(true)
    setError(null)
    api.chats.setCheck(chatId, next).then(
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
  const draft = (): ChatCheck => ({ command: command.trim(), rounds: Number(rounds) })

  return (
    <>
      <button
        type="button"
        className={`picker set check-chip${pos ? ' open' : ''}`}
        data-testid="check-chip"
        data-tone={label.tone}
        aria-haspopup="dialog"
        aria-expanded={pos !== null}
        disabled={disabled}
        data-tip={`Runs ${check.command} after each turn`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (pos) return close()
          setCommand(check.command)
          setRounds(String(check.rounds))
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
          aria-label="Check command"
          data-testid="check-menu"
          style={{ left: pos.left, bottom: pos.bottom }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-label">Check after each turn</div>
          <p className="check-help">
            Runs in the chat's folder after every reply. When it fails, the output goes back to the agent, up to the rounds below, until it
            passes. Your next message starts the count again.
          </p>
          <form
            className="check-form"
            onSubmit={(e) => {
              e.preventDefault()
              save(draft())
            }}
          >
            <input
              className="check-command"
              data-testid="check-command"
              aria-label="Command"
              placeholder="npm test"
              spellCheck={false}
              autoFocus
              value={command}
              onChange={(e) => setCommand(e.target.value)}
            />
            <label className="check-rounds">
              Rounds
              <input
                type="number"
                data-testid="check-rounds"
                min={CHECK_ROUNDS_MIN}
                max={CHECK_ROUNDS_MAX}
                value={rounds}
                onChange={(e) => setRounds(e.target.value)}
              />
            </label>
            <div className="check-actions">
              <button type="button" className="btn small" data-testid="check-remove" disabled={busy} onClick={() => save(null)}>
                Remove
              </button>
              {state?.processId && runLink && (
                <button
                  type="button"
                  className="btn small"
                  data-testid="check-log"
                  onClick={() => {
                    runLink.open(chatId, state.processId!)
                    close()
                  }}
                >
                  Last log
                </button>
              )}
              <button type="submit" className="btn small primary" data-testid="check-save" disabled={busy || command.trim() === ''}>
                Save
              </button>
            </div>
          </form>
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
