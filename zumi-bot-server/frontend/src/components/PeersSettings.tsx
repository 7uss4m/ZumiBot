import { useCallback, useEffect, useRef, useState } from 'react'
import { displayName } from '@zumibot/shared/agentName'
import {
  PEER_CAPS,
  type PeerInboundPatch,
  type PeerInboundView,
  type PeerOutboundPatch,
  type PeerOutboundView,
  type PeersView
} from '@zumibot/shared/peers'
import type { AgentSummary } from '@zumibot/shared/types'
import { api } from '../api'
import { PeersHub } from './PeersHub'
import { errorMessage } from '../errors'
import {
  exposableAgents,
  hostOf,
  inviteExpiresText,
  labelError,
  labelFromCode,
  lastUsedText,
  outboundStateText,
  parseDailyCap
} from '../state/peersForm'
import { isNotConnected } from '../state/resync'
import { useConnected } from '../useConnected'
import { Switch } from './AgentLoadout'
import { ConfirmDialog } from './ConfirmDialog'

const HEADER = 'Agents on paired servers can ask each other’s agents. Pair only servers you trust.'
const LOCAL_LINE = 'Only a server reached over the network (VPS mode) can be asked.'
// Inbound and outbound "mine" mean different things: what that server may see of here, and what this server sends there.
const MINE_OUT_HINT = 'Mark it only if it is yours: this server tells it which chat asked, and asks show a link to the chat there.'
const MINE_HINT =
  'Mark it only if it is yours: a server that is yours may see which chat asked and gets its replies without waiting for you.'
const TELEPORT_IN_HINT =
  'Only for a server that is yours. It may put chats with their files here, where agents then run them, and collect them again.'
const TELEPORT_OUT_HINT =
  'Only for a server that is yours. A chat you choose to move there on that server is collected here. Chats you sent there can always come back.'
// A pending code is polled for: the other server's Add lands here without any push of ours.
const POLL_MS = 5000

type Confirm = { kind: 'inbound' | 'outbound'; id: string; label: string }

/** A checkbox list of the agents one server may be asked; it only offers names the server also accepts. */
function AgentChecks({
  names,
  on,
  disabled,
  onChange,
  testId
}: {
  names: string[]
  on: readonly string[]
  disabled: boolean
  onChange: (next: string[]) => void
  testId: string
}) {
  if (names.length === 0) return <p className="set-hint">No agent can be offered yet.</p>
  return (
    <div className="peer-agents" data-testid={testId}>
      {names.map((n) => (
        <label key={n} className="peer-agent">
          <input
            type="checkbox"
            checked={on.includes(n)}
            disabled={disabled}
            data-agent={n}
            onChange={(e) => onChange(e.target.checked ? [...on, n] : on.filter((x) => x !== n))}
          />
          {displayName(n)}
        </label>
      ))}
    </div>
  )
}

/** A label that saves when the field loses focus or Enter is pressed, and only when it is a valid, unused one. */
function LabelField({
  value,
  taken,
  disabled,
  onSave,
  testId
}: {
  value: string
  taken: string[]
  disabled: boolean
  onSave: (label: string) => void
  testId: string
}) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const err = draft === value ? null : labelError(draft, taken)
  const commit = (): void => {
    if (draft === value) return
    if (labelError(draft, taken) !== null) return
    onSave(draft)
  }
  return (
    <span className="peer-label">
      <input
        className="field"
        data-testid={testId}
        aria-label="Label"
        aria-invalid={err ? true : undefined}
        maxLength={PEER_CAPS.labelMax}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => (err ? setDraft(value) : commit())}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {err && <span className="set-note bad">{err}</span>}
    </span>
  )
}

function InboundRow({
  p,
  taken,
  names,
  now,
  busy,
  onPatch,
  onRemove
}: {
  p: PeerInboundView
  taken: string[]
  names: string[]
  now: number
  busy: boolean
  onPatch: (patch: PeerInboundPatch) => void
  onRemove: () => void
}) {
  const [cap, setCap] = useState(String(p.dailyCap))
  useEffect(() => setCap(String(p.dailyCap)), [p.dailyCap])
  const capOk = parseDailyCap(cap) !== null
  const saveCap = (): void => {
    const n = parseDailyCap(cap)
    if (n === null) setCap(String(p.dailyCap))
    else if (n !== p.dailyCap) onPatch({ dailyCap: n })
  }
  return (
    <section className="set-card peer-row" data-testid="peer-inbound" data-id={p.id} aria-label={p.label}>
      <div className="set-row">
        <span className="set-text">
          <LabelField value={p.label} taken={taken} disabled={busy} onSave={(label) => onPatch({ label })} testId="peer-inbound-label" />
          <span className="set-hint">{lastUsedText(p.lastUsedAt, now)}</span>
        </span>
        <button type="button" className="btn small danger" data-testid="peer-inbound-remove" disabled={busy} onClick={onRemove}>
          Remove
        </button>
      </div>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">This server is mine</span>
          <span className="set-hint">{MINE_HINT}</span>
        </span>
        <Switch
          on={p.mine}
          label={`${p.label}: this server is mine`}
          disabled={busy}
          onChange={(mine) => onPatch({ mine })}
          testId="peer-inbound-mine"
        />
      </label>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">May move chats here and back</span>
          <span className="set-hint">{TELEPORT_IN_HINT}</span>
        </span>
        <Switch
          on={p.teleport}
          label={`${p.label}: may move chats here and back`}
          disabled={busy || !p.mine}
          onChange={(teleport) => onPatch({ teleport })}
          testId="peer-inbound-teleport"
        />
      </label>
      <div className="set-block">
        <span className="set-label">Agents it may ask</span>
        <AgentChecks names={names} on={p.agents} disabled={busy} onChange={(agents) => onPatch({ agents })} testId="peer-inbound-agents" />
      </div>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">Allow unattended asks</span>
          <span className="set-hint">Routines and workflows on that server may ask without you there.</span>
        </span>
        <Switch
          on={p.auto}
          label={`${p.label}: allow unattended asks`}
          disabled={busy}
          onChange={(auto) => onPatch({ auto })}
          testId="peer-inbound-auto"
        />
      </label>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">Send replies without my OK</span>
          <span className="set-hint">Off: each reply waits in your Inbox until you send, edit or decline it.</span>
        </span>
        <Switch
          on={p.sendWithoutOk}
          label={`${p.label}: send replies without my OK`}
          disabled={busy}
          onChange={(sendWithoutOk) => onPatch({ sendWithoutOk })}
          testId="peer-inbound-nook"
        />
      </label>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">Asks a day</span>
          <span className="set-hint">Counted per UTC day, 1 to 1000. Past it, its asks are refused.</span>
        </span>
        <input
          className="field peer-cap"
          type="text"
          inputMode="numeric"
          data-testid="peer-inbound-cap"
          aria-label="Asks a day"
          aria-invalid={capOk ? undefined : true}
          disabled={busy}
          value={cap}
          onChange={(e) => setCap(e.target.value)}
          onBlur={saveCap}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
      </label>
    </section>
  )
}

function OutboundRow({
  p,
  taken,
  busy,
  onPatch,
  onRefresh,
  onRemove
}: {
  p: PeerOutboundView
  taken: string[]
  busy: boolean
  onPatch: (patch: PeerOutboundPatch) => void
  onRefresh: () => void
  onRemove: () => void
}) {
  const state = outboundStateText(p.state)
  return (
    <section className="set-card peer-row" data-testid="peer-outbound" data-id={p.id} data-state={p.state} aria-label={p.label}>
      <div className="set-row">
        <span className="set-text">
          <LabelField value={p.label} taken={taken} disabled={busy} onSave={(label) => onPatch({ label })} testId="peer-outbound-label" />
          <span className="set-hint">
            {hostOf(p.url)} · {p.agents.length} {p.agents.length === 1 ? 'agent' : 'agents'}
          </span>
          {state && (
            <span className="set-note bad" role="status" data-testid="peer-outbound-state">
              {state}
            </span>
          )}
        </span>
        <span className="set-actions">
          <button type="button" className="btn small" data-testid="peer-outbound-refresh" disabled={busy} onClick={onRefresh}>
            Refresh
          </button>
          <button type="button" className="btn small danger" data-testid="peer-outbound-remove" disabled={busy} onClick={onRemove}>
            Remove
          </button>
        </span>
      </div>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">This server is mine</span>
          <span className="set-hint">{MINE_OUT_HINT}</span>
        </span>
        <Switch
          on={p.mine}
          label={`${p.label}: this server is mine`}
          disabled={busy}
          onChange={(mine) => onPatch({ mine })}
          testId="peer-outbound-mine"
        />
      </label>
      <label className="set-row">
        <span className="set-text">
          <span className="set-label">Chats there may move here</span>
          <span className="set-hint">{TELEPORT_OUT_HINT}</span>
        </span>
        <Switch
          on={p.teleport}
          label={`${p.label}: chats there may move here`}
          disabled={busy || !p.mine}
          onChange={(teleport) => onPatch({ teleport })}
          testId="peer-outbound-teleport"
        />
      </label>
    </section>
  )
}

/**
 * Settings › Peers: the servers that may ask this one's agents, the servers this one may ask, and the two ways to pair. The
 * server's view is the source of truth and holds no token; a pair code is shown here once, from the call that made it.
 */
export function PeersSettings({ agents }: { agents: AgentSummary[] }) {
  const [view, setView] = useState<PeersView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  // The invite form and the code it made. The code lives only here: never in the view, never in storage.
  const [inviting, setInviting] = useState(false)
  const [pick, setPick] = useState<string[]>([])
  const [auto, setAuto] = useState(false)
  const [mine, setMine] = useState(false)
  const [issued, setIssued] = useState<{ code: string; expiresAt: number } | null>(null)
  const [copied, setCopied] = useState(false)
  // The Add form.
  const [code, setCode] = useState('')
  const [label, setLabel] = useState('')
  const [labelTouched, setLabelTouched] = useState(false)
  const [addMine, setAddMine] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const gen = useRef(0)
  // Agent counts are up to 30 minutes old when the page opens, so each paired server is asked once per visit.
  const refreshed = useRef(false)

  const names = exposableAgents(agents)

  const connected = useConnected()
  const load = useCallback(async (): Promise<void> => {
    const g = ++gen.current
    try {
      const v = await api.peers.list()
      if (g === gen.current) {
        setView(v)
        setError(null)
        if (!refreshed.current) {
          refreshed.current = true
          // Not awaited: each answer arrives as `peers:changed`; a server that does not answer shows its state.
          for (const p of v.outbound) void api.peers.refresh(p.id).catch(() => undefined)
        }
      }
    } catch (e) {
      if (g === gen.current && !isNotConnected(e)) setError(errorMessage(e))
    }
  }, [])
  // Asked again on each reconnect: a change pushed while the socket was down is missed.
  useEffect(() => {
    if (!connected) return
    void load()
    const off = api.peers.onChanged((v) => {
      gen.current++
      setView(v)
    })
    const back = (): void => void load()
    window.addEventListener('focus', back)
    return () => {
      off()
      window.removeEventListener('focus', back)
    }
  }, [connected, load])

  const waiting = (view?.invites.length ?? 0) > 0 || issued !== null
  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => {
      setNow(Date.now())
      void load()
    }, POLL_MS)
    return () => clearInterval(t)
  }, [waiting, load])
  useEffect(() => {
    if (issued && issued.expiresAt <= now) setIssued(null)
  }, [issued, now])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  // The label follows the pasted code until the user types one of their own.
  useEffect(() => {
    if (!labelTouched) setLabel(labelFromCode(code.trim()))
  }, [code, labelTouched])

  /** One change at a time: its answer is the new view. A failure shows its sentence and reloads, so the page never shows a guess. */
  const act = async (fn: () => Promise<PeersView>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      gen.current++
      setView(await fn())
    } catch (e) {
      // Reload first: a successful load clears the error, so the sentence is set after it, or it would vanish at once.
      await load()
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const invite = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.peers.invite({ agents: pick, auto, mine })
      setIssued(r)
      setNow(Date.now())
      setInviting(false)
      setPick([])
      setAuto(false)
      setMine(false)
      await load()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const copy = (text: string): void => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false) // the clipboard can be denied; the code stays on screen to select
    )
  }

  const outboundLabels = view?.outbound.map((p) => p.label) ?? []
  const inboundLabels = view?.inbound.map((p) => p.label) ?? []
  const addErr = code.trim() === '' ? null : labelError(label, outboundLabels)
  const add = async (): Promise<void> => {
    setBusy(true)
    setAddError(null)
    try {
      const r = await api.peers.add(code.trim(), label, addMine)
      if ('error' in r) {
        setAddError(r.error)
        return
      }
      setCode('')
      setLabel('')
      setLabelTouched(false)
      setAddMine(false)
      await load()
    } catch (e) {
      setAddError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const owner = view?.ownerAllowed === true
  return (
    <div data-testid="settings-peers">
      <p className="set-intro">{HEADER}</p>
      {error !== null && (
        <p className="set-note bad" role="alert" data-testid="peers-error">
          {error}
        </p>
      )}

      <h2 className="set-group">This server</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Server id</span>
            <span className="set-hint" data-testid="peers-server-id">
              {view ? view.serverId.slice(0, 8) : '…'}
            </span>
          </span>
          {owner && !inviting && (
            <button type="button" className="btn small" data-testid="peers-invite-open" disabled={busy} onClick={() => setInviting(true)}>
              Let a server ask my agents
            </button>
          )}
        </div>
        {view && !owner && (
          <p className="set-block set-hint" data-testid="peers-local-note">
            {LOCAL_LINE}
          </p>
        )}
        {owner && inviting && (
          <div className="set-block" data-testid="peers-invite-form">
            <span className="set-label">Agents the other server may ask</span>
            <AgentChecks names={names} on={pick} disabled={busy} onChange={setPick} testId="peers-invite-agents" />
            <span className="set-label">That server</span>
            <label className="set-follow">
              <input
                type="checkbox"
                data-testid="peers-invite-auto"
                checked={auto}
                disabled={busy}
                onChange={(e) => setAuto(e.target.checked)}
              />
              Allow unattended asks (routines, workflows)
            </label>
            <label className="set-follow">
              <input
                type="checkbox"
                data-testid="peers-invite-mine"
                checked={mine}
                disabled={busy}
                onChange={(e) => setMine(e.target.checked)}
              />
              This server is mine
            </label>
            <p className="set-hint">{MINE_HINT}</p>
            <div className="set-actions">
              <button
                type="button"
                className="btn primary small"
                data-testid="peers-invite-make"
                disabled={busy}
                onClick={() => void invite()}
              >
                Make a code
              </button>
              <button
                type="button"
                className="btn small"
                data-testid="peers-invite-cancel"
                disabled={busy}
                onClick={() => setInviting(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
        {issued && (
          <div className="set-block" data-testid="peers-issued">
            <div className="set-key">
              <input
                className="field"
                readOnly
                aria-label="Pair code"
                data-testid="peers-code"
                value={issued.code}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" className="btn small" data-testid="peers-code-copy" onClick={() => copy(issued.code)}>
                {copied ? 'Copied' : 'Copy'}
              </button>
              <button type="button" className="btn small" data-testid="peers-code-done" onClick={() => setIssued(null)}>
                Done
              </button>
            </div>
            <p className="set-hint">
              Paste this code on the other server within {PEER_CAPS.inviteMs / 60_000} minutes. It works once and is shown only here.{' '}
              <span data-testid="peers-code-expires">{inviteExpiresText(issued.expiresAt, now)}</span>
            </p>
          </div>
        )}
      </div>

      {(owner || (view?.inbound.length ?? 0) > 0) && (
        <>
          <h2 className="set-group">Servers that can ask this one</h2>
          {view?.inbound.length === 0 && <p className="set-hint">None yet.</p>}
          <div className="peer-list" data-testid="peers-inbound">
            {view?.inbound.map((p) => (
              <InboundRow
                key={p.id}
                p={p}
                taken={inboundLabels.filter((l) => l !== p.label)}
                names={names}
                now={now}
                busy={busy}
                onPatch={(patch) => void act(() => api.peers.updateInbound(p.id, patch))}
                onRemove={() => setConfirm({ kind: 'inbound', id: p.id, label: p.label })}
              />
            ))}
          </div>
        </>
      )}

      {view && <PeersHub view={view} busy={busy} act={act} />}

      <h2 className="set-group">Servers this one can ask</h2>
      {view?.outbound.length === 0 && <p className="set-hint">None yet.</p>}
      <div className="peer-list" data-testid="peers-outbound">
        {view?.outbound.map((p) => (
          <OutboundRow
            key={p.id}
            p={p}
            taken={outboundLabels.filter((l) => l !== p.label)}
            busy={busy}
            onPatch={(patch) => void act(() => api.peers.updateOutbound(p.id, patch))}
            onRefresh={() => void act(() => api.peers.refresh(p.id))}
            onRemove={() => setConfirm({ kind: 'outbound', id: p.id, label: p.label })}
          />
        ))}
      </div>

      <h2 className="set-group">Add a server</h2>
      <div className="set-card">
        <form
          className="set-block"
          onSubmit={(e) => {
            e.preventDefault()
            if (code.trim() !== '' && addErr === null && !busy) void add()
          }}
        >
          <div className="set-key">
            <input
              className="field"
              data-testid="peers-add-code"
              aria-label="Pair code"
              placeholder="Paste the code from the other server"
              autoComplete="off"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </div>
          <div className="set-key">
            <input
              className="field"
              data-testid="peers-add-label"
              aria-label="Label"
              aria-invalid={addErr ? true : undefined}
              placeholder="Label, like mac"
              maxLength={PEER_CAPS.labelMax}
              autoComplete="off"
              spellCheck={false}
              value={label}
              onChange={(e) => {
                setLabelTouched(true)
                setLabel(e.target.value)
              }}
            />
          </div>
          {addErr && <p className="set-note bad">{addErr}</p>}
          <label className="set-follow">
            <input
              type="checkbox"
              data-testid="peers-add-mine"
              checked={addMine}
              disabled={busy}
              onChange={(e) => setAddMine(e.target.checked)}
            />
            This server is mine
          </label>
          <p className="set-hint">{MINE_OUT_HINT}</p>
          <div className="set-actions">
            <button
              type="submit"
              className="btn primary small"
              data-testid="peers-add"
              disabled={busy || code.trim() === '' || addErr !== null}
            >
              Add
            </button>
          </div>
          {addError && (
            <p className="set-note bad" role="alert" data-testid="peers-add-error">
              {addError}
            </p>
          )}
        </form>
      </div>

      {confirm && (
        <ConfirmDialog
          title="Remove server"
          message={
            confirm.kind === 'inbound'
              ? `Remove ${confirm.label}? It can no longer ask your agents, and any ask it has running stops now.`
              : `Remove ${confirm.label}? Your agents can no longer ask it, and its saved access is forgotten.`
          }
          buttons={[
            { label: 'Remove', value: 'remove', danger: true },
            { label: 'Cancel', value: 'cancel' }
          ]}
          initialFocus="cancel"
          onResolve={(v) => {
            const c = confirm
            setConfirm(null)
            if (v === 'remove') void act(() => (c.kind === 'inbound' ? api.peers.removeInbound(c.id) : api.peers.removeOutbound(c.id)))
          }}
        />
      )}
    </div>
  )
}
