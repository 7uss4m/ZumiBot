import type { UiPrefs } from '@zumibot/shared/uiPrefs'
import { changeUiPref, useUiPref } from '../state/uiPrefs'

const TEXT: Record<keyof UiPrefs, { label: string; hint: string; testid: string }> = {
  snow: { label: 'Falling snow', hint: 'Light snow drifting over every page.', testid: 'snow' },
  undoSend: {
    label: 'Undo send',
    hint: 'After Send, an Undo pill shows for 5 seconds. Click it and the message goes back into the box before the turn starts.',
    testid: 'undo-send-switch'
  },
  timeLeft: {
    label: 'Time left',
    hint: 'While an agent works, show a guess of how long is left, like “~2 min left”, based on its past replies.',
    testid: 'time-left-switch'
  }
}

/** One look-and-feel switch, in Settings and in Chrome's side panel: a change shows on every device. */
export function UiPrefSwitch({ name }: { name: keyof UiPrefs }) {
  const on = useUiPref(name)
  const { label, hint, testid } = TEXT[name]
  return (
    <label className="set-row">
      <span className="set-text">
        <span className="set-label">{label}</span>
        <span className="set-hint">{hint}</span>
      </span>
      <input
        type="checkbox"
        role="switch"
        className="switch"
        data-testid={testid}
        checked={on}
        onChange={(e) => void changeUiPref(name, e.target.checked)}
      />
    </label>
  )
}
