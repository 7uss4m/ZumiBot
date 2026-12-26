import { useState } from 'react'
import { api } from '../api'
import { errorMessage } from '../errors'
import { quickPrefixLabel } from '../state/ruleSuggest'

interface Props {
  agent: string
  /** quickPrefixes of the card's command: never empty here. */
  prefixes: readonly string[]
  /** Called once every rule is stored: the card then allows this call once. */
  onAllowed: () => void
}

/** "Allow git status:* for this agent" in a pending Bash card's buttons: stores Bash(<prefix>:*) rules for the agent
 *  (approvals:addCli), then allows this call, so commands starting the same way stop asking. */
export function QuickPrefixAllow({ agent, prefixes, onAllowed }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const allow = async (): Promise<void> => {
    if (busy) return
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

  return (
    <>
      <button
        type="button"
        className="btn"
        data-testid="approval-allow-prefix"
        data-prefixes={prefixes.join('\n')}
        data-tip={`Stores ${prefixes.map((p) => `Bash(${p}:*)`).join(', ')} for this agent`}
        disabled={busy}
        onClick={() => void allow()}
      >
        {quickPrefixLabel(prefixes)}
      </button>
      {error !== null && (
        <div className="field-error" role="alert" data-testid="approval-allow-prefix-error">
          {error}
        </div>
      )}
    </>
  )
}
