import { useState } from 'react'
import type { VaultFillField } from '@zumibot/shared/browser'
import type { BrowserAction } from '@zumibot/shared/browserRecording'
import { FILL_FIELD_LABELS, type VaultListItem } from '@zumibot/shared/vault'
import { askedAddress } from '@zumibot/shared/workflowHttp'
import {
  askLabelError,
  editText,
  grabNameError,
  pickerOptions,
  removeStep,
  renameGrab,
  reviewOf,
  setAsk,
  setItem,
  vaultBlocker
} from '../state/browserRecording'
import { CommitInput, useVaultItems } from './BrowserRecording'
import { TemplateField } from './TemplateField'

// The scheme and host as typed in the recording; what follows is what an asked address may change.
const HOST_RE = /^https?:\/\/[^/?#\s]+/i

/**
 * A Browser step's recorded actions in its inspector: each one in words, its blocker, Remove, and the edits a recording's review
 * offers (the vault item of a fill, a grab's name, "ask each run"). An asked `type` or `open` shows its label and a template
 * field with the same `{{` menu as the other step fields; an asked address keeps the recorded site, as Zumi Bot's does.
 */
export function BrowserStepActions({
  actions,
  agent,
  fields,
  onChange
}: {
  actions: BrowserAction[]
  agent: string
  /** What `{{` offers in the asked values. */
  fields: string[]
  onChange: (actions: BrowserAction[], field?: string) => void
}) {
  const { items, problem } = useVaultItems(true)
  if (actions.length === 0) return null
  const rows = reviewOf(actions, items)
  const wait = vaultBlocker(actions, items, problem)
  return (
    <div className="wf-browser-actions" data-testid="wf-browser-actions">
      {wait && (
        <div className="rt-hint" data-testid="wf-browser-vault-note">
          {wait === 'Reading the vault…' ? wait : `${wait}. Vault items can't be checked.`}
        </div>
      )}
      <ol className="browser-rec-steps" aria-label="Recorded steps">
        {rows.map((row, i) => (
          <li key={i} className="browser-rec-step" data-testid="wf-browser-action" data-blocked={row.blocker ? '' : undefined}>
            <span className="browser-rec-num">{i + 1}</span>
            <div className="browser-rec-body">
              <span className="browser-rec-text">{row.text}</span>
              <ActionEdits
                index={i}
                actions={actions}
                items={items}
                problem={problem}
                agent={agent}
                fields={fields}
                onChange={onChange}
              />
              {row.blocker && <span className="browser-rec-blocker">{row.blocker}</span>}
            </div>
            <button
              type="button"
              className="icon-btn"
              data-testid="wf-browser-action-remove"
              aria-label={`Remove action ${i + 1}`}
              onClick={() => onChange(removeStep(actions, i))}
            >
              ✕
            </button>
          </li>
        ))}
      </ol>
    </div>
  )
}

function ActionEdits(p: {
  index: number
  actions: BrowserAction[]
  items: VaultListItem[] | null
  problem: string | null
  agent: string
  fields: string[]
  onChange: (actions: BrowserAction[], field?: string) => void
}) {
  const { index, actions, onChange } = p
  const a = actions[index]!
  const n = index + 1
  if (a.op === 'type' || a.op === 'open') {
    return (
      <>
        <span className="browser-rec-edits">
          {a.op === 'type' && a.ask === undefined && (
            <input
              className="browser-rec-input"
              aria-label={`Text for action ${n}`}
              value={a.text}
              onChange={(e) => onChange(editText(actions, index, e.target.value), `action${index}`)}
            />
          )}
          <label className="browser-rec-ask">
            <input
              type="checkbox"
              aria-label={`Ask each run for action ${n}`}
              checked={a.ask !== undefined}
              onChange={(e) => onChange(setAsk(actions, index, e.target.checked ? '' : null))}
            />
            Ask each run
          </label>
          {a.ask !== undefined && (
            <CommitInput
              label={`Label for action ${n}`}
              value={a.ask}
              error={(text) => askLabelError(actions, index, text)}
              onCommit={(text) => onChange(setAsk(actions, index, text))}
            />
          )}
        </span>
        {a.ask !== undefined &&
          (a.op === 'type' ? (
            <TemplateField
              label={`Value for "${a.ask}"`}
              testId={`wf-browser-ask-${index}`}
              value={a.text}
              onChange={(text) => onChange(editText(actions, index, text), `action${index}`)}
              fields={p.fields}
              placeholder="{{input}}"
              expand={false}
            />
          ) : (
            <AskedOpen
              index={index}
              url={a.url}
              label={a.ask}
              fields={p.fields}
              onChange={(url) => onChange(actions.map((x, j) => (j === index ? { ...a, url } : x)), `action${index}`)}
            />
          ))}
      </>
    )
  }
  if (a.op === 'fill') {
    // An unknown list offers nothing to pick from, and a mapped item stays shown as it is.
    if (p.items === null)
      return (
        <span className="browser-rec-edits">
          <select className="browser-rec-input" aria-label={`Vault item for action ${n} (${FILL_FIELD_LABELS[a.field]})`} disabled value="">
            <option value="">{p.problem ?? 'Reading the vault…'}</option>
          </select>
        </span>
      )
    const options = pickerOptions(a.field as VaultFillField, a.item, p.items, p.agent)
    return (
      <span className="browser-rec-edits">
        <select
          className="browser-rec-input"
          aria-label={`Vault item for action ${n} (${FILL_FIELD_LABELS[a.field]})`}
          value={a.item !== null && options.some((o) => o.id === a.item) ? a.item : ''}
          onChange={(e) => onChange(setItem(actions, index, e.target.value))}
        >
          <option value="">Pick a vault item</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.stale ? `${o.label} (not granted to this agent)` : o.label}
            </option>
          ))}
        </select>
      </span>
    )
  }
  if (a.op === 'grab') {
    return (
      <span className="browser-rec-edits">
        <CommitInput
          label={`Name for grab action ${n}`}
          value={a.name}
          error={(text) => grabNameError(actions, index, text)}
          onCommit={(text) => onChange(renameGrab(actions, index, text))}
        />
      </span>
    )
  }
  return null
}

/**
 * An asked address: the recorded site stays fixed in front, and the template after it takes `{{…}}`. What is typed is committed
 * only when askedAddress accepts it (the replay's rule); while it does not, the field keeps the text and says why.
 */
function AskedOpen({
  index,
  url,
  label,
  fields,
  onChange
}: {
  index: number
  url: string
  label: string
  fields: string[]
  onChange: (url: string) => void
}) {
  const host = HOST_RE.exec(url)?.[0]
  // Kept while the field has focus: a bare `{{input}}` is stored as `/{{input}}`, which must not replace what is being typed.
  const [typed, setTyped] = useState<string | null>(null)
  if (host === undefined)
    return (
      <div className="rt-hint rt-bad" data-testid={`wf-browser-ask-${index}-problem`}>
        This address is not a web address, so it cannot take a value.
      </div>
    )
  const rest = url.slice(host.length)
  const shown = typed ?? rest
  const result = askedAddress(url, shown)
  const problem = 'problem' in result ? `The address keeps the site ${host.replace(/^https?:\/\//i, '')}: a value can only go after it.` : null
  return (
    <div className="wf-browser-open" onFocus={() => setTyped((t) => t ?? rest)} onBlur={() => setTyped(null)}>
      <div className="wf-browser-open-row">
        <span className="wf-browser-origin mono" data-testid={`wf-browser-origin-${index}`}>
          {host}
        </span>
        <TemplateField
          label={`Address for "${label}"`}
          testId={`wf-browser-ask-${index}`}
          value={shown}
          onChange={(text) => {
            setTyped(text)
            const r = askedAddress(url, text)
            if ('url' in r) onChange(r.url)
          }}
          fields={fields}
          placeholder="/search?q={{input}}"
          expand={false}
        />
      </div>
      {problem && (
        <div className="rt-hint rt-bad" role="alert" data-testid={`wf-browser-ask-${index}-problem`}>
          {problem}
        </div>
      )}
    </div>
  )
}
