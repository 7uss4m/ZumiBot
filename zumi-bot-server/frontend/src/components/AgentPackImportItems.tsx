import { useRef, type ReactNode } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import type { PackChoices, PackReview, ReviewAutomation, ReviewSkill } from '@zumibot/shared/agentPackReview'
import { api } from '../api'
import {
  IMPORT_TEXT,
  chatOptions,
  httpKeyOptions,
  keyOptions,
  keySourceLine,
  loginOptions,
  reasonOf,
  setLocalNetwork,
  setPick,
  setRule,
  setSkill,
  type Option,
  type PickKind,
  usedByLine
} from '../state/agentPackImport'
import { SearchSelect } from './SearchSelect'
import { StepList } from './AgentPackSteps'

type Update = (next: (c: PackChoices) => PackChoices) => void

export function SkillSection({ s, c, busy, update }: { s: ReviewSkill; c: PackChoices; busy: boolean; update: Update }) {
  const ch = c.skills[s.name]
  const on = ch?.install === true
  const blocked = s.blocked !== null
  return (
    <div className={`pack-item${on ? '' : ' off'}${blocked ? ' blocked' : ''}`} data-testid={`import-skill-${s.name}`}>
      <label className="pack-row pack-row-head">
        <input
          type="checkbox"
          data-testid={`import-skill-tick-${s.name}`}
          checked={on}
          disabled={busy || blocked}
          onChange={(e) => update((x) => setSkill(x, s.name, { install: e.target.checked }))}
        />
        <span className="pack-row-text">
          <span>
            <strong>{s.name}</strong>{' '}
            <span className="pack-sub">
              {s.files.length} {s.files.length === 1 ? 'file' : 'files'}
            </span>
          </span>
          {s.description !== '' && (
            <span className="pack-sub" dir="auto">
              {s.description}
            </span>
          )}
          {blocked && <span className="pack-flag">{reasonOf(s.blocked ?? '')}</span>}
        </span>
      </label>
      {s.clash && (
        <label className="pack-row pack-replace">
          <input
            type="checkbox"
            data-testid={`import-skill-replace-${s.name}`}
            checked={ch?.replace === true}
            disabled={busy || !on}
            onChange={(e) => update((x) => setSkill(x, s.name, { replace: e.target.checked }))}
          />
          <span className="pack-row-text">
            <span className="pack-flag">You already have a skill named {s.name}.</span>
            <span className="pack-sub">{IMPORT_TEXT.replace}</span>
          </span>
        </label>
      )}
      <details className="pack-more">
        <summary>Files</summary>
        <ul className="pack-list">
          {s.files.map((f) => (
            <li key={f.path}>
              <code>{f.path}</code> <span className="pack-sub">{f.bytes} bytes</span>
              {f.exec && <span className="pack-flag"> runs as a program</span>}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}

interface AutomationProps {
  kind: 'workflow' | 'routine'
  w: ReviewAutomation
  review: PackReview
  c: PackChoices
  busy: boolean
  update: Update
  onTick: (id: string, on: boolean) => void
}

export function AutomationSection({ kind, w, review, c, busy, update, onTick }: AutomationProps) {
  const on = kind === 'workflow' ? c.workflows[w.id]?.install === true : c.routines[w.id]?.install === true
  const blocked = w.blocked !== null
  const wf = kind === 'workflow' ? c.workflows[w.id] : undefined
  const callNames = w.calls.map((id) => review.workflows.find((x) => x.id === id)?.name ?? id)
  const hints = w.folders.map((id) => review.folders.find((f) => f.id === id)?.hint ?? id)
  return (
    <div className={`pack-item${on ? '' : ' off'}${blocked ? ' blocked' : ''}`} data-testid={`import-${kind}-${w.id}`}>
      <label className="pack-row pack-row-head">
        <input
          type="checkbox"
          data-testid={`import-${kind}-tick-${w.id}`}
          checked={on}
          disabled={busy || blocked}
          onChange={(e) => onTick(w.id, e.target.checked)}
        />
        <span className="pack-row-text">
          <span>
            <strong dir="auto">{w.name}</strong> <span className="pack-sub">{w.trigger}</span>
          </span>
          {blocked && <span className="pack-flag">{reasonOf(w.blocked ?? '')}</span>}
        </span>
      </label>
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
        {callNames.length > 0 && (
          <>
            <dt>Calls</dt>
            <dd>{callNames.join(', ')}</dd>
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
            <dd dir="auto">{w.target}</dd>
          </>
        )}
        {hints.length > 0 && (
          <>
            <dt>Folders</dt>
            <dd>{hints.join(', ')}</dd>
          </>
        )}
        {w.needsChat !== null && (
          <>
            <dt>Chat</dt>
            <dd>
              This routine runs in an existing chat, so one has to be picked below (
              {review.chats.find((x) => x.id === w.needsChat)?.label ?? w.needsChat}).
            </dd>
          </>
        )}
        {w.droppedFilters.length > 0 && (
          <>
            <dt>Left out</dt>
            <dd className="pack-flag">Event filter not carried over: {w.droppedFilters.join(', ')}</dd>
          </>
        )}
        {w.rules.length > 0 && (
          <>
            <dt>Step rules</dt>
            <dd>
              <ul className="pack-list">
                {w.rules.map((r) => {
                  const key = `${r.stepId}/${r.index}`
                  return (
                    <li key={key}>
                      <label className="pack-row">
                        <input
                          type="checkbox"
                          data-testid={`import-rule-${w.id}-${key}`}
                          checked={wf?.rules[key] === true}
                          disabled={busy || !on}
                          onChange={(e) => update((x) => setRule(x, w.id, key, e.target.checked))}
                        />
                        <span className="pack-row-text">
                          <span className={wf?.rules[key] === true ? '' : 'pack-flag'}>
                            {r.tool}
                            {r.command !== null && (
                              <>
                                {' '}
                                <code>{r.command}</code>
                              </>
                            )}
                          </span>
                          <span className="pack-sub">{IMPORT_TEXT.stepRule}</span>
                        </span>
                      </label>
                    </li>
                  )
                })}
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
                  <li key={n.stepId}>
                    <label className="pack-row">
                      <input
                        type="checkbox"
                        data-testid={`import-local-${w.id}-${n.stepId}`}
                        checked={wf?.localNetwork[n.stepId] === true}
                        disabled={busy || !on}
                        onChange={(e) => update((x) => setLocalNetwork(x, w.id, n.stepId, e.target.checked))}
                      />
                      <span className="pack-row-text">
                        <code className={wf?.localNetwork[n.stepId] === true ? '' : 'pack-flag'}>{n.url}</code>
                        <span className="pack-sub">{IMPORT_TEXT.localNetwork}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
    </div>
  )
}

function Picker({
  testId,
  label,
  options,
  value,
  busy,
  onPick
}: {
  testId: string
  label: string
  options: Option[]
  value: string | null
  busy: boolean
  onPick: (value: string | null) => void
}) {
  return (
    <SearchSelect
      className="field pack-select"
      data-testid={testId}
      aria-label={label}
      value={value ?? ''}
      disabled={busy}
      onChange={(v) => onPick(v || null)}
    >
      <option value="">None</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </SearchSelect>
  )
}

interface PickersProps {
  review: PackReview
  c: PackChoices
  busy: boolean
  update: Update
  /** A folder pick is open: the dialog leaves Esc and Tab to it. */
  onPicking: (on: boolean) => void
}

/** Folders, keys, HTTP keys, chats and email accounts: every row starts at none, so nothing is granted by default. */
export function Pickers({ review, c, busy, update, onPicking }: PickersProps) {
  const picking = useRef(false)
  const pick = (kind: PickKind, id: string) => (v: string | null) => update((x) => setPick(x, kind, id, v))
  const pickFolder = (id: string): void => {
    if (picking.current) return
    picking.current = true
    onPicking(true)
    api.app.pickFolder(null).then(
      (path) => {
        picking.current = false
        onPicking(false)
        if (path !== null) update((x) => setPick(x, 'folders', id, path))
      },
      () => {
        picking.current = false
        onPicking(false)
      }
    )
  }
  const rows = (
    kind: Exclude<PickKind, 'folders'>,
    title: string,
    note: string,
    items: { id: string; text: ReactNode; sub?: string; lines?: string[] }[],
    options: Option[]
  ) =>
    items.length > 0 && (
      <fieldset className="pack-group" data-testid={`import-${kind}`}>
        <legend>{title}</legend>
        <p className="pack-sub">{note}</p>
        {items.map((i) => (
          <div key={i.id} className="pack-pick">
            <span className="pack-row-text">
              <span>{i.text}</span>
              {i.sub !== undefined && <span className="pack-sub">{i.sub}</span>}
              {i.lines !== undefined && (
                <ul className="pack-list pack-sub" data-testid={`import-${kind}-used-${i.id}`}>
                  {i.lines.length === 0 ? (
                    <li>{IMPORT_TEXT.noUse}</li>
                  ) : (
                    i.lines.map((l, n) => (
                      <li key={n} dir="auto">
                        {l}
                      </li>
                    ))
                  )}
                </ul>
              )}
            </span>
            <Picker
              testId={`import-${kind}-${i.id}`}
              label={title}
              options={options}
              value={c[kind][i.id] ?? null}
              busy={busy}
              onPick={pick(kind, i.id)}
            />
          </div>
        ))}
      </fieldset>
    )
  return (
    <>
      {review.folders.length > 0 && (
        <fieldset className="pack-group" data-testid="import-folders">
          <legend>Folders</legend>
          <p className="pack-sub">
            Pick a folder on this machine for each one the pack uses. Required for any workflow or routine that uses it.
          </p>
          {review.folders.map((f) => {
            const path = c.folders[f.id] ?? null
            return (
              <div key={f.id} className="pack-pick">
                <span className="pack-row-text">
                  <span>
                    Folder used as <code>{f.hint}</code>
                  </span>
                  <span className="pack-sub" dir="auto" data-testid={`import-folder-path-${f.id}`}>
                    {path ?? 'Not picked'}
                  </span>
                </span>
                <span className="pack-pick-buttons">
                  {path !== null && (
                    <button type="button" className="btn" disabled={busy} onClick={() => pick('folders', f.id)(null)}>
                      Clear
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn"
                    data-testid={`import-folder-pick-${f.id}`}
                    disabled={busy}
                    onClick={() => pickFolder(f.id)}
                  >
                    Pick…
                  </button>
                </span>
              </div>
            )
          })}
        </fieldset>
      )}
      {rows(
        'keys',
        'Keys',
        `Pick one of your API keys for each name an agent needs. Left at none, the server that needs it is skipped when it runs. ${IMPORT_TEXT.keyGrant}`,
        review.keys.map((k) => ({
          id: k.env,
          text: <code>{k.env}</code>,
          // Where the name comes from, per agent; a name no listed agent of the pack holds falls back to the manifest's list.
          ...(k.sources.length > 0 ? { lines: k.sources.map(keySourceLine) } : { sub: `Needed by ${k.agents.map(displayName).join(', ')}` })
        })),
        keyOptions(review)
      )}
      {rows(
        'httpKeys',
        'HTTP keys',
        `Keys for HTTP steps. Left at none, the field stays empty and the workflow will not run until you fix it in the editor. ${IMPORT_TEXT.httpKeyGrant}`,
        review.httpKeys.map((k) => ({ id: k.id, text: <span dir="auto">{k.label}</span>, lines: k.usedBy.map(usedByLine) })),
        httpKeyOptions(review)
      )}
      {rows(
        'chats',
        'Chats',
        `Chats and rooms the pack points at. ${IMPORT_TEXT.chatPick}`,
        review.chats.map((k) => ({ id: k.id, text: <span dir="auto">{k.label}</span>, lines: k.usedBy.map(usedByLine) })),
        chatOptions(review)
      )}
      {rows(
        'emailAccounts',
        'Email accounts',
        'Logins from your Vault. Left at none, the field stays empty.',
        review.emailAccounts.map((k) => ({ id: k.id, text: <span dir="auto">{k.label}</span>, lines: k.usedBy.map(usedByLine) })),
        loginOptions(review)
      )}
    </>
  )
}
