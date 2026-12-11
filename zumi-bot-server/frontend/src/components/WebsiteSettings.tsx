import { useCallback, useEffect, useRef, useState } from 'react'
import type { EmbedHostStatus, EmbedInput, EmbedView } from '@zumibot/shared/embeds'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { agentChoices, draftOf, emptyDraft, hostNotes, inputOf, linkNote, spendLine, type EmbedDraft } from '../state/embeds'
import { useConnected } from '../useConnected'
import { Switch } from './AgentLoadout'
import { ConfirmDialog } from './ConfirmDialog'
import { WebsiteEditor } from './WebsiteEditor'

type Editing = { id: string | null; key: number } | null
type Confirm = { kind: 'rotate' | 'delete'; embed: EmbedView } | null

/**
 * Settings › Website: the embeds that put an agent on a website. The server's list is the source of truth: every change
 * shows what the server answered, and a failure shows its message. On a server visitors cannot reach (Local) it says so and
 * the form stays off.
 */
export function WebsiteSettings({ agents }: { agents: AgentSummary[] }) {
  const connected = useConnected()
  const [list, setList] = useState<EmbedView[] | null>(null)
  const [status, setStatus] = useState<EmbedHostStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const [confirm, setConfirm] = useState<Confirm>(null)
  const [copied, setCopied] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const keySeq = useRef(0)
  // An answer that lands after a newer request is dropped, so a slow list cannot undo a save.
  const gen = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const g = ++gen.current
    try {
      const [l, s] = await Promise.all([api.embeds.list(), api.embeds.status()])
      if (g !== gen.current) return
      setList(l)
      setStatus(s)
      setError(null)
    } catch (e) {
      if (g === gen.current) setError(errorMessage(e))
    }
  }, [])

  // The agent list is part of the view (a renamed agent renames the embeds that use it), so it reloads with it.
  useEffect(() => {
    if (connected) void load()
  }, [connected, agents, load])

  useEffect(() => {
    if (copied === null) return
    const t = setTimeout(() => setCopied(null), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const local = status?.mode === 'local'
  const notes = status ? hostNotes(status) : []
  const choices = agentChoices(agents)

  const replace = (v: EmbedView): void => {
    gen.current++
    setList((l) => (l === null ? [v] : l.some((x) => x.id === v.id) ? l.map((x) => (x.id === v.id ? v : x)) : [...l, v]))
  }

  const save = async (id: string | null, input: EmbedInput): Promise<void> => {
    replace(await api.embeds.save(id, input))
    setEditing(null)
  }

  // A switch or a key rotation: one call at a time, each answer replaces the row, a failure is shown above the list.
  const act = async (call: () => Promise<EmbedView | void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const v = await call()
      if (v) replace(v)
    } catch (e) {
      setError(errorMessage(e))
      void load()
    } finally {
      setBusy(false)
    }
  }

  const copy = (embed: EmbedView): void => {
    navigator.clipboard.writeText(embed.scriptTag).then(
      () => setCopied(embed.id),
      () => setCopied(null) // the clipboard can be denied; the tag stays on screen to select
    )
  }

  const startNew = (): void => {
    setEditing({ id: null, key: ++keySeq.current })
  }

  // On Local an empty list still shows the form, switched off, so the owner sees what an embed needs.
  const newForm = editing?.id === null || (local && editing === null && (list?.length ?? 0) === 0)
  const editor = (start: EmbedDraft, id: string | null) => (
    <WebsiteEditor
      key={editing?.key ?? 'local'}
      initial={start}
      agents={agents}
      disabled={local}
      isNew={id === null}
      onSave={(input) => save(id, input)}
      onCancel={() => setEditing(null)}
    />
  )

  return (
    <div data-testid="website-page">
      <p className="set-intro" data-testid="website-intro">
        Put one of your agents on a website. Visitors chat with it in a bubble, and every visitor chat appears in the sidebar under Website.
      </p>
      <p className="ext-note conn-note" data-testid="website-login-note">
        Runs on this server's Claude login; visitors share its usage limits
      </p>
      {notes.map((n) => (
        <p key={n} className={local ? 'set-note bad' : 'ext-note warn'} role={local ? 'alert' : 'status'} data-testid="website-note">
          {n}
        </p>
      ))}
      {error !== null && (
        <p className="set-note bad" role="alert" data-testid="website-error">
          {error}
        </p>
      )}
      {list === null ? (
        error === null && <p className="set-hint">Loading…</p>
      ) : (
        <div className="web-list">
          {list.map((e) =>
            editing?.id === e.id ? (
              <div key={e.id}>{editor(draftOf(e), e.id)}</div>
            ) : (
              <section key={e.id} className="set-card web-embed" aria-label={e.name} data-testid="embed-card" data-id={e.id}>
                <div className="set-block web-head">
                  <span className="set-label web-name">{e.name}</span>
                  <span className="grow" />
                  <Switch
                    on={e.enabled && e.agentMissing !== true}
                    label={`${e.name} on`}
                    disabled={busy || local || e.agentMissing === true}
                    onChange={(on) => void act(() => api.embeds.save(e.id, { ...inputOf(e), enabled: on }))}
                    testId="embed-card-switch"
                  />
                </div>
                <div className="set-block web-meta">
                  <span data-testid="embed-card-agent">{displayName(e.agent)}</span>
                  <span className="web-dot" aria-hidden="true">
                    ·
                  </span>
                  <span data-testid="embed-card-spend" data-tripped={String(e.trippedToday)}>
                    {spendLine(e)}
                  </span>
                </div>
                {linkNote(e) !== null && (
                  <p className="set-note warn web-pad" role="status" data-testid="embed-card-links">
                    {linkNote(e)}
                  </p>
                )}
                {e.agentMissing === true && (
                  <p className="set-note bad web-pad" role="alert" data-testid="embed-card-missing">
                    Its agent was deleted, so it is off. Edit it to choose another agent.
                  </p>
                )}
                <div className="set-block web-tag">
                  <code className="ext-code web-code" data-testid="embed-card-tag">
                    {e.scriptTag}
                  </code>
                  <button type="button" className="btn small" data-testid="embed-copy" disabled={local} onClick={() => copy(e)}>
                    {copied === e.id ? 'Copied' : 'Copy tag'}
                  </button>
                </div>
                <div className="set-block set-actions web-actions">
                  <button
                    type="button"
                    className="btn small"
                    data-testid="embed-edit"
                    disabled={local || busy}
                    onClick={() => setEditing({ id: e.id, key: ++keySeq.current })}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    data-testid="embed-rotate"
                    disabled={local || busy}
                    onClick={() => setConfirm({ kind: 'rotate', embed: e })}
                  >
                    Rotate key…
                  </button>
                  <button
                    type="button"
                    className="btn small danger-outline"
                    data-testid="embed-delete"
                    disabled={local || busy}
                    onClick={() => setConfirm({ kind: 'delete', embed: e })}
                  >
                    Delete…
                  </button>
                </div>
              </section>
            )
          )}
          {list.length === 0 && !local && editing === null && (
            <p className="set-hint" data-testid="website-empty">
              No website yet. Add one to get a script tag to paste on your site.
            </p>
          )}
          {newForm && editor(emptyDraft(choices[0]?.name ?? ''), null)}
        </div>
      )}
      {editing === null && !local && list !== null && (
        <p className="set-foot">
          <button type="button" className="btn primary" data-testid="embed-new" disabled={choices.length === 0} onClick={startNew}>
            Add a website
          </button>
          {choices.length === 0 && <span className="set-hint web-pad"> Create a Claude agent first.</span>}
        </p>
      )}
      {confirm?.kind === 'rotate' && (
        <ConfirmDialog
          title="Rotate the key?"
          message={`The script tag on ${confirm.embed.name} stops working at once. Paste the new tag on your site.`}
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: 'Rotate key', value: 'rotate', danger: true }
          ]}
          onResolve={(v) => {
            const e = confirm.embed
            setConfirm(null)
            if (v === 'rotate') void act(() => api.embeds.rotateKey(e.id))
          }}
        />
      )}
      {confirm?.kind === 'delete' && (
        <ConfirmDialog
          title="Delete this website?"
          message={`Visitors lose access to ${confirm.embed.name} at once. Its visitor chats stay in ZumiBot, archived.`}
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: 'Delete', value: 'delete', danger: true }
          ]}
          onResolve={(v) => {
            const e = confirm.embed
            setConfirm(null)
            if (v === 'delete')
              void act(async () => {
                await api.embeds.remove(e.id)
                gen.current++
                setList((l) => l?.filter((x) => x.id !== e.id) ?? null)
              })
          }}
        />
      )}
    </div>
  )
}
