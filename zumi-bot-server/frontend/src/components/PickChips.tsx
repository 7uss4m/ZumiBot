import { useState } from 'react'
import { pickShotName, shotUrl, type PickChip, type PickMark, type PickRole } from '@zumibot/shared/picks'
import { attachmentUrl } from '@zumibot/shared/attachments'

const ROLE_LABEL: Record<PickRole, string> = { target: 'Target', reference: 'Reference' }
const NO_IMAGE = 'This agent cannot take images'

// A crop that fails to load (the shot is gone) leaves the chip text-only.
function PickThumb({ url }: { url: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return null
  return <img className="pick-thumb" src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
}

/** Element picked in the Browser panel, waiting in the composer: click the role to switch it, ✕ to drop it. */
export function DraftPicks({
  chatId,
  picks,
  onRole,
  onRemove
}: {
  chatId: string
  picks: PickChip[]
  onRole: (id: string, role: PickRole) => void
  onRemove: (id: string) => void
}) {
  if (picks.length === 0) return null
  return (
    <div className="draft-attachments draft-picks" data-testid="draft-picks">
      {picks.map((p) => {
        const other: PickRole = p.role === 'target' ? 'reference' : 'target'
        return (
          <span key={p.id} className="pick-chip" data-testid="draft-pick" data-role={p.role}>
            <PickThumb url={shotUrl(chatId, pickShotName(p.id, 'before'))} />
            <button
              type="button"
              className="pick-role"
              data-testid="pick-role"
              aria-label={`${ROLE_LABEL[p.role]}: switch to ${ROLE_LABEL[other]}`}
              data-tip={`Switch to ${ROLE_LABEL[other]}`}
              onClick={() => onRole(p.id, other)}
            >
              {ROLE_LABEL[p.role]}
            </button>
            <span className="picker-text" data-tip={`${p.label}\n${p.page}`}>
              {p.label}
            </span>
            <button
              type="button"
              className="attach-remove"
              data-testid="draft-pick-remove"
              aria-label={`Remove ${p.label}`}
              data-tip="Remove"
              onClick={() => onRemove(p.id)}
            >
              ✕
            </button>
          </span>
        )
      })}
    </div>
  )
}

/** The elements a sent message pointed at, above its bubble. The image the agent got is shown when it has one. */
export function SentPicks({ chatId, picks }: { chatId: string; picks: PickMark[] }) {
  if (picks.length === 0) return null
  return (
    <div className="sent-attachments sent-picks" data-testid="sent-picks">
      {picks.map((p) => (
        <span key={p.id} className="pick-chip sent" data-testid="sent-pick" data-role={p.role}>
          <PickThumb url={p.attachmentId ? attachmentUrl(chatId, p.attachmentId) : shotUrl(chatId, pickShotName(p.id, 'before'))} />
          <span className="pick-role static">{ROLE_LABEL[p.role]}</span>
          <span className="picker-text" data-tip={`${p.label}\n${p.page}`}>
            {p.label}
          </span>
          {p.noImage && (
            <span className="pick-note" data-testid="pick-no-image" data-tip={NO_IMAGE}>
              no image
            </span>
          )}
        </span>
      ))}
    </div>
  )
}
