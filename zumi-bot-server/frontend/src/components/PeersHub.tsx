import { useState } from 'react'
import { api } from '../api'
import { HUB_MODULES_DEFAULT, type HubModules } from '@zumibot/shared/hub'
import type { PeersView } from '@zumibot/shared/peers'
import { HUB_MODULE_ROWS, hubCandidates, hubStateText } from '../state/peersForm'

/**
 * Settings › Peers › Primary peer (hub): which paired server, marked mine, holds this server's board, routines, workflows, apps and Night Shift, and which parts.
 * None keeps everything here. The server asks the hub before it saves, so a pick that cannot work says why and changes
 * nothing. See docs/architecture/hub.md.
 */
export function PeersHub({ view, busy, act }: { view: PeersView; busy: boolean; act(fn: () => Promise<PeersView>): Promise<void> }) {
  const hub = view.hub
  const candidates = hubCandidates(view)
  const [modules, setModules] = useState<HubModules>(() => hub?.modules ?? { ...HUB_MODULES_DEFAULT })
  if (!hub) return null
  const current = hub.peerId ?? ''
  const label = hub.label ?? 'the hub'
  const note = hub.peerId ? hubStateText(hub.state, label) : ''
  const pick = (id: string): void => {
    void act(() => api.peers.setHub(id === '' ? null : id, id === '' ? modules : { ...modules, board: true }))
  }
  const toggle = (key: keyof HubModules, on: boolean): void => {
    // From what the server saved: it switches off a part the hub doesn't serve.
    const next = { ...hub.modules, [key]: on }
    setModules(next)
    if (hub.peerId) void act(() => api.peers.setHub(hub.peerId, next))
  }
  return (
    <>
      <h2 className="set-group">Primary peer (hub)</h2>
      <div className="set-card" data-testid="peers-hub">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Hub</span>
            <span className="set-hint">
              One of your own servers that holds the board, routines, workflows, apps and Night Shift for this one, so both show the same.
              None keeps them here.
            </span>
          </span>
          <select
            className="field"
            data-testid="peers-hub-select"
            aria-label="Hub"
            value={current}
            disabled={busy}
            onChange={(e) => pick(e.target.value)}
          >
            <option value="">None</option>
            {candidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {candidates.length === 0 && (
          <p className="set-block set-hint" data-testid="peers-hub-none">
            Add a server below and mark it as yours to use it as the hub.
          </p>
        )}
        {hub.peerId && (
          <div className="set-block">
            {HUB_MODULE_ROWS.map((m) => (
              <label key={m.key} className="set-follow" data-tip={m.ready ? undefined : 'Not served by the hub yet: stays on this server'}>
                <input
                  type="checkbox"
                  data-testid={`peers-hub-${m.key}`}
                  checked={m.ready && hub.modules[m.key]}
                  disabled={busy || !m.ready}
                  onChange={(e) => toggle(m.key, e.target.checked)}
                />
                {m.label}
                {!m.ready && <span className="set-hint"> (later)</span>}
              </label>
            ))}
            {hub.you && (
              <p className="set-hint" data-testid="peers-hub-you">
                {label} calls this server <b>{hub.you}</b>: your agents here show there as <code>name@{hub.you}</code>.
              </p>
            )}
            {note !== '' && (
              <p className="set-note bad" role="status" data-testid="peers-hub-state">
                {note}
              </p>
            )}
          </div>
        )}
      </div>
    </>
  )
}
