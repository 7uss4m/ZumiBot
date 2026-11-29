import { SCREEN_MAX_EDGE, SCREEN_SOURCE_SEND_MAX, type ScreenStatus, type ScreenSurfaceKind } from '@zumibot/shared/screen'
import type { ChatItem } from '@zumibot/shared/types'

export type ScreenSurface = 'window' | 'monitor' | 'browser' | 'unknown'

/** Long edge at most SCREEN_MAX_EDGE, aspect kept, whole pixels, never scaled up. */
export function frameSize(w: number, h: number): { width: number; height: number } {
  const scale = Math.min(1, SCREEN_MAX_EDGE / Math.max(w, h))
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

export interface ScreenFrameMeta {
  /** The track's label, trimmed and cut, not yet encoded; absent when it names nothing (empty, or a raw source id). */
  source?: string
  surface: ScreenSurfaceKind
}

const RAW_SOURCE_ID = /^(screen|window|web-contents-media-stream):/

/** What the server is told about the shared source: the track's label (when it is a name) and the kind of surface. */
export function frameMeta(label: string | undefined, surface: ScreenSurface): ScreenFrameMeta {
  const kind: ScreenSurfaceKind = surface === 'browser' ? 'window' : surface
  const trimmed = (label ?? '').trim()
  if (trimmed === '' || RAW_SOURCE_ID.test(trimmed)) return { surface: kind }
  // By code point, so the cut never leaves half of a surrogate pair (encodeURIComponent throws on one).
  const source = Array.from(trimmed).slice(0, SCREEN_SOURCE_SEND_MAX).join('')
  return { source, surface: kind }
}

/** The headers that carry the meta; the name is URI-encoded so any text is a valid header value. */
export function metaHeaders(meta: ScreenFrameMeta): Record<string, string> {
  const headers: Record<string, string> = { 'X-Screen-Surface': meta.surface }
  if (meta.source) {
    try {
      headers['X-Screen-Source'] = encodeURIComponent(meta.source)
    } catch {
      // A lone surrogate in the label: no name rather than a failed upload.
    }
  }
  return headers
}

/** A window (or a browser tab, which is one window) is shown as it is at the click; a whole screen gets a countdown so the user can switch first. */
export const needsCountdown = (surface: ScreenSurface): boolean => surface !== 'window' && surface !== 'browser'

/** Why a page cannot share: a desktop shell (the main window or the island) that predates the capture handler needs an update; a browser without it is not on a computer. */
export const noDisplayMediaNote = (inDesktopShell: boolean): string =>
  inDesktopShell ? 'Update the desktop app to share your screen.' : 'Screen sharing needs a computer.'

export type CardView = {
  kind: 'share' | 'allow' | 'noDisplayMedia' | 'counting' | 'done'
  canDeny: boolean
  secondsLeft?: number
  outcome?: string
}

const OUTCOME: Record<Exclude<ScreenStatus, 'pending' | 'shared'>, string> = {
  denied: 'Not shared',
  stopped: 'Stopped',
  expired: 'No answer',
  interrupted: 'Cancelled'
}

/** What a screen request card offers: Share screen on the first look, Allow once this tab holds the capture, a countdown while one runs. */
export function cardView(input: {
  status: ScreenStatus
  hasDisplayMedia: boolean
  held: boolean
  countingDown: number | null
  width?: number
  height?: number
  source?: string
}): CardView {
  if (input.status === 'shared') {
    const size = input.width && input.height ? ` ${input.width}×${input.height}` : ''
    const name = input.source ? ` "${input.source}"` : ''
    return { kind: 'done', canDeny: false, outcome: `Shared${name}${size}` }
  }
  if (input.status !== 'pending') return { kind: 'done', canDeny: false, outcome: OUTCOME[input.status] }
  // Cancel is the countdown's own button, so Deny is not offered next to it.
  if (input.countingDown !== null) return { kind: 'counting', canDeny: false, secondsLeft: input.countingDown }
  if (!input.hasDisplayMedia) return { kind: 'noDisplayMedia', canDeny: true }
  return { kind: input.held ? 'allow' : 'share', canDeny: true }
}

/** The looks still waiting for an answer; they count as waiting like an approval card, and Stop sharing answers them. */
export const screenPending = (items: readonly ChatItem[]): Extract<ChatItem, { type: 'screen-request' }>[] =>
  items.filter((i): i is Extract<ChatItem, { type: 'screen-request' }> => i.type === 'screen-request' && i.request.status === 'pending')
