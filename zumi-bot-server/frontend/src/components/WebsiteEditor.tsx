import { useState, type ReactNode } from 'react'
import type { AgentSummary } from '@zumibot/shared/types'
import { displayName } from '@zumibot/shared/frontmatter'
import { api } from '../api'
import { errorMessage } from '../errors'
import { agentChoices, draftInput, embedFormErrors, type EmbedDraft } from '../state/embeds'
import { SearchSelect } from './SearchSelect'
import { Switch } from './AgentLoadout'
import type { EmbedInput } from '@zumibot/shared/embeds'

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="set-block web-field">
      <label className="set-label" htmlFor={id}>
        {label}
      </label>
      {hint && <span className="set-hint">{hint}</span>}
      {children}
      {error && (
        <span className="field-error" role="alert" data-testid={`${id}-error`}>
          {error}
        </span>
      )}
    </div>
  )
}

interface Props {
  initial: EmbedDraft
  /** The agent the embed has now when it is no longer a choice (deleted, or no longer on Claude): kept in the list, marked. */
  agents: AgentSummary[]
  /** Local servers: the form shows what an embed needs, and nothing can be sent. */
  disabled: boolean
  isNew: boolean
  onSave: (input: EmbedInput) => Promise<void>
  onCancel: () => void
}

/** Settings › Website's form: one embed's fields. Checks come from the shared rules; the server has the last word. */
export function WebsiteEditor({ initial, agents, disabled, isNew, onSave, onCancel }: Props) {
  const [draft, setDraft] = useState(initial)
  // Messages show once Save was tried, so an empty new form does not open red.
  const [tried, setTried] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Field messages are recomputed from the draft on every render, so one goes as soon as its field is right; the server's
  // refusal (a message about the whole save) goes with the next edit.
  const set = <K extends keyof EmbedDraft>(k: K, v: EmbedDraft[K]): void => {
    setDraft((d) => ({ ...d, [k]: v }))
    setError(null)
  }
  const errors = tried ? embedFormErrors(draftInput(draft)) : {}

  const choices = agentChoices(agents)
  const known = choices.some((a) => a.name === draft.agent)

  const choose = async (): Promise<void> => {
    try {
      const picked = await api.app.pickFolder(null)
      if (picked) set('folder', picked)
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  const submit = async (): Promise<void> => {
    setTried(true)
    const input = draftInput(draft)
    if (Object.keys(embedFormErrors(input)).length > 0) return
    setSaving(true)
    setError(null)
    try {
      await onSave(input as EmbedInput)
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }

  return (
    <form
      className="set-card web-editor"
      data-testid="embed-editor"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <fieldset className="web-fieldset" disabled={disabled || saving}>
        <Field id="embed-name" label="Name" hint="Shown here and in the sidebar's Website section." error={errors.name}>
          <input
            id="embed-name"
            className="field"
            data-testid="embed-name"
            autoComplete="off"
            aria-invalid={errors.name !== undefined}
            value={draft.name}
            onChange={(e) => set('name', e.target.value)}
          />
        </Field>
        <Field id="embed-agent" label="Agent" hint="Only Claude agents can answer visitors." error={errors.agent}>
          <SearchSelect
            id="embed-agent"
            className="field"
            data-testid="embed-agent"
            aria-label="Agent"
            value={draft.agent}
            onChange={(v) => set('agent', v)}
          >
            {!known && (
              <option value={draft.agent}>{draft.agent === '' ? 'Choose an agent' : `${displayName(draft.agent)} (unavailable)`}</option>
            )}
            {choices.map((a) => (
              <option key={a.name} value={a.name}>
                {displayName(a.name)}
              </option>
            ))}
          </SearchSelect>
        </Field>
        <Field
          id="embed-folder"
          label="Folder"
          hint="Don't point it at anything secret: visitors can ask the agent to read any file in this folder."
          error={errors.folder}
        >
          <span className="web-row">
            <input
              id="embed-folder"
              className="field"
              data-testid="embed-folder"
              autoComplete="off"
              spellCheck={false}
              placeholder="/srv/docs"
              aria-invalid={errors.folder !== undefined}
              value={draft.folder}
              onChange={(e) => set('folder', e.target.value)}
            />
            <button type="button" className="btn" data-testid="embed-folder-pick" onClick={() => void choose()}>
              Choose…
            </button>
          </span>
        </Field>
        <Field
          id="embed-origins"
          label="Allowed sites"
          hint="The sites that may show the chat, one per line, like https://example.com. Up to 20."
          error={errors.origins}
        >
          <textarea
            id="embed-origins"
            className="field"
            data-testid="embed-origins"
            rows={3}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://example.com"
            aria-invalid={errors.origins !== undefined}
            value={draft.origins}
            onChange={(e) => set('origins', e.target.value)}
          />
        </Field>
        <Field
          id="embed-cap"
          label="Daily spend cap"
          hint="In US dollars, for the whole site. When it is reached the assistant stops until tomorrow."
          error={errors.dailyCapUsd}
        >
          <input
            id="embed-cap"
            className="field web-num"
            data-testid="embed-cap"
            inputMode="decimal"
            autoComplete="off"
            placeholder="5.00"
            aria-invalid={errors.dailyCapUsd !== undefined}
            value={draft.dailyCapUsd}
            onChange={(e) => set('dailyCapUsd', e.target.value)}
          />
        </Field>
        <Field id="embed-visitor-cap" label="Daily cap per visitor" hint="In US dollars." error={errors.visitorDailyCapUsd}>
          <input
            id="embed-visitor-cap"
            className="field web-num"
            data-testid="embed-visitor-cap"
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={errors.visitorDailyCapUsd !== undefined}
            value={draft.visitorDailyCapUsd}
            onChange={(e) => set('visitorDailyCapUsd', e.target.value)}
          />
        </Field>
        <Field id="embed-visitor-messages" label="Daily messages per visitor" error={errors.visitorDailyMessages}>
          <input
            id="embed-visitor-messages"
            className="field web-num"
            data-testid="embed-visitor-messages"
            inputMode="numeric"
            autoComplete="off"
            aria-invalid={errors.visitorDailyMessages !== undefined}
            value={draft.visitorDailyMessages}
            onChange={(e) => set('visitorDailyMessages', e.target.value)}
          />
        </Field>
        <Field id="embed-title" label="Chat title" hint="The bubble's header. Blank uses the agent's name." error={errors.title}>
          <input
            id="embed-title"
            className="field"
            data-testid="embed-title"
            autoComplete="off"
            aria-invalid={errors.title !== undefined}
            value={draft.title}
            onChange={(e) => set('title', e.target.value)}
          />
        </Field>
        <Field
          id="embed-greeting"
          label="Greeting"
          hint='The first bubble a visitor sees. Blank says "Hi! Ask me anything about the chat title." It is never sent to the agent.'
          error={errors.greeting}
        >
          <textarea
            id="embed-greeting"
            className="field"
            data-testid="embed-greeting"
            rows={2}
            aria-invalid={errors.greeting !== undefined}
            value={draft.greeting}
            onChange={(e) => set('greeting', e.target.value)}
          />
        </Field>
        <Field id="embed-color" label="Accent color" hint="#rrggbb. Blank uses the agent's color." error={errors.color}>
          <span className="web-row">
            <input
              id="embed-color"
              className="field web-num"
              data-testid="embed-color"
              autoComplete="off"
              spellCheck={false}
              placeholder="#rrggbb"
              aria-invalid={errors.color !== undefined}
              value={draft.color}
              onChange={(e) => set('color', e.target.value)}
            />
            <input
              type="color"
              className={/^#[0-9a-fA-F]{6}$/.test(draft.color) ? 'web-swatch' : 'web-swatch web-swatch-unset'}
              aria-label={/^#[0-9a-fA-F]{6}$/.test(draft.color) ? 'Pick a color' : "Pick a color (blank uses the agent's color)"}
              data-tip={/^#[0-9a-fA-F]{6}$/.test(draft.color) ? undefined : "Blank: the agent's color"}
              // A color input always shows a value: a dim grey says none is set, so it does not look like the one that applies.
              value={/^#[0-9a-fA-F]{6}$/.test(draft.color) ? draft.color : '#808080'}
              onChange={(e) => set('color', e.target.value)}
            />
          </span>
        </Field>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">On</span>
            <span className="set-hint">Off, the bubble does not open on the site.</span>
          </span>
          <Switch
            on={draft.enabled}
            label="On"
            disabled={disabled || saving}
            onChange={(on) => set('enabled', on)}
            testId="embed-enabled"
          />
        </label>
      </fieldset>
      {error !== null && (
        <p className="set-note bad web-error" role="alert" data-testid="embed-error">
          {error}
        </p>
      )}
      <div className="set-block web-actions">
        <button type="submit" className="btn primary" data-testid="embed-save" disabled={disabled || saving}>
          {isNew ? 'Create' : 'Save'}
        </button>
        <button type="button" className="btn" data-testid="embed-cancel" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
