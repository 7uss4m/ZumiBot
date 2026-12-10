import { useState } from 'react'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useInvites } from '../useInvites'
import { ConfirmDialog } from './ConfirmDialog'
import { InviteRow } from './InviteDialog'

/** Settings › Invites: every live invite on this server, with its scope, and Revoke all. Invites are made from a chat, room or agent menu. */
export function InvitesSettings() {
  const list = useInvites()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)

  const revoke = (ids: string[]): void => {
    setBusy(true)
    setError(null)
    // One at a time: each rewrites the invite file. A failure stops the run and says why; what was revoked stays revoked.
    void (async () => {
      try {
        for (const id of ids) await api.invites.revoke(id)
      } catch (e) {
        setError(errorMessage(e))
      } finally {
        setBusy(false)
      }
    })()
  }

  return (
    <div data-testid="settings-invites">
      <p className="set-intro">
        An invite is a link that lets one guest chat in a single chat or room, or with one agent, and reach nothing else. Make one from the
        chat, room or agent menu: Invite…
      </p>
      {error !== null && (
        <p className="set-note bad" role="alert" data-testid="invites-error">
          {error}
        </p>
      )}
      {list.length === 0 ? (
        <p className="set-hint" data-testid="invites-empty">
          No live invites.
        </p>
      ) : (
        <>
          <div className="set-card">
            <ul className="invite-rows invite-rows-settings">
              {list.map((i) => (
                <InviteRow key={i.id} invite={i} scope={i.title} busy={busy} onRevoke={() => revoke([i.id])} />
              ))}
            </ul>
          </div>
          <div className="set-actions">
            <button type="button" className="btn danger" data-testid="invites-revoke-all" disabled={busy} onClick={() => setConfirm(true)}>
              Revoke all
            </button>
          </div>
        </>
      )}
      {confirm && (
        <ConfirmDialog
          title="Revoke all invites?"
          message={`${list.length === 1 ? 'The 1 live invite stops' : `All ${list.length} live invites stop`} working now, and their guests are signed out.`}
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: 'Revoke all', value: 'revoke', danger: true }
          ]}
          onResolve={(value) => {
            setConfirm(false)
            if (value === 'revoke') revoke(list.map((i) => i.id))
          }}
        />
      )}
    </div>
  )
}
