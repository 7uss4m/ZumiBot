import {
  EXTENSION_ORIGIN,
  PANEL_PAGE,
  PANEL_PROTOCOL,
  PANEL_TICKET,
  shellMessage,
  type PanelMessage,
  type ShellMessage
} from '@zumibot/shared/webPanel'

// This page as Chrome's side panel (docs/architecture/chrome-extension.md): framed by our extension, on the panel's own cookie
// and socket. Every message goes to, and is taken from, that one extension only.

/** Whether this page is the side panel's, read once at load. */
export const panelPage: boolean = typeof location !== 'undefined' && location.pathname === PANEL_PAGE

// `entered` only tells the sign-in page a loop; kept, a later sign-in would read as one.
if (panelPage) history.replaceState(null, '', PANEL_PAGE)

export const tellShell = (m: PanelMessage): void => {
  if (panelPage && parent !== window) parent.postMessage(m, EXTENSION_ORIGIN)
}

export function onShell(cb: (m: ShellMessage) => void): () => void {
  const listen = (e: MessageEvent): void => {
    if (e.origin !== EXTENSION_ORIGIN || e.source !== parent) return
    const m = shellMessage(e.data)
    if (m) cb(m)
  }
  window.addEventListener('message', listen)
  return () => window.removeEventListener('message', listen)
}

/** The subprotocols of the next socket: a framed page's socket carries no cookie, so each one is opened with its own ticket. */
export async function panelProtocols(get: typeof fetch = fetch): Promise<string[] | null> {
  const res = await get(PANEL_TICKET, { method: 'POST', cache: 'no-store' })
  if (res.status === 401) return null
  if (!res.ok) throw new Error('no ticket')
  return [PANEL_PROTOCOL, ((await res.json()) as { ticket: string }).ticket]
}
