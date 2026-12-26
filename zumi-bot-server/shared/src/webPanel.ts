import { isTabKey, parseTabCommand, parseTabOffer, parseTabResult, type TabCommand, type TabOffer, type TabResult } from './webTab'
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
export type PanelMessage =
  | { type: 'tab-begin'; key: string; agent: string }
  | { type: 'tab-run'; key: string; id: string; command: TabCommand }
  | { type: 'tab-end'; key: string }
  | { type: 'code' }
  | { type: 'ready' }
  | { type: 'pick' }
  | { type: 'cancel' }
/** What the shell tells the page. `picked` holds one element, still only in the browser's memory. */
export type ShellMessage =
  | { type: 'tab'; offer: TabOffer | null }
  | { type: 'tab-result'; id: string; result: TabResult }
  | { type: 'tab-ended'; key: string; code: 'stopped' | 'closed' | 'moved' }
  | { type: 'code'; code: string }
  | { type: 'picking'; on: boolean }
  | { type: 'picked'; pick: unknown }
  | { type: 'note'; text: string }

const typeOf = (v: unknown): unknown => (v && typeof v === 'object' ? (v as { type?: unknown }).type : undefined)

export function panelMessage(v: unknown): PanelMessage | null {
  const type = typeOf(v)
  if (v && typeof v === 'object') {
    const m = v as Record<string, unknown>
    const exact = (ks: string[]) => Object.keys(m).every((k) => ks.includes(k))
    if (type === 'tab-begin')
      return exact(['type', 'key', 'agent']) && isTabKey(m.key) && typeof m.agent === 'string' && m.agent.length <= 1024
        ? { type, key: m.key, agent: m.agent }
        : null
    if (type === 'tab-end') return exact(['type', 'key']) && isTabKey(m.key) ? { type, key: m.key } : null
    if (type === 'tab-run') {
      const command = parseTabCommand(m.command)
      return exact(['type', 'key', 'id', 'command']) &&
        isTabKey(m.key) &&
        typeof m.id === 'string' &&
        m.id.length > 0 &&
        m.id.length <= 1024 &&
        command
        ? { type, key: m.key, id: m.id, command }
        : null
    }
  }
  return type === 'code' || type === 'ready' || type === 'pick' || type === 'cancel' ? { type } : null
}

export function shellMessage(v: unknown): ShellMessage | null {
  if (v && typeof v === 'object') {
    const m = v as Record<string, unknown>
    const exact = (ks: string[]) => Object.keys(m).every((k) => ks.includes(k))
    if (m.type === 'tab') {
      const offer = parseTabOffer(m.offer)
      return exact(['type', 'offer']) && (m.offer === null || offer) ? { type: 'tab', offer } : null
    }
    if (m.type === 'tab-result') {
      const result = parseTabResult(m.result)
      return exact(['type', 'id', 'result']) && typeof m.id === 'string' && m.id.length > 0 && m.id.length <= 1024 && result
        ? { type: 'tab-result', id: m.id, result }
        : null
    }
    if (m.type === 'tab-ended')
      return exact(['type', 'key', 'code']) && isTabKey(m.key) && (m.code === 'stopped' || m.code === 'closed' || m.code === 'moved')
        ? { type: 'tab-ended', key: m.key, code: m.code }
        : null
  }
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
