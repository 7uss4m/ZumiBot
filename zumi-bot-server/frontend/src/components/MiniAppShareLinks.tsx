import { useState } from 'react'
import { miniAppShareUrl, type MiniAppShareLink } from '@zumibot/shared/miniAppShare'
import { expiresIn } from '@zumibot/shared/share'
import { api } from '../api'
import { useMiniAppShares } from '../net/useMiniAppShares'
import { dataPaused, pauseText } from '../state/miniAppShare'

const failure = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)
export const miniAppLinkUrl = (l: MiniAppShareLink): string => miniAppShareUrl(window.location.origin, l.token)

/** Live share links of a Mini-App: Copy and Revoke, and Resume for a link paused by a code change. */
export function MiniAppShareLinks({
  links,
  made,
  onResume,
  onError
}: {
  links: readonly MiniAppShareLink[]
  made?: string | null
  onResume?: (link: MiniAppShareLink) => void
  onError: (message: string) => void
}) {
  const [copied, setCopied] = useState<string | null>(null)
  if (links.length === 0) return null

  const copy = (l: MiniAppShareLink): void => {
    navigator.clipboard.writeText(miniAppLinkUrl(l)).then(
      () => setCopied(l.id),
      () => onError('Could not copy. Select the link and copy it.')
    )
  }
  const revoke = (l: MiniAppShareLink): void => {
    api.miniapps.revokeShare(l.id).catch((e: unknown) => onError(failure(e, 'Could not revoke the link. Try again.')))
  }

  return (
    <div className="share-links" data-testid="miniapp-share-links">
      <h3 className="share-links-title">Shared links</h3>
      <ul>
        {links.map((l) => {
          const badge = l.paused === 'code' ? pauseText('code') : null
          return (
            <li key={l.id} className={l.id === made ? 'share-link new' : 'share-link'} data-testid="miniapp-share-link">
              <input
                readOnly
                className="share-link-url"
                value={miniAppLinkUrl(l)}
                aria-label="Share link"
                onFocus={(e) => e.target.select()}
              />
              <span className="share-link-meta">
                {expiresIn(l.expiresAt, Date.now())}
                {badge !== null && (
                  <span className="miniapp-share-badge" data-testid="miniapp-share-paused">
                    {badge}
                  </span>
                )}
                {l.paused === 'data' && <span className="miniapp-share-badge">Paused: data</span>}
              </span>
              {l.paused === 'code' && onResume ? (
                <button type="button" className="btn" data-testid="miniapp-share-resume" onClick={() => onResume(l)}>
                  Resume
                </button>
              ) : (
                <button type="button" className="btn" data-testid="miniapp-share-copy" onClick={() => copy(l)}>
                  {copied === l.id ? 'Copied' : 'Copy'}
                </button>
              )}
              <button type="button" className="btn danger" data-testid="miniapp-share-revoke" onClick={() => revoke(l)}>
                Revoke
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Under the header: the paused-data banner, then the live links. Nothing when the app has no links. */
export function MiniAppShareArea({
  appId,
  onReview,
  onResume,
  onError
}: {
  appId: string
  onReview: () => void
  onResume: (link: MiniAppShareLink) => void
  onError: (e: unknown) => void
}) {
  const { links } = useMiniAppShares(appId)
  const [sure, setSure] = useState(false)
  if (links.length === 0) return null
  return (
    <div className="miniapp-share-area" data-testid="miniapp-share-area">
      {dataPaused(links) && (
        <div className="miniapp-share-banner" role="alert" data-testid="miniapp-share-banner">
          <span>{pauseText('data')}</span>
          <button type="button" className="btn small" data-testid="miniapp-share-banner-review" onClick={onReview}>
            Review
          </button>
          <button
            type="button"
            className="btn small danger"
            data-testid="miniapp-share-banner-resume"
            onClick={() => {
              if (!sure) return setSure(true)
              setSure(false)
              api.miniapps.resumeData(appId).catch(onError)
            }}
          >
            {sure ? 'Yes, send the new data' : 'Resume anyway'}
          </button>
        </div>
      )}
      <MiniAppShareLinks links={links} onResume={onResume} onError={(m) => onError(new Error(m))} />
    </div>
  )
}
