// Media files an agent's reply names (a rendered video, a voice-over): shown under the message as a player with a Download.

export type MediaKind = 'video' | 'audio'

/** Extension → kind and the Content-Type the server answers with. Nothing else is ever served. */
export const MEDIA_TYPES: Readonly<Record<string, { kind: MediaKind; mime: string }>> = {
  mp4: { kind: 'video', mime: 'video/mp4' },
  m4v: { kind: 'video', mime: 'video/mp4' },
  mov: { kind: 'video', mime: 'video/quicktime' },
  webm: { kind: 'video', mime: 'video/webm' },
  mkv: { kind: 'video', mime: 'video/x-matroska' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' },
  wav: { kind: 'audio', mime: 'audio/wav' },
  ogg: { kind: 'audio', mime: 'audio/ogg' },
  opus: { kind: 'audio', mime: 'audio/ogg' },
  flac: { kind: 'audio', mime: 'audio/flac' }
}

/** At most this many cards per message: a reply listing a folder of clips should not start dozens of players. */
export const MEDIA_PER_MESSAGE = 6

export const MEDIA_ROUTE = '/api/media/'

/** A file the server found for a path the reply named. `path` is the reply's spelling, the key for the URL. */
export interface MediaFile {
  path: string
  name: string
  size: number
  kind: MediaKind
}

export function mediaTypeOf(path: string): { kind: MediaKind; mime: string } | null {
  const dot = path.lastIndexOf('.')
  if (dot < 0 || dot < path.lastIndexOf('/')) return null
  return MEDIA_TYPES[path.slice(dot + 1).toLowerCase()] ?? null
}

const EXT = Object.keys(MEDIA_TYPES).join('|')
// Inline code may hold spaces (`out/my clip.mp4`); bare text may not.
const CODE_RE = new RegExp('`([^`\\n]+\\.(?:' + EXT + '))`', 'gi')
const BARE_RE = new RegExp('(?:^|[\\s(\\[<"\'])((?:~|\\.{1,2})?/?[^\\s`\'"()<>\\[\\]]+\\.(?:' + EXT + '))(?=$|[\\s)\\]>"\'.,:;!?])', 'gim')

/**
 * Paths of media files a reply names, in order, once each. Links (`https://…`) are left out: only files on the server's disk
 * are looked up. Fenced code is skipped, since a command that writes `out.mp4` is not the finished file.
 */
export function mediaPaths(text: string): string[] {
  const prose = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '')
  const found: { at: number; path: string }[] = []
  for (const m of prose.matchAll(CODE_RE)) found.push({ at: m.index, path: m[1]!.trim() })
  const noCode = prose.replace(/`[^`\n]*`/g, (s) => ' '.repeat(s.length))
  for (const m of noCode.matchAll(BARE_RE)) found.push({ at: m.index + m[0].length - m[1]!.length, path: m[1]! })
  found.sort((a, b) => a.at - b.at)
  const out: string[] = []
  for (const { path } of found) {
    if (path.includes('://') || out.includes(path)) continue
    out.push(path)
    if (out.length === MEDIA_PER_MESSAGE) break
  }
  return out
}

/** The URL that plays (or, with download, saves) a file the reply named; the server resolves it against the chat's folder. */
export function mediaUrl(chatId: string, path: string, download = false): string {
  return `${MEDIA_ROUTE}${encodeURIComponent(chatId)}?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`
}
