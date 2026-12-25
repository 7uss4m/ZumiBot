import { passwordProblem } from '@zumibot/shared/password'
import {
  PREVIEW_ACK_TEXT,
  PREVIEW_DOWN_TEXT,
  PREVIEW_SETUP_TEXT,
  PREVIEW_PUBLIC_TTLS,
  previewSlotsFullText,
  type PreviewMode,
  type PreviewView,
  type PublicTtl
} from '@zumibot/shared/preview'

export function chipView(
  p: PreviewView | undefined,
  mode: PreviewMode,
  port: number | null,
  slotsInUse = 0
): { label: string; action: 'open' | 'setup' | 'none'; note: string | null } {
  const label = port === null ? '' : `:${port}`
  if (port === null) return { label, action: 'none', note: null }
  if (mode === 'off') return { label, action: 'setup', note: PREVIEW_SETUP_TEXT }
  if (mode === 'port' && p?.url === null) return { label, action: 'none', note: previewSlotsFullText(slotsInUse) }
  return { label, action: mode === 'direct' || p?.url ? 'open' : 'none', note: p?.state === 'down' ? PREVIEW_DOWN_TEXT : null }
}

export function publicDialogView(input: {
  ttl: PublicTtl | null
  ack: boolean
  password: string
  publicVia?: 'proxy' | 'tunnel' | null
  tunnelAvailable?: boolean
}): {
  canSubmit: boolean
  error: string | null
} {
  const error =
    input.publicVia === 'tunnel' && !input.tunnelAvailable
      ? 'cloudflared not found'
      : !input.ttl || !PREVIEW_PUBLIC_TTLS.includes(input.ttl)
        ? 'Choose an expiry.'
        : !input.ack
          ? PREVIEW_ACK_TEXT
          : input.password
            ? passwordProblem(input.password)
            : null
  return { canSubmit: error === null, error }
}

export function linkRows(p: PreviewView, now: number): { id: string; createdAt: number; expiresText: string; canRevoke: boolean }[] {
  return p.publicLinks.map((l) => ({
    id: l.id,
    createdAt: l.createdAt,
    expiresText: l.revoked ? 'Revoked' : l.expiresAt <= now ? 'Expired' : `Expires in ${Math.ceil((l.expiresAt - now) / 60000)} min`,
    canRevoke: !l.revoked && l.expiresAt > now
  }))
}

export function previewOfferView(
  offer: { processId: string; previewId: string },
  previews: PreviewView[],
  publicVia: 'proxy' | 'tunnel' | null,
  tunnelAvailable: boolean
) {
  const preview = previews.find((p) => p.id === offer.previewId && p.processId === offer.processId && p.main)
  return {
    preview,
    ended: !preview,
    canOpen: preview?.state === 'live' && Boolean(preview.url),
    publicReason: !preview
      ? 'Ended'
      : preview.state !== 'live'
        ? PREVIEW_DOWN_TEXT
        : !publicVia
          ? PREVIEW_SETUP_TEXT
          : publicVia === 'tunnel' && !tunnelAvailable
            ? 'cloudflared not found'
            : null
  }
}
