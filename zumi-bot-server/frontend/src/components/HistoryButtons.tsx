import { useSyncExternalStore } from 'react'
import { appHistory } from '../net/appHistory'
import { isMac } from './WorkflowMenu'

/**
 * Back and Forward: they walk the chats and pages this tab visited, as the browser's own do. First in the top bar of
 * every view, so repeated clicks stay on one spot while the view changes. Hidden on a phone, which has its own Back.
 */
export function HistoryButtons() {
  const { canBack, canForward } = useSyncExternalStore(appHistory.subscribe, appHistory.getState)
  const mac = isMac()
  const button = (label: string, testId: string, path: string, tipKey: string, keys: string, on: boolean, go: () => void) => (
    <button
      type="button"
      className="head-btn"
      data-testid={testId}
      aria-label={label}
      aria-keyshortcuts={keys}
      data-tip={`${label} (${tipKey})`}
      // Not `disabled`: that would drop the keyboard's focus when the last step is taken.
      aria-disabled={!on}
      onClick={go}
    >
      <svg
        className="glyph"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={path} />
      </svg>
    </button>
  )
  return (
    <div className="history-btns">
      {button(
        'Back',
        'history-back',
        'M9.75 3.5 5.25 8l4.5 4.5',
        mac ? '⌘[' : 'Alt+←',
        mac ? 'Meta+[' : 'Alt+ArrowLeft',
        canBack,
        appHistory.back
      )}
      {button(
        'Forward',
        'history-forward',
        'M6.25 3.5 10.75 8l-4.5 4.5',
        mac ? '⌘]' : 'Alt+→',
        mac ? 'Meta+]' : 'Alt+ArrowRight',
        canForward,
        appHistory.forward
      )}
    </div>
  )
}
