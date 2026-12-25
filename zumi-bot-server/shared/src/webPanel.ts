// ZumiBot in Chrome's side panel (docs/architecture/chrome-extension.md): the extension's panel is a shell around `/panel`, a page
// of the user's own server. This file is what the shell, the page and the server agree on.

/** Fixed by the `key` in the extension's manifest: the only thing that may frame the panel page. */
export const EXTENSION_ID = 'jnhknboapbhcdphbfnnleokopjcplmkf'
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`

export const PANEL_PAGE = '/panel'
export const PANEL_ENTER = '/panel/enter'
export const PANEL_ENTER_SCRIPT = '/panel/enter.js'
export const PANEL_TICKET = '/panel/ticket'
export const PANEL_WS = '/panel/ws'
/** The socket's subprotocol; the ticket is offered as a second one, since a framed page's socket carries no cookie. */
export const PANEL_PROTOCOL = 'zumibot-panel'

/** `__Host-` over https, as the session's own: no other host can plant it. */
export const panelCookieName = (secure: boolean): string => (secure ? '__Host-cb_panel' : 'cb_panel')

const SECRET_RE = /^[A-Za-z0-9_-]{43}$/
export const isPanelSecret = (v: unknown): v is string => typeof v === 'string' && SECRET_RE.test(v)

/** What the page tells the shell. */
export type PanelMessage = { type: 'code' } | { type: 'ready' } | { type: 'pick' } | { type: 'cancel' }
/** What the shell tells the page. `picked` holds one element, still only in the browser's memory. */
export type ShellMessage =
  { type: 'code'; code: string } | { type: 'picking'; on: boolean } | { type: 'picked'; pick: unknown } | { type: 'note'; text: string }

const typeOf = (v: unknown): unknown => (v && typeof v === 'object' ? (v as { type?: unknown }).type : undefined)

export function panelMessage(v: unknown): PanelMessage | null {
  const type = typeOf(v)
  return type === 'code' || type === 'ready' || type === 'pick' || type === 'cancel' ? { type } : null
}

export function shellMessage(v: unknown): ShellMessage | null {
  const m = v as { code?: unknown; on?: unknown; pick?: unknown; text?: unknown }
  switch (typeOf(v)) {
    case 'code':
      return isPanelSecret(m.code) ? { type: 'code', code: m.code } : null
    case 'picking':
      return { type: 'picking', on: m.on === true }
    case 'picked':
      return m.pick && typeof m.pick === 'object' ? { type: 'picked', pick: m.pick } : null
    case 'note':
      return typeof m.text === 'string' ? { type: 'note', text: m.text } : null
    default:
      return null
  }
}
