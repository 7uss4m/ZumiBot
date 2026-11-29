import type { DesktopBridge } from '@zumibot/shared/desktop'
import { api } from './api'
import { islandBridge } from './net/island'
import { popoutBridge } from './net/popout'
import { grabFrame } from './net/screenGrab'
import { ScreenCapture, uploadScreenFrame } from './net/screenShare'

const bridge = (): DesktopBridge | null => (window as unknown as { zumibotDesktop?: DesktopBridge }).zumibotDesktop ?? null

// The open chats' items live in App's state; it registers how to read a chat's waiting looks.
let pendingLooks: (chatId: string) => readonly string[] = () => []
export const setPendingLooks = (fn: (chatId: string) => readonly string[]): void => {
  pendingLooks = fn
}

/** The page's one capture store: a card scrolled away, or a chat switched away from, keeps its stream until the chat stops. */
export const screenCapture = new ScreenCapture({
  getDisplayMedia: () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }),
  grab: grabFrame,
  upload: (chatId, requestId, frame, meta) => uploadScreenFrame((...a) => fetch(...a), chatId, requestId, frame, meta),
  answer: (chatId, requestId, kind) => api.screenAnswer(chatId, requestId, kind),
  now: () => Date.now(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id as number),
  pendingIds: (chatId) => pendingLooks(chatId),
  // The island and a chat's popout have no zumibotDesktop, only their own bridge.
  shellSourceKind: () => bridge()?.screenSourceKind?.() ?? islandBridge?.screenSourceKind?.() ?? popoutBridge?.screenSourceKind?.()
})

// Closing the page ends the capture; the browser would otherwise keep showing its sharing indicator until it noticed.
window.addEventListener('pagehide', () => screenCapture.stopAll())

/** Whether this page can ask for a screen at all: not a phone, and not a shell that predates the capture handler. */
export const canShareScreen = (): boolean => typeof navigator.mediaDevices?.getDisplayMedia === 'function' && !screenCapture.unsupported()
