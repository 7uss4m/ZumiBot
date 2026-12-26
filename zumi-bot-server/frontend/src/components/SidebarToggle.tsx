import { createContext, useContext } from 'react'
import { RailGlyph } from './Rail'
import { isMac } from './WorkflowMenu'

/** Hides the column (or brings it back), or null where nothing can be hidden: Settings, a popout. */
export const SidebarToggleContext = createContext<(() => void) | null>(null)

/** Two places, one button: the column's own header while it shows, the main pane's top left corner while it is hidden. */
export function SidebarToggle({ hidden = false }: { hidden?: boolean }) {
  const toggle = useContext(SidebarToggleContext)
  if (!toggle) return null
  const name = hidden ? 'Show sidebar' : 'Hide sidebar'
  return (
    <button
      type="button"
      className={hidden ? 'head-btn sidebar-toggle sidebar-show' : 'head-btn sidebar-toggle'}
      data-testid={hidden ? 'sidebar-show' : 'sidebar-hide'}
      aria-label={name}
      aria-expanded={!hidden}
      aria-controls="sidebar"
      aria-keyshortcuts="Control+B Meta+B"
      data-tip={`${name} (${isMac() ? '⌘B' : 'Ctrl+B'})`}
      onClick={toggle}
    >
      <RailGlyph name="sidebar" className="glyph" />
    </button>
  )
}
