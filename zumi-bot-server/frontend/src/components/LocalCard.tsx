import { useEffect, useState } from 'react'
import type { AgentFields } from '@zumibot/shared/frontmatter'
import { LOCAL_CONTEXT_MAX, LOCAL_TEXT, parseLocalContext, type LocalCheck, type LocalTools } from '@zumibot/shared/localModels'
import { api } from '../api'
import { errorMessage } from '../errors'
import { LOCAL_COMMANDS_NOTE, LOCAL_PRIVATE_NOTE, loadedContext, localModelChoices, localNote } from '../state/localModels'
import { isNotConnected } from '../state/resync'
import { useConnected } from '../useConnected'
import { SearchSelect } from './SearchSelect'

const TOOLS: { value: LocalTools; label: string; hint: string }[] = [
  { value: 'none', label: 'Chat only', hint: 'No tools' },
  { value: 'core', label: 'Chat and simple cards', hint: 'Files and commands' }
]

/** A Local agent's model and what it may use, under the Engine select. */
export function LocalCard({ fields, onFields }: { fields: AgentFields; onFields: (patch: Partial<AgentFields>) => void }) {
  const [check, setCheck] = useState<LocalCheck | null>(null)
  const connected = useConnected()
  useEffect(() => {
    if (!connected) return
    let cancelled = false
    api.local.check().then(
      (c) => {
        if (!cancelled) setCheck(c)
      },
      (e: unknown) => {
        if (!cancelled && !isNotConnected(e)) setCheck({ ok: false, error: errorMessage(e) })
      }
    )
    return () => {
      cancelled = true
    }
  }, [connected])

  const tools = fields.localTools ?? 'none'
  const choices = localModelChoices(fields.model, check)
  const loaded = loadedContext(fields.model, check)
  const note = localNote(loaded ?? fields.localContext, tools)
  return (
    <>
      <div className="form-field">
        <label className="lbl" htmlFor="agent-local-model">
          Model
        </label>
        <SearchSelect
          id="agent-local-model"
          className="field"
          data-testid="agent-local-model"
          value={fields.model ?? ''}
          onChange={(v) => onFields({ model: v === '' ? null : v })}
        >
          <option value="" disabled>
            {check === null ? 'Reading your server…' : 'Pick a model'}
          </option>
          {choices.map((c) => (
            <option key={c.value} value={c.value} disabled={c.disabled} data-tip={c.title}>
              {c.label}
            </option>
          ))}
        </SearchSelect>
        {check?.ok === false && (
          <div className="field-error" data-testid="agent-local-error">
            {check.error}
          </div>
        )}
        {check?.ok && check.models.length === 0 && <div className="hint">Your server has no models yet.</div>}
        {fields.model === null && check?.ok && check.models.length > 0 && <div className="hint">{LOCAL_TEXT.needsModel}</div>}
      </div>
      <div className="form-field">
        <div className="lbl" id="agent-local-tools">
          What it can do
        </div>
        <div className="choices tool-modes" role="group" aria-labelledby="agent-local-tools">
          {TOOLS.map((t) => (
            <button
              key={t.value}
              type="button"
              className="choice"
              aria-pressed={tools === t.value}
              data-testid={`agent-local-${t.value}`}
              onClick={() => tools !== t.value && onFields({ localTools: t.value })}
            >
              {t.label}
              <span className="choice-sub" aria-hidden="true">
                {t.hint}
              </span>
            </button>
          ))}
        </div>
      </div>
      {loaded === null && fields.model !== null && (
        <div className="form-field">
          <label className="lbl" htmlFor="agent-local-context">
            Context size (optional)
          </label>
          <ContextInput value={fields.localContext} onChange={(v) => onFields({ localContext: v })} />
          <div className="hint">In tokens. Used only when your server doesn&apos;t say how large the model&apos;s context is.</div>
        </div>
      )}
      {note && (
        <div className="hint" data-testid="agent-local-note">
          {note}
        </div>
      )}
      <p className="card-note" data-testid="agent-local-private">
        {LOCAL_PRIVATE_NOTE}
        {tools === 'core' && ` ${LOCAL_COMMANDS_NOTE}`}
      </p>
    </>
  )
}

/** Keeps what is typed: a number still too small to save must not vanish from the box. */
function ContextInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? '' : String(value))
  const bad = text.trim() !== '' && parseLocalContext(Number(text)) === null
  return (
    <>
      <input
        id="agent-local-context"
        className="field mono"
        inputMode="numeric"
        placeholder="32000"
        data-testid="agent-local-context"
        aria-invalid={bad}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          onChange(e.target.value.trim() === '' ? null : parseLocalContext(Number(e.target.value)))
        }}
      />
      {bad && <div className="field-error">Enter a whole number from 1,000 to {LOCAL_CONTEXT_MAX.toLocaleString('en-US')}.</div>}
    </>
  )
}
