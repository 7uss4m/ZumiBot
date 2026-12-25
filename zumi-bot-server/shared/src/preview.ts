/** Live preview links: an agent's dev server on its own subdomain or port origin. Pure, shared by both sides. */

export type PreviewMode = 'subdomain' | 'port' | 'direct' | 'off'
export type PublicTtl = '1h' | '4h' | 'process'
export const PREVIEW_PUBLIC_TTLS: readonly PublicTtl[] = ['1h', '4h', 'process']

/** Never carries the token or its hash. */
export interface PublicLinkView {
  id: string
  createdAt: number
  expiresAt: number
  hasPassword: boolean
  revoked: boolean
}

export interface PreviewView {
  id: string
  processId: string
  chatId: string
  port: number
  main: boolean
  state: 'live' | 'down'
  /** Private copy link `<origin>/preview/<id>`; direct mode `http://127.0.0.1:<port>`; off: null. */
  url: string | null
  publicLinks: PublicLinkView[]
}

export interface PreviewList {
  mode: PreviewMode
  publicVia: 'proxy' | 'tunnel' | null
  tunnelAvailable: boolean
  slotsInUse: number
  slotsFree: boolean
  previews: PreviewView[]
}

export const PREVIEW_LIMITS = {
  perProcess: 3,
  server: 20,
  slots: 20,
  publicPerPreview: 5,
  codeMs: 60_000,
  cookieMs: 12 * 3600_000,
  scanFastMs: 1000,
  scanFastForMs: 60_000,
  scanSlowMs: 10_000,
  probeMs: 1000
} as const

/** Node and Chrome inspector ports are not web apps. */
export const INSPECTOR_PORTS = [9229, 9230]

export const PREVIEW_ENDED_TEXT = 'This preview has ended.'
export const PREVIEW_BLOCKED_TEXT = 'Not available on a public preview.'
export const PREVIEW_DOWN_TEXT = "The dev server isn't answering. It may be restarting."
export const PREVIEW_ACK_TEXT = 'I understand anyone with this link can use the running app.'
export const PREVIEW_SETUP_TEXT = 'Set up preview links'
export const previewSlotsFullText = (n: number): string => `No preview slot free (${n} in use)`

const LABEL_RE = /^[a-z2-7]{26}$/
export const isPreviewLabel = (s: string): boolean => LABEL_RE.test(s)

export interface PreviewHostConfig {
  domain: string | null
  slots: readonly number[]
  originHost: string
  /** The origin's explicit port, null for the scheme default. */
  originPort: number | null
}
export type PreviewHost =
  { kind: 'tunnel'; linkId: string } | { kind: 'label'; label: string } | { kind: 'slot'; slot: number } | { kind: 'previewOther' }

const bare = (h: string): string => h.replace(/\.$/, '')

/** null: not a preview host. previewOther: under the preview domain or on a slot port, but malformed. */
export function parsePreviewHost(host: string, cfg: PreviewHostConfig): PreviewHost | null {
  const m = /^(.*?)(?::(\d{1,5}))?$/.exec(host.trim().toLowerCase())
  const name = bare(m?.[1] ?? '')
  const port = m?.[2] ? Number(m[2]) : null
  const originHost = bare(cfg.originHost.toLowerCase())
  // No port, the origin's own port, or the scheme default when the origin has none.
  const onOriginPort = port === null || port === cfg.originPort || (cfg.originPort === null && (port === 443 || port === 80))
  if (cfg.domain) {
    const domain = bare(cfg.domain.toLowerCase())
    const suffix = '.' + domain
    if (name === domain || name.endsWith(suffix)) {
      if (!onOriginPort || name === domain) return { kind: 'previewOther' }
      const label = name.slice(0, -suffix.length)
      return isPreviewLabel(label) ? { kind: 'label', label } : { kind: 'previewOther' }
    }
  }
  // The ZumiBot origin itself is never a preview, even when it shares a host with slot ports.
  if (name === originHost && onOriginPort) return null
  if (cfg.slots.length > 0 && name === originHost && port !== null) {
    return cfg.slots.includes(port) ? { kind: 'slot', slot: port } : { kind: 'previewOther' }
  }
  return null
}

/** "9100-9109" to its ports; null when reversed, over the slot limit or outside 1024-65535. */
export function parseSlotRange(raw: string): number[] | null {
  const m = /^\s*(\d{1,5})\s*-\s*(\d{1,5})\s*$/.exec(raw)
  if (!m) return null
  const from = Number(m[1])
  const to = Number(m[2])
  if (from > to || from < 1024 || to > 65535 || to - from + 1 > PREVIEW_LIMITS.slots) return null
  return Array.from({ length: to - from + 1 }, (_, i) => from + i)
}

const BLOCKED_PREFIXES = ['/@fs/', '/@id/__x00__', '/__open-in-editor', '/__inspect']

/** Dev-server file reads and editor hooks must not reach a public visitor, even percent-encoded. */
export function isPublicBlockedPath(rawPath: string): boolean {
  // Split the raw input first: an encoded %3F or %23 is path text, not a query start.
  let p = rawPath.split(/[?#]/)[0]
  for (let i = 0; i < 3; i++) {
    let next: string
    try {
      next = decodeURIComponent(p)
    } catch {
      return true
    }
    if (next === p) break
    p = next
  }
  if (p.includes('\\') || p.split(/[/?#]/).some((segment) => segment === '.' || segment === '..')) return true
  // Still changing after 3 passes: layered encoding, treat as hostile.
  try {
    if (decodeURIComponent(p) !== p) return true
  } catch {
    return true
  }
  p = p.replace(/\/+/g, '/')
  return BLOCKED_PREFIXES.some((b) => p.startsWith(b))
}

const TTL_MS: Record<'1h' | '4h', number> = { '1h': 3600_000, '4h': 4 * 3600_000 }

/** A public link never outlives its process. */
export function publicExpiry(now: number, ttl: PublicTtl, processUntil: number): number {
  return ttl === 'process' ? processUntil : Math.min(now + TTL_MS[ttl], processUntil)
}

export const PREVIEW_TUNNEL_MISSING = 'cloudflared not found'
export const PREVIEW_TUNNEL_TIMEOUT = "Couldn't open a tunnel"
