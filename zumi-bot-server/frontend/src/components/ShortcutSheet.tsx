import type { SwitchEngine } from '@zumibot/shared/engine'
import { useEngineCommands } from '../net/useEngineCommands'
import { useEffect, useRef, useState } from 'react'
import type { CommandSummary } from '@zumibot/shared/commands'
import { Dialog } from './Dialog'
import { isMac } from './WorkflowMenu'
import { coarsePointer } from '../media'
import { agentCommandSection, engineCommandSection, chordLabel, filterSections, SHORTCUT_SECTIONS } from '../state/shortcutSheet'

export function ShortcutSheet({
  commands,
  agent,
  folder,
  runOn,
  onClose
}: {
  commands: readonly CommandSummary[]
  agent: string | null
  folder: string | null
  runOn?: SwitchEngine
  onClose: () => void
}) {
  const engine = useEngineCommands(agent, folder, runOn)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const previous = document.activeElement
    const dialog = body.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) return
    dialog.setAttribute('aria-modal', 'true')
    dialog.tabIndex = -1
    if (!coarsePointer()) search.current?.focus()
    else dialog.focus()
    const trap = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return
      const stops = [...dialog.querySelectorAll<HTMLElement>('button, input')]
      const first = stops[0],
        last = stops[stops.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialog)) {
        e.preventDefault()
        first?.focus()
      }
    }
    dialog.addEventListener('keydown', trap)
    return () => {
      dialog.removeEventListener('keydown', trap)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])
  const sections = filterSections(
    [...SHORTCUT_SECTIONS, agentCommandSection(commands), engineCommandSection(engine?.commands ?? [])],
    query
  )
  const mac = isMac()
  return (
    <Dialog title="Keyboard shortcuts" testId="shortcut-sheet" onClose={onClose}>
      <div className="shortcut-sheet" ref={body}>
        <input
          ref={search}
          data-testid="shortcut-sheet-search"
          aria-label="Search shortcuts and commands"
          placeholder="Search shortcuts and commands…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="shortcut-grid">
          {sections.map((section) => (
            <section key={section.name}>
              <h4>{section.name}</h4>
              {section.entries.map((entry, i) => (
                <div className="shortcut-row" data-testid="shortcut-row" key={i}>
                  <span>{entry.label}</span>
                  <span className="shortcut-keys">
                    {entry.keys.map((chord, j) => (
                      <span key={j}>
                        {j > 0 && ' / '}
                        {chord.map((key, k) => (
                          <kbd key={k}>{chordLabel([key], mac)}</kbd>
                        ))}
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </section>
          ))}
          {sections.length === 0 && <p role="status">No matches</p>}
        </div>
      </div>
    </Dialog>
  )
}
