import { useEffect, useState } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { api } from '../api'
import { errorMessage } from '../errors'
import { chosenSuggestions, dismissSuggestions, notDismissed, suggestHead, times, type SuggestRow } from '../state/ruleSuggest'
import { PrefixInput } from './PrefixInput'

interface Props {
  agent: string
  command: string
  /** Called once the rules are stored: the card then allows this call once, since the rule reaches the agent's next turn. */
  onAllowed: () => void
}

/** "You approved npm test 12 times for Tester. Always allow?" inside a pending Bash approval card. Draws nothing until the
 *  server finds a prefix the user approved often enough (approvals:suggest). */
export function RuleSuggestion({ agent, command, onAllowed }: Props) {
  const [rows, setRows] = useState<SuggestRow[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    api.approvals.suggest(agent, command).then(
      (list) => alive && setRows(notDismissed(agent, list).map((s) => ({ ...s, ticked: true }))),
      () => {} // a hint only: the card's own buttons still work
    )
    return () => {
      alive = false
    }
  }, [agent, command])

  if (rows.length === 0) return null
  const label = displayName(agent) || 'this agent'
  const { prefixes, rules, errors } = chosenSuggestions(rows, command)
  const canSubmit = !busy && prefixes.length > 0 && errors.every((e) => e === null)
  const edit = (i: number, patch: Partial<SuggestRow>) => setRows((p) => p.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const submit = async (): Promise<void> => {
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    try {
      // One at a time: addCli checks and stores each; a failure leaves the call unanswered so the user can still choose.
      for (const p of prefixes) await api.approvals.addCli(agent, 'prefix', p)
      onAllowed()
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  const notNow = (): void => {
    dismissSuggestions(
      agent,
      rows.map((r) => r.prefix)
    )
    setRows([])
  }

  return (
    <div className="rule-suggest" data-testid="rule-suggest">
      <div className="rule-suggest-head">{suggestHead(rows, label)}</div>
      <ul className="allow-parts">
        {rows.map((r, i) => (
          <li key={r.part} className="allow-part" data-testid="rule-suggest-row" data-prefix={r.prefix}>
            {rows.length > 1 && (
              <label className="allow-part-tick">
                <input
                  type="checkbox"
                  checked={r.ticked}
                  disabled={busy}
                  aria-label={`Always allow commands starting with ${r.prefix}`}
                  onChange={(e) => edit(i, { ticked: e.target.checked })}
                />
              </label>
            )}
            <PrefixInput
              value={r.prefix}
              part={r.part}
              disabled={busy || !r.ticked}
              invalid={errors[i] !== null}
              onChange={(prefix) => edit(i, { prefix })}
            />
            {rows.length > 1 && <span className="hint">approved {times(r.count)}</span>}
            {errors[i] !== null && (
              <div className="field-error" role="alert">
                {errors[i]}
              </div>
            )}
          </li>
        ))}
      </ul>
      {rules.length > 0 && (
        <div className="hint" data-testid="rule-suggest-rules">
          Rule{rules.length > 1 ? 's' : ''}:{' '}
          {rules.map((r, i) => (
            <span key={r}>
              {i > 0 && ', '}
              <code>{r}</code>
            </span>
          ))}{' '}
          · from the next reply on
        </div>
      )}
      {error !== null && (
        <div className="field-error" role="alert" data-testid="rule-suggest-error">
          {error}
        </div>
      )}
      <div className="approval-actions">
        <button type="button" className="btn" data-testid="rule-suggest-allow" disabled={!canSubmit} onClick={() => void submit()}>
          Always allow and run
        </button>
        <button type="button" className="btn ghost small" data-testid="rule-suggest-dismiss" disabled={busy} onClick={notNow}>
          Not now
        </button>
      </div>
    </div>
  )
}
