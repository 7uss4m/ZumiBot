import { useEffect, useRef, useState } from 'react'
import type { RememberingView } from '@zumibot/shared/remembering'
import { api } from '../api'
import { errorMessage } from '../errors'
import { capText } from '../state/spendCapField'
import { budgetField, budgetLine, budgetText, heldLine, threadLine } from '../state/remembering'
import { useConnected } from '../useConnected'

/** "Remember loose ends": the switch, the weekly budget and the threads being remembered (docs/architecture/remembering.md). */
export function RememberingSettings({ onOpenChat }: { onOpenChat?: (chatId: string) => void }) {
  const [view, setView] = useState<RememberingView | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const connected = useConnected()

  const editedRef = useRef(false)
  const take = (v: RememberingView): void => {
    setView(v)
    setText((t) => budgetText(t, v.settings.weeklyBudgetUsd, editedRef.current))
  }
  // The server's push carries no text: any change (a finding, a forget, a switch from another tab) re-reads the view.
  useEffect(() => {
    if (!connected) return
    const load = (): void => void api.remembering.get().then(take, () => {})
    load()
    return api.remembering.onChanged(load)
  }, [connected])

  const save = (next: { enabled: boolean; weeklyBudgetUsd: number }): void => {
    setError(null)
    api.remembering.set(next).then(take, (e) => setError(errorMessage(e)))
  }
  const field = budgetField(text)
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const now = Date.now()

  return (
    <>
      <div className="set-card" data-testid="settings-remembering">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Remember loose ends</span>
            <span className="set-hint">
              Your agents quietly remember open questions from your chats and come back, rarely, when something new turns up. Uses a small
              weekly budget.
            </span>
            <span className="set-hint">Turn this on on one machine only: it is not synced.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="remembering-enabled"
            checked={view?.settings.enabled === true}
            disabled={view === null}
            onChange={(e) => view && save({ ...view.settings, enabled: e.target.checked })}
          />
        </label>
        {view && (
          <div className="set-block">
            <label className="set-label" htmlFor="remembering-budget">
              Weekly budget
            </label>
            <span className="spend-cap">
              <span className="spend-cap-row">
                <span className="spend-cap-prefix" aria-hidden="true">
                  $
                </span>
                <input
                  id="remembering-budget"
                  className="field spend-cap-field"
                  inputMode="decimal"
                  autoComplete="off"
                  value={text}
                  aria-invalid={field.error !== null}
                  data-testid="remembering-budget"
                  onBlur={() => {
                    // Leaving the field settles it on the saved amount.
                    editedRef.current = false
                    setText(capText(view.settings.weeklyBudgetUsd))
                  }}
                  onChange={(e) => {
                    editedRef.current = true
                    setText(e.target.value)
                    const next = budgetField(e.target.value)
                    if (next.value !== null && next.value !== view.settings.weeklyBudgetUsd) {
                      save({ ...view.settings, weeklyBudgetUsd: next.value })
                    }
                  }}
                />
              </span>
              {field.error && (
                <span className="spend-cap-error" role="alert">
                  {field.error}
                </span>
              )}
            </span>
            <p className="set-hint" data-testid="remembering-spent">
              {budgetLine(view.spentUsd, view.settings.weeklyBudgetUsd)}
            </p>
            {heldLine(view.held) && (
              <p className="set-hint" data-testid="remembering-held">
                {heldLine(view.held)}
              </p>
            )}
            {error && (
              <p className="set-note bad" role="alert" data-testid="remembering-error">
                {error}
              </p>
            )}
          </div>
        )}
        {view?.threads.map((t) => {
          const line = threadLine(t, now, tz)
          return (
            <div key={t.routineId} className="set-row" data-testid="remembering-thread">
              <span className="set-text">
                <span className="set-label">{line.title}</span>
                <span className="set-hint">
                  {t.chatTitle && onOpenChat ? (
                    <button type="button" className="set-link" data-testid="remembering-chat" onClick={() => onOpenChat(t.chatId)}>
                      {t.chatTitle}
                    </button>
                  ) : (
                    t.chatTitle
                  )}
                  {t.chatTitle ? ' · ' : ''}
                  {line.meta}
                </span>
              </span>
              <button
                type="button"
                className="btn small"
                data-testid="remembering-forget"
                onClick={() => {
                  setError(null)
                  api.remembering.forget(t.routineId).then(take, (e) => setError(errorMessage(e)))
                }}
              >
                Forget
              </button>
            </div>
          )
        })}
      </div>
    </>
  )
}
