// Share your screen: an agent asks to see the user's real screen, and the user approves each frame.

export const SCREEN_SERVER = 'zumibot_screen'
export const SCREEN_LOOK_TOOL = 'screen_look'
export const SCREEN_TOOL_NAME = `mcp__${SCREEN_SERVER}__${SCREEN_LOOK_TOOL}`

export const SCREEN_REASON_MAX = 200
// Longest edge of a shared frame, in pixels.
export const SCREEN_MAX_EDGE = 1920
// Pause between Share and the capture, so the user can move windows out of the shot.
export const SCREEN_COUNTDOWN_MS = 3000

// What the shared source is, as far as the client can tell; a browser tab counts as a window.
export type ScreenSurfaceKind = 'window' | 'monitor' | 'unknown'
export const SCREEN_SURFACES: readonly ScreenSurfaceKind[] = ['window', 'monitor', 'unknown']
// Longest source name the server keeps; the client sends at most SCREEN_SOURCE_SEND_MAX characters.
export const SCREEN_SOURCE_MAX = 120
export const SCREEN_SOURCE_SEND_MAX = 200
export const SCREEN_SOURCE_HEADER = 'x-screen-source'
export const SCREEN_SURFACE_HEADER = 'x-screen-surface'

export type ScreenStatus = 'pending' | 'shared' | 'denied' | 'stopped' | 'expired' | 'interrupted'

export interface ScreenRequest {
  id: string
  chatId: string
  turnId: string
  agent: string
  reason: string
  createdAt: number
  status: ScreenStatus
  // Size of the frame the agent got; set once shared.
  width?: number
  height?: number
  // The name of the window or screen the user shared (a name only, never the frame); set once shared, when known.
  source?: string
}

// Controls, format and default-ignorable characters (bidi, zero-width, tags, variation selectors), separators, lone surrogates.
const HIDDEN_SOURCE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{DI}\p{Cs}]/gu

/** A source name the agent and the card may show: whitespace collapsed, nothing hidden, at most SCREEN_SOURCE_MAX characters. Empty means no name. */
export function cleanScreenSource(raw: string): string {
  const text = raw.replace(/\s+/gu, ' ').replace(HIDDEN_SOURCE, '').replace(/\s+/gu, ' ').trim()
  return Array.from(text).slice(0, SCREEN_SOURCE_MAX).join('').trim()
}

export type ScreenFrameMime = 'image/png' | 'image/jpeg'

export const SCREEN_ROW_SHARED = 'Screen shared.'
export const SCREEN_ROW_NOT_SHARED = 'Screen not shared.'

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!
const be32 = (b: Uint8Array, at: number) => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0

// Reads the size from the header alone, so the server never decodes a frame the client sent.
export function screenImageInfo(bytes: Uint8Array): { mime: ScreenFrameMime; width: number; height: number } | null {
  if (bytes.length >= 8 && PNG_SIGNATURE.every((v, i) => bytes[i] === v)) {
    // 8 signature + 4 length + 4 "IHDR" + 4 width + 4 height.
    if (bytes.length < 24) return null
    const ihdr = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!)
    if (ihdr !== 'IHDR') return null
    return { mime: 'image/png', width: be32(bytes, 16), height: be32(bytes, 20) }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2
    while (at + 4 <= bytes.length) {
      if (bytes[at] !== 0xff) return null
      const marker = bytes[at + 1]!
      // Fill bytes between segments.
      if (marker === 0xff) {
        at += 1
        continue
      }
      if (marker === 0xc0 || marker === 0xc2) {
        // length 2, precision 1, height 2, width 2.
        if (at + 9 > bytes.length) return null
        return { mime: 'image/jpeg', width: be16(bytes, at + 7), height: be16(bytes, at + 5) }
      }
      at += 2 + be16(bytes, at + 2)
    }
  }
  return null
}

// What the agent reads when no frame comes back. These texts are fixed: no user input reaches the agent.
export function screenResultText(status: Exclude<ScreenStatus, 'pending' | 'shared'> | 'unavailable'): string {
  switch (status) {
    case 'denied':
      return 'The user did not share their screen.'
    case 'stopped':
      return 'The user stopped sharing.'
    case 'expired':
      return 'No answer from the user in time.'
    default:
      return 'Screen sharing is unavailable in this run.'
  }
}
