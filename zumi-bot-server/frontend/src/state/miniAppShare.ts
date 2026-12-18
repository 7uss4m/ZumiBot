import {
  mergeIssues,
  type MiniAppShareLink,
  type MiniAppShareReview,
  type ShareExposure,
  type ShareIssue
} from '@zumibot/shared/miniAppShare'

export interface ShareReportView {
  summary: string
  exposes: ShareExposure[]
  issues: ShareIssue[]
  hasHigh: boolean
  aiFailed: boolean
  liveLine: string | null
}

export const AI_FAILED_LINE = "The AI review didn't finish. Showing the scan only."
export const LIVE_LINE = 'Data keeps updating: future refreshes will show here too.'
export const LOCAL_LINK_NOTE = 'This link only opens on this computer'
export const DATA_PAUSED_TEXT = 'A data update looked like it contains a secret; shared links stopped sending data'

/** What the dialog shows for a review: scan issues always stay, merged with the AI's and sorted high first. */
export function reportView(review: MiniAppShareReview): ShareReportView {
  const ai = review.ai
  const aiFailed = 'error' in ai
  const issues = mergeIssues(review.scan, aiFailed ? [] : ai.issues)
  return {
    summary: aiFailed ? '' : ai.summary,
    exposes: aiFailed ? [] : ai.exposes,
    issues,
    hasHigh: issues.some((i) => i.severity === 'high'),
    aiFailed,
    liveLine: review.live ? LIVE_LINE : null
  }
}

/** A high issue needs the owner's tick before Share anyway works. */
export function canShare(view: Pick<ShareReportView, 'hasHigh'>, acknowledged: boolean): boolean {
  return !(view.hasHigh && !acknowledged)
}

/** The prompt put in the source chat's composer to fix the issues before sharing. */
export function fixMessage(title: string, issues: ShareIssue[]): string {
  const lines = issues.map((i) => `- [${i.severity}] ${i.title}: ${i.fix}`)
  return [`Before I share the mini-app "${title}", fix these security issues:`, ...lines].join('\n')
}

/** Plain words for a paused link: the badge for a code change, the banner line for data. */
export function pauseText(paused: MiniAppShareLink['paused']): string | null {
  if (paused === 'code') return 'Paused: code changed'
  if (paused === 'data') return DATA_PAUSED_TEXT
  return null
}

export const dataPaused = (links: readonly MiniAppShareLink[]): boolean => links.some((l) => l.paused === 'data')
