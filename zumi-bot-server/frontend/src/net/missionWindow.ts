import type { DesktopBridge } from '@zumibot/shared/desktop'
import { MISSION_POPOUT } from '@zumibot/shared/appPaths'

/** The kind of message a pop-out sends its opener tab to open a chat. */
export const OPEN_CHAT_KIND = 'zumibot:openChat'

/** A desktop shell without `openMission` cannot pop out: it denies `window.open`, so the button is hidden there. */
export const canPopOutMission = (desktop: DesktopBridge | null): boolean => !desktop || !!desktop.openMission

/** Pop out: the shell's own window, else a browser popup of the pop-out page. Call only when `canPopOutMission`. */
export function popOutMission(desktop: DesktopBridge | null, open: typeof window.open): void {
  if (desktop?.openMission) return desktop.openMission()
  if (desktop) return
  open(MISSION_POPOUT, 'zumibot-mission', 'popup')
}

export interface PopoutEnv {
  desktop: DesktopBridge | null
  opener: Window | null
  origin: string
  toast(t: string): void
  /** No main window to hand the chat to: open it in this window. */
  openHere(chatId: string): void
}

// Reading a cross-origin window's location throws, so a tab that navigated away from ZumiBot counts as gone.
function liveSameOrigin(opener: Window | null, origin: string): opener is Window {
  if (!opener) return false
  try {
    return !opener.closed && opener.location.origin === origin
  } catch {
    return false
  }
}

/** A tile click in the pop-out: the main window opens the chat; the pop-out stays. */
export function openFromPopout(chatId: string, env: PopoutEnv): void {
  if (env.desktop?.missionOpenChat) return env.desktop.missionOpenChat(chatId)
  if (!liveSameOrigin(env.opener, env.origin)) return env.openHere(chatId)
  env.opener.postMessage({ kind: OPEN_CHAT_KIND, chatId }, env.origin)
  // Browsers often refuse to focus another tab from a popup, so the toast says where the chat went.
  env.opener.focus()
  env.toast('Opened in your ZumiBot tab')
}

/** The chat a pop-out asked this (main) window to open, or null for any other message. */
export function openChatFromMessage(e: { origin: string; data: unknown }, origin: string): string | null {
  if (e.origin !== origin || typeof e.data !== 'object' || e.data === null) return null
  const d = e.data as { kind?: unknown; chatId?: unknown }
  return d.kind === OPEN_CHAT_KIND && typeof d.chatId === 'string' && d.chatId !== '' ? d.chatId : null
}
