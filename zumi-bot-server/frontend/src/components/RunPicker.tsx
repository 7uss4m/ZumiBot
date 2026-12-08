import { useCallback, useRef, useState } from 'react'
import type { ModelPicker as ModelView } from '../state/commandModel'
import { runMenuLayout, runSummary, type ChoiceView } from '../state/runPickers'
import { useNarrow } from '../media'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { Caret } from './Caret'
import { MenuIcon } from './MenuIcon'
import { MenuSearch } from './MenuSearch'
import { modelChoice, modelNote } from './ModelPicker'

type Menu = { left: number; top?: number; bottom?: number; maxHeight: number }

interface Group {
  key: string
  heading: string
  view: ChoiceView
  note?: string
  optionTestId: string
  optionAttr: `data-${string}`
  onPick: (value: string | null) => void
}

// Taller than a single picker's menu: three lists in one. Capped by the room beside the chip, so it scrolls, not overlaps.
const MAX_HEIGHT = 560
const GAP = 4
const MARGIN = 8
// About the three-column menu's height on a wide screen: less room than this below the chip opens it upward.
const MIN_DOWN = 360

/**
 * On a phone, the model, mode and effort pickers as one chip with all three lists in its menu, so the row under the
 * composer stays on one line. The options keep the separate pickers' test ids and data attributes.
 */
export function RunPicker({
  model,
  mode,
  effort,
  disabled = false,
  testId,
  label,
  onModel,
  onMode,
  onEffort
}: {
  model: ModelView | null
  mode: ChoiceView | null
  effort: ChoiceView | null
  disabled?: boolean
  testId: string
  /** The chip's text in place of the summary (the new-chat screen's Settings, before anything is set); the summary becomes its tip. */
  label?: string
  onModel: (model: string | null) => void
  onMode: (value: string | null) => void
  onEffort: (value: string | null) => void
}) {
  const [menu, setMenu] = useState<Menu | null>(null)
  // A wide screen lays 2 or 3 lists side by side, so all of them fit without scrolling.
  const narrow = useNarrow()
  const close = useCallback(() => setMenu(null), [])
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(menu !== null, close, menuRef)
  useFitInViewport(menuRef, menu)
  const groups: Group[] = []
  // Mode first: it is the choice that changes what runs without asking.
  if (mode)
    groups.push({ key: 'mode', heading: 'Mode', view: mode, optionTestId: 'chat-mode-option', optionAttr: 'data-value', onPick: onMode })
  if (model)
    groups.push({
      key: 'model',
      heading: 'Model',
      view: modelChoice(model),
      note: modelNote(model),
      optionTestId: 'chat-model-option',
      optionAttr: 'data-model',
      onPick: onModel
    })
  if (effort)
    groups.push({
      key: 'effort',
      heading: 'Effort',
      view: effort,
      optionTestId: 'chat-effort-option',
      optionAttr: 'data-value',
      onPick: onEffort
    })
  if (groups.length === 0) return null
  const optionCount = groups.reduce((n, g) => n + g.view.options.length, 0)
  const layout = runMenuLayout(narrow, groups.length, optionCount)
  const summary = runSummary(model, mode, effort)
  return (
    <>
      <button
        type="button"
        className={menu ? 'picker set run-picker open' : 'picker set run-picker'}
        data-testid={testId}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        // The visible word leads the name (WCAG 2.5.3, Label in Name), so "click Options" works by voice; the settings follow.
        aria-label={`${label ?? summary}: model, mode and effort${label === undefined ? '' : `, ${summary}`}`}
        data-tip={label === undefined ? 'Model, mode and effort' : `Model, mode and effort: ${summary}`}
        disabled={disabled}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          // Down unless the room below is short and the room above is larger (under a chat the pickers sit at the
          // bottom). The new-chat screen's chip sits near the middle, and opening upward there covered the headline.
          const below = window.innerHeight - r.bottom
          const up = below < MIN_DOWN && r.top > below
          const room = (up ? r.top : window.innerHeight - r.bottom) - GAP - MARGIN
          const at = up ? { bottom: window.innerHeight - r.top + GAP } : { top: r.bottom + GAP }
          setMenu(menu ? null : { left: r.left, ...at, maxHeight: Math.min(MAX_HEIGHT, room) })
        }}
      >
        <MenuIcon name="sliders" className="menu-icon run-icon" />
        <span className="picker-text">{label ?? summary}</span>
        <Caret />
      </button>
      {menu && (
        <div
          ref={menuRef}
          className={layout.wide ? 'menu picker-menu run-menu wide' : 'menu picker-menu run-menu'}
          data-cols={layout.wide ? layout.cols : undefined}
          role="menu"
          data-testid={`${testId}-menu`}
          style={{ left: menu.left, top: menu.top, bottom: menu.bottom, maxHeight: menu.maxHeight }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {layout.searchable && <MenuSearch />}
          {groups.map((g, i) => (
            <div key={g.key} role="group" aria-label={g.heading}>
              {i > 0 && <div className="menu-sep" />}
              <div className="menu-label" aria-hidden="true">
                {g.heading}
              </div>
              {g.view.options.map((o) => {
                const on = g.view.current === o.value
                return (
                  <button
                    key={o.value ?? ''}
                    type="button"
                    role="menuitemradio"
                    aria-checked={on}
                    data-testid={g.optionTestId}
                    {...{ [g.optionAttr]: o.value ?? '' }}
                    onClick={() => {
                      setMenu(null)
                      g.onPick(o.value)
                    }}
                  >
                    <span className={o.hint ? 'menu-text with-hint' : 'menu-text'}>
                      {o.label}
                      {o.hint && <span className="menu-hint">{o.hint}</span>}
                    </span>
                    {on && <MenuIcon name="check" className="menu-icon menu-current" />}
                  </button>
                )
              })}
              {g.note && <div className="picker-menu-note">{g.note}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  )
}
