import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { EXPORT_TEXT, PACK_LIMITS, type ExportPlan, type ExportPreview } from '@zumibot/shared/agentPack'
import type { PackReview, ReviewAgent, ReviewAutomation, ReviewSkill } from '@zumibot/shared/agentPackReview'
import { api } from '../api'
import { StepList } from './AgentPackSteps'
import { nextTrapIndex } from '../net/folderPicker'
import { PackDownloadError, downloadPack, knownSentence, packError } from '../net/agentPacks'
import {
  EXPORT_DIALOG_TEXT,
  addsOf,
  bannerOf,
  descriptionError,
  draftOf,
  exportNameError,
  exportRequestOf,
  keyRowsOf,
  latestWins,
  toggled,
  type ExportDraft
} from '../state/agentPackExport'

interface Props {
  /** The saved agent's name: what the pack is made from. */
  agent: string
  /** The editor holds changes that are not saved; the pack is still made from the saved file. */
  unsaved: boolean
  onClose: () => void
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary'
const PREVIEW_DELAY_MS = 300

/** A command with each argument shown on its own, so where one ends and the next begins is plain. */
export function Command({ command, args }: { command: string | null; args: string[] }) {
  return (
    <span className="pack-cmd">
      {command !== null && <code>{command}</code>}
      {args.map((a, i) => (
        <code key={i}>{a}</code>
      ))}
    </span>
  )
}

function AgentBlock({ a }: { a: ReviewAgent }) {
  return (
    <details className="pack-item" data-testid={`pack-agent-${a.packName}`}>
      <summary>
        <strong>{displayName(a.packName)}</strong> <span className="pack-sub">{a.engine}</span>
      </summary>
      <dl className="pack-facts">
        {a.description !== '' && (
          <>
            <dt>Description</dt>
            <dd dir="auto">{a.description}</dd>
          </>
        )}
        {a.model !== null && (
          <>
            <dt>Model</dt>
            <dd>{a.model}</dd>
          </>
        )}
        <dt>Tools</dt>
        <dd>{a.tools === null ? 'All tools' : a.tools.length === 0 ? 'None' : a.tools.join(', ')}</dd>
        {a.acp !== null && (
          <>
            <dt>Launches</dt>
            <dd>
              <Command command={a.acp.command} args={a.acp.args} />
            </dd>
          </>
        )}
        {a.agui !== null && (
          <>
            <dt>Remote endpoint</dt>
            <dd>
              <code>{a.agui.endpoint}</code>
            </dd>
          </>
        )}
        {a.servers.length > 0 && (
          <>
            <dt>MCP servers</dt>
            <dd>
              <ul className="pack-list">
                {a.servers.map((s) => (
                  <li key={s.name}>
                    <strong>{s.name}</strong> {s.url !== null ? <code>{s.url}</code> : <Command command={s.command} args={s.args} />}
                    {s.envNames.length > 0 && <span className="pack-sub"> · env {s.envNames.join(', ')}</span>}
                    {s.blank.length > 0 && <span className="pack-sub"> · values left blank: {s.blank.join(', ')}</span>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.hooks.length > 0 && (
          <>
            <dt>Hooks</dt>
            <dd>
              <ul className="pack-list">
                {a.hooks.map((h) => (
                  <li key={h.id}>
                    <span className="pack-sub">
                      {h.event}
                      {h.matcher !== '' ? ` · ${h.matcher}` : ''}
                    </span>{' '}
                    <code>{h.command}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.commands.length > 0 && (
          <>
            <dt>Commands</dt>
            <dd>
              <ul className="pack-list">
                {a.commands.map((c) => (
                  <li key={c.name}>
                    <strong>/{c.name}</strong> {c.description !== '' && <span className="pack-sub">{c.description}</span>}
                    {c.prompt !== '' && <pre className="pack-pre">{c.prompt}</pre>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.plugins.length > 0 && (
          <>
            <dt>Plugins</dt>
            <dd>{a.plugins.map((p) => `${p.id} ${p.on ? 'on' : 'off'}`).join(', ')}</dd>
          </>
        )}
        {a.skillsOff.length > 0 && (
          <>
            <dt>Skills switched off</dt>
            <dd>{a.skillsOff.join(', ')}</dd>
          </>
        )}
        {a.memory !== null && (
          <>
            <dt>Memory</dt>
            <dd>{a.memory}</dd>
          </>
        )}
        {a.computerUse && (
          <>
            <dt>Computer use</dt>
            <dd>On</dd>
          </>
        )}
        {a.otherKeys.length > 0 && (
          <>
            <dt>Other settings</dt>
            <dd>
              <ul className="pack-list">
                {a.otherKeys.map((k) => (
                  <li key={k.key}>
                    <code>{k.key}</code> <span className="pack-sub">{k.removed ? '(left out of the import)' : ''}</span>
                    <pre className="pack-pre">{k.value}</pre>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.instructions.trim() !== '' && (
          <>
            <dt>Instructions</dt>
            <dd>
              <pre className="pack-pre" dir="auto">
                {a.instructions}
              </pre>
            </dd>
          </>
        )}
      </dl>
    </details>
  )
}

function SkillBlock({ s }: { s: ReviewSkill }) {
  return (
    <details className="pack-item" data-testid={`pack-skill-${s.name}`}>
      <summary>
        <strong>{s.name}</strong> <span className="pack-sub">skill · {s.files.length} files</span>
      </summary>
      {s.description !== '' && (
        <p className="pack-sub" dir="auto">
          {s.description}
        </p>
      )}
      <ul className="pack-list">
        {s.files.map((f) => (
          <li key={f.path}>
            <code>{f.path}</code> <span className="pack-sub">{f.bytes} bytes</span>
            {f.exec && <span className="pack-flag"> runs as a program</span>}
          </li>
        ))}
      </ul>
    </details>
  )
}

function AutomationBlock({
  kind,
  w,
  review
}: {
  kind: 'workflow' | 'routine'
  w: ReviewAutomation
  review: Pick<PackReview, 'httpKeys' | 'chats'>
}) {
  return (
    <details className="pack-item" data-testid={`pack-${kind}-${w.id}`}>
      <summary>
        <strong dir="auto">{w.name}</strong>{' '}
        <span className="pack-sub">
          {kind} · {w.trigger}
        </span>
      </summary>
      <dl className="pack-facts">
        {w.agents.length > 0 && (
          <>
            <dt>Agents</dt>
            <dd>{w.agents.map(displayName).join(', ')}</dd>
          </>
        )}
        {w.steps.length > 0 && (
          <>
            <dt>Steps</dt>
            <dd>
              <StepList steps={w.steps} review={review} />
            </dd>
          </>
        )}
        {w.prompt !== '' && (
          <>
            <dt>Prompt</dt>
            <dd>
              <pre className="pack-pre" dir="auto">
                {w.prompt}
              </pre>
            </dd>
          </>
        )}
        {w.target !== '' && (
          <>
            <dt>Runs</dt>
            <dd>{w.target}</dd>
          </>
        )}
        {w.rules.length > 0 && (
          <>
            <dt>Step rules</dt>
            <dd>
              <ul className="pack-list">
                {w.rules.map((r) => (
                  <li key={`${r.stepId}-${r.index}`} className="pack-flag">
                    {r.tool}
                    {r.command !== null && (
                      <>
                        {' '}
                        <code>{r.command}</code>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {w.localNetwork.length > 0 && (
          <>
            <dt>Reaches this network</dt>
            <dd>
              <ul className="pack-list">
                {w.localNetwork.map((n) => (
                  <li key={n.stepId} className="pack-flag">
                    <code>{n.url}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {w.calls.length > 0 && (
          <>
            <dt>Calls</dt>
            <dd>{w.calls.join(', ')}</dd>
          </>
        )}
      </dl>
    </details>
  )
}

function Sharing({ preview }: { preview: ExportPreview }) {
  const r = preview.review
  return (
    <div className="pack-sharing" data-testid="pack-sharing">
      {r.agents.map((a) => (
        <AgentBlock key={a.packName} a={a} />
      ))}
      {r.skills.map((s) => (
        <SkillBlock key={s.name} s={s} />
      ))}
      {r.workflows.map((w) => (
        <AutomationBlock key={w.id} kind="workflow" w={w} review={r} />
      ))}
      {r.routines.map((w) => (
        <AutomationBlock key={w.id} kind="routine" w={w} review={r} />
      ))}
    </div>
  )
}

/**
 * Export pack: choose what goes in an agent's `.zumipack`, see everything that will be shared (exact commands, step rules,
 * where your home folder shows), and download it. The saved agent file is what is packed.
 */
export function AgentPackExport({ agent, unsaved, onClose }: Props) {
  const [plan, setPlan] = useState<ExportPlan | null>(null)
  const [planFailed, setPlanFailed] = useState(false)
  const [draft, setDraft] = useState<ExportDraft | null>(null)
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  // True from the moment the choices change until the answer to the newest question arrives.
  const [pending, setPending] = useState(true)
  // The key names last offered by a good preview: a refused one carries none, and the list should not vanish with it.
  const [keys, setKeys] = useState<ExportPreview['keys']>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const latest = useRef(latestWins())

  useEffect(() => {
    let live = true
    api.packs.exportPlan(agent).then(
      (p) => {
        if (!live) return
        setPlan(p)
        setDraft(draftOf(p))
      },
      () => live && setPlanFailed(true)
    )
    return () => {
      live = false
    }
  }, [agent])

  const nameError = draft ? exportNameError(draft.name) : null
  const descError = draft ? descriptionError(draft.description) : null

  // What the preview is asked: a pack name or description that is not valid yet would be refused, and says nothing about the contents.
  const previewReq = useMemo(
    () =>
      draft
        ? exportRequestOf(agent, {
            ...draft,
            name: exportNameError(draft.name) === null ? draft.name : agent,
            description: descriptionError(draft.description) === null ? draft.description : ''
          })
        : null,
    [agent, draft]
  )
  const reqKey = previewReq === null ? null : JSON.stringify(previewReq)

  // Every tick or name change refreshes the preview, after a pause so typing does not ask for each letter. An answer that comes back
  // after a newer question was asked is dropped (`latestWins`), and Download waits for the newest one.
  useEffect(() => {
    if (previewReq === null) return
    const l = latest.current
    setPending(true)
    const timer = setTimeout(() => {
      const ticket = l.next()
      api.packs.exportPreview(previewReq).then(
        (p) => {
          if (!l.isCurrent(ticket)) return
          if (p.error === null) setKeys(p.keys)
          setPreview(p)
          setPreviewFailed(false)
          setPending(false)
        },
        () => {
          if (!l.isCurrent(ticket)) return
          setPreview(null)
          setPreviewFailed(true)
          setPending(false)
        }
      )
    }, PREVIEW_DELAY_MS)
    return () => {
      clearTimeout(timer)
      // A question already asked is stale from here on: the next run asks again, and an unmount asks nothing more.
      l.cancel()
    }
    // reqKey stands for previewReq's content: the memo changes with every draft edit, even one that asks the same thing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reqKey])

  const banner = preview ? bannerOf(preview) : null
  const canDownload =
    plan !== null && draft !== null && !busy && !pending && preview !== null && banner === null && nameError === null && descError === null

  const download = (): void => {
    if (!canDownload || !draft) return
    setBusy(true)
    setError(null)
    downloadPack(exportRequestOf(agent, draft)).then(
      () => onClose(),
      (e: unknown) => {
        setBusy(false)
        setError(e instanceof PackDownloadError ? e.message : packError(500))
      }
    )
  }

  const keysRef = useRef({ onClose, download })
  keysRef.current = { onClose, download }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        keysRef.current.onClose()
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

  // Focus waits for the plan: the name field is not there before it.
  const ready = plan !== null
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>(ready ? '[data-testid="pack-name"]' : '[data-testid="pack-cancel"]')?.focus()
  }, [ready])

  const edit = (change: (d: ExportDraft) => ExportDraft): void => setDraft((d) => (d ? change(d) : d))
  const adds = plan && draft ? addsOf(plan, draft) : { agents: [], workflows: [] }
  const addsText = [
    ...(adds.agents.length > 0 ? [`${adds.agents.length === 1 ? 'agent' : 'agents'} ${adds.agents.map(displayName).join(', ')}`] : []),
    ...(adds.workflows.length > 0 ? [`${adds.workflows.length === 1 ? 'workflow' : 'workflows'} ${adds.workflows.join(', ')}`] : [])
  ].join(' and ')
  const keyRows = draft ? keyRowsOf(keys, draft.omitKeys) : []

  const choice = (
    kind: 'skills' | 'workflows' | 'routines',
    id: string,
    label: string,
    blocked: string | null,
    d: ExportDraft
  ): ReactElement => (
    <label key={id} className={`pack-row${blocked !== null ? ' blocked' : ''}`}>
      <input
        type="checkbox"
        data-testid={`pack-${kind}-${id}`}
        checked={d[kind].has(id)}
        disabled={busy || blocked !== null}
        onChange={() => edit((x) => ({ ...x, [kind]: toggled(x[kind], id) }))}
      />
      <span className="pack-row-text">
        <span dir="auto">{label}</span>
        {blocked !== null && <span className="pack-sub">{knownSentence(blocked) ?? EXPORT_TEXT.notOffered}</span>}
      </span>
    </label>
  )

  return (
    <div className="modal-backdrop export-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal pack-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pack-title"
        aria-busy={busy || pending}
        data-testid="pack-export-dialog"
      >
        <h2 id="pack-title" className="modal-title">
          Export agent pack
        </h2>
        <p className="export-for" dir="auto">
          {displayName(agent)}
        </p>

        <div className="pack-body">
          {unsaved && (
            <p className="pack-note" role="status" data-testid="pack-unsaved">
              This agent has unsaved changes. The saved file is what goes into the pack.
            </p>
          )}
          {planFailed && (
            <p className="clone-error" role="alert" data-testid="pack-plan-error">
              {EXPORT_DIALOG_TEXT.planFailed}
            </p>
          )}
          {plan === null && !planFailed && <p className="clone-hint">Loading…</p>}

          {plan !== null && draft !== null && (
            <>
              <label className="pack-field">
                <span className="pack-label">Pack name</span>
                <input
                  className="field"
                  data-testid="pack-name"
                  value={draft.name}
                  maxLength={100}
                  spellCheck={false}
                  autoCapitalize="none"
                  autoComplete="off"
                  aria-invalid={nameError !== null}
                  aria-describedby={nameError !== null ? 'pack-name-error' : undefined}
                  disabled={busy}
                  onChange={(e) => edit((d) => ({ ...d, name: e.target.value }))}
                />
                {nameError !== null && (
                  <span id="pack-name-error" className="field-error" role="alert">
                    {nameError}
                  </span>
                )}
              </label>
              <label className="pack-field">
                <span className="pack-label">Description (optional)</span>
                <textarea
                  className="field pack-description"
                  data-testid="pack-description"
                  rows={2}
                  value={draft.description}
                  aria-invalid={descError !== null}
                  disabled={busy}
                  onChange={(e) => edit((d) => ({ ...d, description: e.target.value }))}
                />
                <span className={`clone-count${descError !== null ? ' over' : ''}`}>
                  {draft.description.length} / {PACK_LIMITS.descriptionChars}
                </span>
              </label>

              <fieldset className="pack-group" data-testid="pack-skills">
                <legend>Skills</legend>
                {plan.skills.length === 0 ? (
                  <p className="pack-sub">You have no skills in your skills folder.</p>
                ) : (
                  plan.skills.map((s) => choice('skills', s.name, s.name, s.blocked, draft))
                )}
              </fieldset>
              <fieldset className="pack-group" data-testid="pack-workflows">
                <legend>Workflows</legend>
                {plan.workflows.length === 0 ? (
                  <p className="pack-sub">No workflow uses this agent.</p>
                ) : (
                  plan.workflows.map((w) => choice('workflows', w.id, w.name, w.blocked, draft))
                )}
              </fieldset>
              <fieldset className="pack-group" data-testid="pack-routines">
                <legend>Routines</legend>
                {plan.routines.length === 0 ? (
                  <p className="pack-sub">No routine uses this agent.</p>
                ) : (
                  plan.routines.map((r) => choice('routines', r.id, r.name, r.blocked, draft))
                )}
              </fieldset>
              {addsText !== '' && (
                <p className="pack-note" data-testid="pack-adds">
                  Also adds: {addsText}.
                </p>
              )}

              {keyRows.length > 0 && (
                <fieldset className="pack-group" data-testid="pack-keys">
                  <legend>Key names the importer will be asked for</legend>
                  <p className="pack-sub">Names only: no value ever leaves your Vault.</p>
                  {keyRows.map((k) => (
                    <label key={k.env} className="pack-row">
                      <input
                        type="checkbox"
                        data-testid={`pack-key-${k.env}`}
                        checked={k.included}
                        disabled={busy || k.locked}
                        onChange={() => edit((x) => ({ ...x, omitKeys: toggled(x.omitKeys, k.env) }))}
                      />
                      <span className="pack-row-text">
                        <code>{k.env}</code>
                        <span className="pack-sub">
                          {k.agents.map(displayName).join(', ')}
                          {k.locked ? ' · the agent file refers to it, so it stays' : ''}
                        </span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}

              <section className="pack-group" aria-labelledby="pack-sharing-title">
                <h3 id="pack-sharing-title" className="pack-heading">
                  What you are sharing
                </h3>
                <p className="pack-sub">The list the importer will see. Look for anything private, such as a token inside a command.</p>
                {previewFailed && (
                  <p className="clone-error" role="alert" data-testid="pack-preview-error">
                    {EXPORT_DIALOG_TEXT.previewFailed}
                  </p>
                )}
                {pending && (
                  <p className="pack-sub" role="status">
                    Checking…
                  </p>
                )}
                {preview !== null && banner === null && <Sharing preview={preview} />}
              </section>
            </>
          )}
        </div>

        <div className="pack-alerts">
          {banner !== null && (
            <p className="pack-banner" role="alert" data-testid="pack-banner">
              {banner}
            </p>
          )}
          {preview !== null && banner === null && preview.vaultUnchecked && (
            <p className="pack-warn" role="alert" data-testid="pack-vault-warning">
              Your Vault can&apos;t be opened, so this pack wasn&apos;t checked for saved secrets. Look through what you are sharing before
              you download.
            </p>
          )}
          {preview !== null && banner === null && preview.homeHits.length > 0 && (
            <div className="pack-warn" role="alert" data-testid="pack-home-hits">
              <p>Your home folder or user name appears in:</p>
              <ul className="pack-list">
                {preview.homeHits.map((h) => (
                  <li key={h} dir="auto">
                    {h}
                  </li>
                ))}
              </ul>
              <p className="pack-sub">Change these before you download if you do not want to share them.</p>
            </div>
          )}
        </div>

        {error !== null && (
          <p className="clone-error" role="alert" data-testid="pack-error">
            {error}
          </p>
        )}
        <div className="modal-buttons clone-buttons">
          <span className="modal-spacer" />
          <button type="button" className="btn" data-testid="pack-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-testid="pack-download" disabled={!canDownload} onClick={download}>
            {busy ? 'Exporting…' : 'Download'}
          </button>
        </div>
      </div>
    </div>
  )
}
