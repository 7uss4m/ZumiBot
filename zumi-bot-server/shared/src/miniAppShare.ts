/** Live share links for Mini-Apps: a running app at /share/app/<token>, after a security review. */
import { isShareToken } from './share'

export const MINIAPP_SHARE_ROUTE = '/share/app/'
/** Live links per server: each keeps a review and its state on disk. */
export const MINIAPP_SHARE_MAX = 100
/** How long a finished review can be used to create a link. */
export const MINIAPP_REVIEW_TTL_MS = 1_800_000
/** How often the UI re-checks a link's review while the dialog is open. */
export const MINIAPP_SHARE_POLL_MS = 30_000

export type ShareSeverity = 'high' | 'medium' | 'low'

export interface ShareIssue {
  severity: ShareSeverity
  title: string
  detail: string // never holds a full secret: scan details carry the masked match
  fix: string
  source: 'scan' | 'ai'
  where?: 'code' | 'data'
  fp?: string // scan only: stable key of the finding (title, mask, hash of the match); never the match
}

export interface ShareExposure {
  what: string
  detail: string
}

export interface MiniAppShareReview {
  reviewId: string
  appId: string
  codeHash: string
  createdAt: number
  live: boolean
  scan: ShareIssue[]
  ai: { summary: string; exposes: ShareExposure[]; issues: ShareIssue[] } | { error: string }
}

export interface MiniAppShareLink {
  id: string // names the link for Revoke; never opens the page
  token: string
  appId: string
  title: string
  createdAt: number
  expiresAt: number
  paused: null | 'code' | 'data' // code changed since review, or new sensitive data appeared
  reviewedHash: string
  dataFindings: string[] // fingerprints of the data findings the owner accepted
}

export interface MiniAppShareTheme {
  tokens: Record<string, string>
  dark: boolean
}

export function isMiniAppShareLink(v: unknown): v is MiniAppShareLink {
  if (typeof v !== 'object' || v === null) return false
  const s = v as Record<string, unknown>
  return (
    typeof s.id === 'string' &&
    typeof s.token === 'string' &&
    typeof s.appId === 'string' &&
    typeof s.title === 'string' &&
    typeof s.createdAt === 'number' &&
    typeof s.expiresAt === 'number' &&
    (s.paused === null || s.paused === 'code' || s.paused === 'data') &&
    typeof s.reviewedHash === 'string' &&
    Array.isArray(s.dataFindings) &&
    s.dataFindings.every((f) => typeof f === 'string')
  )
}

/** The token (and the `data` sub-route) a /share/app/ path names, or null. */
export function parseMiniAppSharePath(pathname: string): { token: string; sub: '' | 'data' } | null {
  if (!pathname.startsWith(MINIAPP_SHARE_ROUTE)) return null
  const [token, sub, ...rest] = pathname.slice(MINIAPP_SHARE_ROUTE.length).split('/')
  if (!isShareToken(token) || rest.length > 0) return null
  if (sub === undefined) return { token, sub: '' }
  return sub === 'data' ? { token, sub: 'data' } : null
}

export function miniAppShareUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}${MINIAPP_SHARE_ROUTE}${token}`
}

const RANK: Record<ShareSeverity, number> = { high: 0, medium: 1, low: 2 }

/** High first; Array.sort is stable, so order within a level is kept. */
export function sortIssues(issues: ShareIssue[]): ShareIssue[] {
  return [...issues].sort((a, b) => RANK[a.severity] - RANK[b.severity])
}

/** Every scan issue stays (an app aimed at the AI reviewer can't hide one); an AI issue with a scan title is dropped. */
export function mergeIssues(scan: ShareIssue[], ai: ShareIssue[]): ShareIssue[] {
  const seen = new Set(scan.map((i) => i.title.toLowerCase()))
  return sortIssues([...scan, ...ai.filter((i) => !seen.has(i.title.toLowerCase()))])
}
