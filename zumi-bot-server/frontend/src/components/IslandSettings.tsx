import { useEffect, useState } from 'react'
import { ISLAND_AGENTS_MAX, type IslandSettings as IslandPrefs } from '@zumibot/shared/island'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { livePicks, movePick, pickRows, togglePick } from '../state/islandSettings'

/** Island dock position, picked agents, and Start at login. Voice shortcut & wake word live in Settings › Voice. */
export function IslandSettings({ agents }: { agents: AgentSummary[] }) {
  const island = api.desktop?.island
  const [saved, setSaved] = useState<IslandPrefs | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    island?.get().then(setSaved, (e) => setError(errorMessage(e)))
  }, [island])

  useEffect(() => {
    if (!island) return
    const reread = () => void island.get().then(setSaved, () => {})
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [island])

  if (!island) return null

  const apply = async (patch: Partial<IslandPrefs>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await island.set(patch)
      setSaved(next)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const picks = livePicks(saved?.agents ?? [], agents)
  const locked = saved === null || busy

  return (
    <div data-testid="settings-island">
      <p className="set-intro">
        A small strip on your screen shows the agents you pick and opens a compact chat or live voice popup. Voice shortcut and wake word
        settings live in <strong>Settings › Voice</strong>.
      </p>

      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Start at login</span>
            <span className="set-hint">ZumiBot opens in the tray when you sign in, without a window.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="island-start-at-login"
            checked={saved?.startAtLogin === true}
            disabled={locked}
            onChange={(e) => void apply({ startAtLogin: e.target.checked })}
          />
        </label>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Dock position</span>
            <span className="set-hint">Pin the Dynamic Island vertically on the right edge or horizontally at the top center.</span>
          </span>
          <span className="set-actions">
            <button
              type="button"
              className={`btn small${(saved?.dock ?? 'right') === 'right' ? ' primary' : ''}`}
              disabled={locked}
              onClick={() => void apply({ dock: 'right' })}
            >
              Right edge
            </button>
            <button
              type="button"
              className={`btn small${saved?.dock === 'top' ? ' primary' : ''}`}
              disabled={locked}
              onClick={() => void apply({ dock: 'top' })}
            >
              Top center
            </button>
          </span>
        </div>
        {saved?.dock === 'top' && saved.centred !== undefined && (
          <div className="set-row">
            <span className="set-text">
              <span className="set-label">Position on the top edge</span>
              <span className="set-hint">
                {saved.centred
                  ? 'Centred. Drag the island to move it; it snaps back when dragged near the centre. On KDE it hides to a thin bar over maximized apps.'
                  : 'Moved off centre by a drag. On KDE it hides to a thin bar over maximized apps.'}
              </span>
            </span>
            <span className="set-actions">
              <button
                type="button"
                className="btn small"
                data-testid="island-centre"
                disabled={locked || saved.centred}
                onClick={() => void apply({ centre: true })}
              >
                Centre
              </button>
            </span>
          </div>
        )}
      </div>

      <h2 className="set-group">Agents on the island</h2>
      <div className="set-card" role="group" aria-label="Agents on the island">
        {saved !== null && agents.length === 0 && <p className="set-block set-hint">There are no agents to pick yet.</p>}
        {saved !== null &&
          pickRows(picks, agents).map((row) => {
            const name = row.agent.name
            return (
              <div key={name} className="set-row" data-testid="island-pick" data-agent-name={name}>
                <label className="island-pick-label">
                  <input
                    type="checkbox"
                    checked={row.picked}
                    disabled={locked || row.disabled}
                    onChange={() => void apply({ agents: togglePick(picks, name) })}
                  />
                  <span className="set-text">
                    <span className="set-label">{displayName(name)}</span>
                    {!row.picked && row.agent.error !== null && <span className="set-hint">Can’t be added: its file has a problem.</span>}
                  </span>
                </label>
                {row.picked && row.index !== null && (
                  <span className="set-actions">
                    <button
                      type="button"
                      className="btn small"
                      aria-label={`Move ${displayName(name)} up`}
                      disabled={locked || row.index === 0}
                      onClick={() => void apply({ agents: movePick(picks, name, -1) })}
                    >
                      Move up
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      aria-label={`Move ${displayName(name)} down`}
                      disabled={locked || row.index === picks.length - 1}
                      onClick={() => void apply({ agents: movePick(picks, name, 1) })}
                    >
                      Move down
                    </button>
                  </span>
                )}
              </div>
            )
          })}
      </div>
      <p className="set-foot" data-testid="island-hint">
        {picks.length === 0 ? 'With none picked there is no island.' : `Up to ${ISLAND_AGENTS_MAX} agents, in this order from the top.`}
      </p>
      {error && (
        <p className="set-note bad" role="alert" data-testid="island-error">
          {error}
        </p>
      )}
    </div>
  )
}
