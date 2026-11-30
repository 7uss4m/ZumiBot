import { useRef, useState, type ReactNode } from 'react'
import type { CommandPick } from '@zumibot/shared/commands'
import type { AgentSummary } from '@zumibot/shared/types'
import { ExpandButton, ExpandDialog } from './ExpandDialog'
import { PromptField } from './PromptField'

/**
 * A template field: PromptField with the `{{` menu over this step's fields. Expand opens it in a dialog, a second editor
 * on the same value, for reading and editing a long prompt.
 */
export function TemplateField({
  label,
  testId,
  value,
  onChange,
  fields,
  placeholder,
  expand = true,
  commandAgents,
  grouped,
  pick,
  onPick,
  children
}: {
  label: string
  testId: string
  value: string
  onChange: (text: string) => void
  fields: string[]
  placeholder: string
  expand?: boolean
  /** The `/` menu's agents (Agent, For each, Room and Chat prompts); none = no menu. */
  commandAgents?: AgentSummary[]
  grouped?: boolean
  pick?: CommandPick | null
  onPick?: (pick: CommandPick) => void
  children?: ReactNode
}) {
  const commands = { commandAgents, grouped, pick, onPick }
  // One each: a PromptField clears its insertRef when it unmounts, which must not blank the inspector's.
  const insertRef = useRef<((path: string) => void) | null>(null)
  const bigInsertRef = useRef<((path: string) => void) | null>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const [big, setBig] = useState(false)
  const name = label.replace(/ \(optional\)$/, '')
  return (
    <div className="rt-fieldset wf-template">
      <div className="wf-field-head">
        <span className="rt-label">{label}</span>
        {expand && <ExpandButton ref={opener} label={name} testId={`${testId}-expand`} onClick={() => setBig(true)} />}
      </div>
      <PromptField
        value={value}
        onChange={onChange}
        fields={fields}
        insertRef={insertRef}
        placeholder={placeholder}
        ariaLabel={label}
        testId={testId}
        {...commands}
      />
      {children}
      {big && (
        <ExpandDialog
          title={name}
          testId={`${testId}-dialog`}
          onClose={() => {
            setBig(false)
            opener.current?.focus()
          }}
        >
          <PromptField
            value={value}
            onChange={onChange}
            fields={fields}
            insertRef={bigInsertRef}
            placeholder={placeholder}
            ariaLabel={label}
            testId={`${testId}-big`}
            menuAtCaret
            autoFocus
            {...commands}
          />
          {children}
        </ExpandDialog>
      )}
    </div>
  )
}
