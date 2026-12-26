import { createContext, useContext } from 'react'
import { tabChip, type PanelTab } from '../state/webTab'

/** Set only by the side panel's page. */
export const PanelTabContext = createContext<{ tab: PanelTab; setOff(off: boolean): void } | null>(null)

/** Whether the next message lets its agent ask to use the open tab. */
export function TabChip() {
  const panel = useContext(PanelTabContext)
  const view = panel && tabChip(panel.tab)
  if (!panel || !view) return null
  return (
    <div className="draft-attachments tab-chip-row">
      {view.state === 'ask' ? (
        <span className="tab-chip" data-testid="tab-chip" data-state="ask">
          Click the ZumiBot button to use this tab
        </span>
      ) : view.state === 'off' ? (
        <button type="button" className="tab-chip" data-testid="tab-chip" data-state="off" onClick={() => panel.setOff(false)}>
          Use this tab
        </button>
      ) : (
        <span
          className="tab-chip on"
          data-testid="tab-chip"
          data-state="on"
          data-tip="The agent can ask to use this tab. Nothing is read before you allow it."
        >
          <span className="picker-text">{view.site}</span>
          <button
            type="button"
            className="attach-remove"
            data-testid="tab-chip-off"
            aria-label={`Do not use ${view.site}`}
            onClick={() => panel.setOff(true)}
          >
            ✕
          </button>
        </span>
      )}
    </div>
  )
}
