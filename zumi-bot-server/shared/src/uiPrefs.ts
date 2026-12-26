/** Look-and-feel switches kept on the server, so every device and Chrome's side panel follow one choice. All are on by default. */
export interface UiPrefs {
  snow: boolean // falling snow behind the pages
  undoSend: boolean // hold a sent message a few seconds, with an Undo pill
  timeLeft: boolean // the "~2 min left" guess while an agent works
}
export const UI_PREFS = ['snow', 'undoSend', 'timeLeft'] as const satisfies readonly (keyof UiPrefs)[]

/** A stored value: only the switches the user has set, each a boolean. */
export function uiPrefsOf(v: unknown): Partial<UiPrefs> {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const out: Partial<UiPrefs> = {}
  for (const k of UI_PREFS) if (typeof o[k] === 'boolean') out[k] = o[k]
  return out
}
