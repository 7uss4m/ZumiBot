import { createApi } from './net/api'
import { islandBridge } from './net/island'
import { popoutBridge, popoutChatId } from './net/popout'
import { pickerHost } from './net/folderPickerHost'
import { panelPage, panelProtocols } from './net/panel'
import { createRpcClient } from './net/rpc'
import { redirectToLogin } from './net/signedOut'
import { panelError } from './state/panel'
import { PANEL_PAGE, PANEL_WS } from '@zumibot/shared/webPanel'

const url = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${panelPage ? PANEL_WS : '/ws'}`

const client = createRpcClient({
  url,
  ...(panelPage ? { protocols: () => panelProtocols() } : {}),
  // The side panel's own page signs itself in again through the extension, and drafts are kept as for a sign-in.
  onSignedOut: () => (panelPage ? redirectToLogin(() => location.replace(PANEL_PAGE)) : redirectToLogin())
})
export const rpc: typeof client = panelPage
  ? {
      ...client,
      call: (method, args) =>
        client.call(method, args).catch((e: unknown) => {
          throw panelError(e)
        })
    }
  : client

// A half-open socket fires no close: after sleep or a network change the page would show connected while every call hangs.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') rpc.checkAlive()
})
window.addEventListener('online', () => rpc.checkAlive())

export const api = createApi(rpc, {
  fetch: (...a) => fetch(...a),
  // The island and popout windows get only their own bridge: their pages never have the main window's.
  desktop:
    islandBridge || panelPage || popoutChatId !== null
      ? null
      : ((window as unknown as { zumibotDesktop?: import('@zumibot/shared/desktop').DesktopBridge }).zumibotDesktop ?? null),
  fileOpener: islandBridge ?? popoutBridge,
  openWindow: (u) => void window.open(u, '_blank', 'noopener'),
  folderPicker: (start) => pickerHost.open(start),
  setBeforeUnload: (handler) => {
    window.onbeforeunload = handler
  }
})
