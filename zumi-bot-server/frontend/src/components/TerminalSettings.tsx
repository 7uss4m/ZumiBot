import { useState } from 'react'
import { useConnected } from '../useConnected'
import { useTerminalAvailability } from '../useTerminals'

/**
 * Settings → General → Terminal: the per-machine switch for shells in chats and rooms. Where the server cannot run them (no pty
 * module for this machine) the switch is gone and the reason shows instead.
 */
export function TerminalSettings() {
  const connected = useConnected()
  const { availability, setEnabled } = useTerminalAvailability(connected)
  const [failed, setFailed] = useState(false)
  // The value the click asked for, until the server answers.
  const [pending, setPending] = useState<boolean | null>(null)
  if (availability === null) return null
  const toggle = (on: boolean): void => {
    setPending(on)
    setFailed(false)
    setEnabled(on).then(
      () => setPending(null),
      () => {
        setPending(null)
        setFailed(true)
      }
    )
  }
  return (
    <>
      <h2 className="set-group">Terminal</h2>
      <div className="set-card" data-testid="settings-terminal">
        {availability.available ? (
          <label className="set-row">
            <span className="set-text">
              <span className="set-label">Terminal in chats and rooms</span>
              <span className="set-hint">
                A full shell as the server&apos;s user, the same access agents have. Anyone who can sign in can use it. Turning it off ends
                every running shell.
              </span>
              {failed && (
                <span className="set-hint" role="alert" data-testid="terminal-switch-error">
                  Couldn&apos;t change it. Try again.
                </span>
              )}
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              data-testid="terminal-switch"
              checked={pending ?? availability.enabled}
              disabled={!connected || pending !== null}
              onChange={(e) => toggle(e.target.checked)}
            />
          </label>
        ) : (
          <div className="set-row" data-testid="terminal-unavailable">
            <span className="set-text">
              <span className="set-label">Terminal in chats and rooms</span>
              <span className="set-hint terminal-settings-reason">{availability.reason ?? 'Not available on this server.'}</span>
            </span>
          </div>
        )}
      </div>
    </>
  )
}
