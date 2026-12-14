import {
  PEER_CAPS,
  PEER_DAILY_CAP_MAX,
  exposableAgentNames,
  isPeerLabel,
  normalizePeerLabel,
  type PeerOutboundView,
  type PeersView
} from '@zumibot/shared/peers'
import type { HubModule, HubState } from '@zumibot/shared/hub'
import type { AgentSummary } from '@zumibot/shared/types'

/** The agents Settings offers to a paired server: loadable, not Zumi Bot, not remote. The server checks the same rule again. */
export const exposableAgents = (agents: readonly AgentSummary[]): string[] => exposableAgentNames(agents).sort((a, b) => a.localeCompare(b))

/** Why a label cannot be used, or null. `taken`: the other labels of the same direction. */
export function labelError(label: string, taken: readonly string[]): string | null {
  if (label === '') return 'Give the server a label.'
  if (label.length > PEER_CAPS.labelMax) return `Use at most ${PEER_CAPS.labelMax} characters.`
  if (!isPeerLabel(label)) return 'Use lowercase letters, digits and dashes only.'
  if (taken.includes(label)) return 'Another server already has that label.'
  return null
}

/** What an outbound server's state means, or '' when all is well. */
export function outboundStateText(state: PeerOutboundView['state']): string {
  switch (state) {
    case 'ok':
      return ''
    case 'unreachable':
      return "Can't reach it"
    case 'revoked':
      return 'It removed this server'
    case 'version':
      return 'Update needed (versions differ)'
  }
}

/** "Expires in 10 min": a pair code's time left, rounded up so a live code never reads 0. */
export function inviteExpiresText(expiresAt: number, now: number): string {
  const left = expiresAt - now
  if (left <= 0) return 'Expired'
  return `Expires in ${Math.ceil(left / 60_000)} min`
}

/** The label to start from for a pair code: its host's first label, as a handle. '' for text that is no code. */
export function labelFromCode(code: string): string {
  const origin = code.split('#', 1)[0]
  let host: string
  try {
    host = new URL(origin).hostname
  } catch {
    return ''
  }
  return normalizePeerLabel(host.split('.')[0])
}

/** "Last used 3 min ago" style line for an inbound row; "Never used" before its first call. */
export function lastUsedText(at: number | null, now: number): string {
  if (at === null) return 'Never used'
  const min = Math.floor(Math.max(0, now - at) / 60_000)
  if (min < 1) return 'Last used just now'
  if (min < 60) return `Last used ${min} min ago`
  const h = Math.floor(min / 60)
  if (h < 48) return `Last used ${h} h ago`
  return `Last used ${Math.floor(h / 24)} days ago`
}

/** The host of a paired server's address, for its row; the address itself when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** A daily cap typed in a field: a whole number 1 to 1000, else null. */
export function parseDailyCap(text: string): number | null {
  if (!/^\d{1,4}$/.test(text.trim())) return null
  const n = Number(text)
  return n >= 1 && n <= PEER_DAILY_CAP_MAX ? n : null
}

// ---------- The hub (docs/architecture/hub.md) ----------

/** The servers that can be this one's hub: paired outbound and marked mine. */
export const hubCandidates = (view: PeersView | null): PeerOutboundView[] => (view ? view.outbound.filter((p) => p.mine) : [])

/** What the hub's state means for the user, or '' when it serves the board. */
export function hubStateText(state: HubState, label: string): string {
  switch (state) {
    case 'ok':
    case 'off':
      return ''
    case 'unreachable':
      return `Can't reach ${label}. The board shows what it last read and changes are refused until ${label} answers.`
    case 'revoked':
      return `${label} removed this server. Pair with it again.`
    case 'notMine':
      return `${label} doesn't hold this server as yours. Mark it as yours there, under "Servers that can ask this one".`
    case 'unsupported':
      return `${label} runs a version without the hub. Update it.`
  }
}

/** The hub's modules, all served now; one the hub did not list at its check stays on this server. */
export const HUB_MODULE_ROWS: { key: HubModule; label: string; ready: boolean }[] = [
  { key: 'board', label: 'Board (to-dos and cards)', ready: true },
  { key: 'workflows', label: 'Workflows (your watches stay with their chats)', ready: true },
  { key: 'routines', label: 'Routines (your watches stay with their chats)', ready: true },
  { key: 'apps', label: 'Apps (their chats stay where they are)', ready: true },
  { key: 'missions', label: "Missions (Night Shift, with the hub's agents; needs Board)", ready: true }
]
