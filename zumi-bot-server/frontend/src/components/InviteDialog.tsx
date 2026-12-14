import { useEffect, useRef, useState } from 'react'
import type { InviteScope, InviteView } from '@zumibot/shared/invite'
import { expiresIn, SHARE_TTL_LABEL, SHARE_TTLS, type ShareTtl } from '@zumibot/shared/share'
import type { ServerMode } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { nextTrapIndex } from '../net/folderPicker'
import { dialogDismissible, inviteForm, invitesFor, LOCAL_MODE_TEXT, spentLabel } from '../state/invites'
import { useInvites } from '../useInvites'

interface Props {
  scope: InviteScope
  /** What the scope is called: the chat's or room's title, or the agent's name. */
  title: string
  onClose: () => void
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled)'

/** One live invite: who, when it ends, what it has spent, and Revoke. Shared by the dialog and Settings. */
export function InviteRow({ invite, scope, onRevoke, busy }: { invite: InviteView; scope?: string; onRevoke: () => void; busy: boolean }) {
  return (
    <li className="invite-row" data-testid="invite-row">
      <span className="invite-guest" dir="auto">
        {invite.guestName}
      </span>
      <button type="button" className="btn danger" data-testid="invite-revoke" disabled={busy} onClick={onRevoke}>
        Revoke
      </button>
      <span className="invite-meta">
        {scope !== undefined && (
          <>
            <span dir="auto">{scope}</span> ·{' '}
          </>
        )}
        {expiresIn(invite.expiresAt, Date.now())} · {spentLabel(invite)}
        {invite.allowPlans ? ' · can approve plans' : ''}
      </span>
    </li>
  )
}

/** Invite…: a link that lets one guest chat in this chat, room or agent and reach nothing else. */
export function InviteDialog({ scope, title, onClose }: Props) {
  const [mode, setMode] = useState<ServerMode | null | 'unknown'>(null)
  const [name, setName] = useState('')
  const [ttl, setTtl] = useState<ShareTtl>('7d')
  const [cap, setCap] = useState('5')
  const [allowPlans, setAllowPlans] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [made, setMade] = useState<string | null>(null) // the link just created, kept only here
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)
  const live = invitesFor(useInvites(), scope)

  // The mode decides whether the form shows at all. A failed read shows the form: the create call says the same itself.
  useEffect(() => {
    let on = true
    api.session.mode().then(
      (m) => on && setMode(m),
      () => on && setMode('unknown')
    )
    return () => {
      on = false
    }
  }, [])

  const create = (): void => {
    if (busy) return
    const r = inviteForm({ scope, name, ttl, cap, allowPlans })
    if (!r.ok) {
      setError(r.error)
      return
    }
    setBusy(true)
    setError(null)
    api.invites.create(r.value).then(
      (res) => {
        setBusy(false)
        // No automatic copy: a clipboard write the user did not ask for may replace what they hold. Copy is a button below.
        setMade(res.url)
        setCopied(false)
      },
      (e: unknown) => {
        setBusy(false)
        setError(errorMessage(e))
      }
    )
  }

  const copy = (): void => {
    if (made === null) return
    navigator.clipboard.writeText(made).then(
      () => setCopied(true),
      () => setError('Could not copy. Select the link and copy it.')
    )
  }

  const revoke = (id: string): void => {
    setError(null)
    setBusy(true)
    api.invites.revoke(id).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false)
        setError(errorMessage(e))
      }
    )
  }

  const again = (): void => {
    setMade(null)
    setName('')
    setCopied(false)
    setError(null)
  }

  // While the one-time link shows, only the Close button ends the dialog: Esc or a click outside would lose a link that is never shown again.
  const keys = useRef({ onClose, linkShown: false })
  keys.current = { onClose, linkShown: !dialogDismissible(made) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (!keys.current.linkShown) keys.current.onClose()
      } else if (e.key === 'Tab') {
        const els = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(els.length, els.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          els[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (mode === null) return
    dialog.current?.querySelector<HTMLElement>('[data-testid="invite-name"], [data-testid="invite-cancel"]')?.focus()
  }, [mode])

  const local = mode === 'local'
  const form = mode !== null && !local && made === null

  return (
    <div
      className="modal-backdrop export-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && dialogDismissible(made) && onClose()}
    >
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal export-dialog invite-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        aria-busy={busy}
        data-testid="invite-dialog"
      >
        <h2 id="invite-title" className="modal-title">
          Invite
        </h2>
        <p className="export-for" dir="auto">
          {title}
        </p>

        {local && (
          <p className="clone-hint" data-testid="invite-local">
            {LOCAL_MODE_TEXT}
          </p>
        )}

        {form && (
          <form
            className="invite-form"
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <label className="invite-field">
              Guest name
              <input
                type="text"
                className="field"
                data-testid="invite-name"
                value={name}
                autoComplete="off"
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="invite-field">
              Expires after
              <select
                className="field"
                data-testid="invite-ttl"
                value={ttl}
                disabled={busy}
                onChange={(e) => setTtl(e.target.value as ShareTtl)}
              >
                {SHARE_TTLS.map((t) => (
                  <option key={t} value={t}>
                    {SHARE_TTL_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="invite-field">
              Spend cap (USD)
              <input
                type="text"
                inputMode="decimal"
                className="field"
                data-testid="invite-cap"
                value={cap}
                autoComplete="off"
                disabled={busy}
                onChange={(e) => setCap(e.target.value)}
              />
            </label>
            <label className="export-check">
              <input
                type="checkbox"
                data-testid="invite-plans"
                checked={allowPlans}
                disabled={busy}
                onChange={(e) => setAllowPlans(e.target.checked)}
              />
              Let the guest approve plans
            </label>
            <p className="clone-hint">
              Tool approvals come to you. Steps you already set to &quot;always allow&quot; for this agent run without asking.
            </p>
          </form>
        )}

        {made !== null && (
          <div className="invite-made" data-testid="invite-made">
            <div className="invite-url-row">
              <input
                readOnly
                className="field share-link-url"
                value={made}
                aria-label="Invite link"
                data-testid="invite-url"
                onFocus={(e) => e.target.select()}
              />
              <button type="button" className="btn" data-testid="invite-copy" onClick={copy}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="clone-hint">This link is shown once.</p>
          </div>
        )}

        {live.length > 0 && (
          <div className="share-links" data-testid="invite-list">
            <h3 className="share-links-title">Live invites</h3>
            <ul className="invite-rows">
              {live.map((i) => (
                <InviteRow key={i.id} invite={i} busy={busy} onRevoke={() => revoke(i.id)} />
              ))}
            </ul>
          </div>
        )}

        {error !== null && (
          <p className="clone-error" role="alert" data-testid="invite-error">
            {error}
          </p>
        )}

        <div className="modal-buttons clone-buttons">
          <span className="modal-spacer" />
          <button type="button" className="btn" data-testid="invite-cancel" onClick={onClose}>
            {made !== null ? 'Done' : local ? 'Close' : 'Cancel'}
          </button>
          {made !== null && (
            <button type="button" className="btn" data-testid="invite-again" onClick={again}>
              Invite someone else
            </button>
          )}
          {form && (
            <button type="button" className="btn primary" data-testid="invite-create" disabled={busy} onClick={create}>
              {busy ? 'Creating…' : 'Create invite'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
