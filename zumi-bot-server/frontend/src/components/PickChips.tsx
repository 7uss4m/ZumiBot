import { useState } from 'react'
import { pickShotName, shotUrl, type PickChip, type PickMark, type PickRole } from '@zumibot/shared/picks'
import { attachmentUrl } from '@zumibot/shared/attachments'
import { isLocal, type LocalPick } from '../state/draftPicks'
import { sentText, type DraftPick } from '../state/webPick'

const ROLE_LABEL: Record<PickRole, string> = { target: 'Target', reference: 'Reference' }
const NO_IMAGE = 'This agent cannot take images'
const WITHHELD = 'You left the picture out'

// A crop that fails to load (the shot is gone) leaves the chip text-only.
function PickThumb({ url }: { url: string }) {
  const [broken, setBroken] = useState(false)
  if (broken) return null
  return <img className="pick-thumb" src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
}

type LocalChange = Partial<Pick<DraftPick, 'picture' | 'text'>>

/** What a click in the user's own Chrome will send, all of it, with its two switches. Nothing has left the browser yet. */
function LocalPickCard({ p, onChange }: { p: LocalPick; onChange: (patch: LocalChange) => void }) {
  const { local } = p
  const picture = local.picture && local.shot !== null
  return (
    <div className="pick-local" data-testid="pick-local">
      {picture && <img src={local.shot!} alt="The picked element" />}
      <div className="pick-local-row">
        <label>
          <input
            type="checkbox"
            data-testid="pick-picture"
            checked={picture}
            disabled={local.shot === null}
            onChange={(e) => onChange({ picture: e.target.checked })}
          />{' '}
          Picture
        </label>
        <label>
          <input type="checkbox" data-testid="pick-words" checked={local.text} onChange={(e) => onChange({ text: e.target.checked })} />{' '}
          Words
        </label>
      </div>
      {!local.text && picture && <p>The picture still shows the words. Turn it off too to leave them out.</p>}
      <p>Sent with your message, and nothing else of the page:</p>
      <pre data-testid="pick-sent">{sentText(local)}</pre>
    </div>
  )
}

/** Element picked in the Browser panel, waiting in the composer: click the role to switch it, ✕ to drop it. */
export function DraftPicks({
  chatId,
  picks,
  onRole,
  onRemove,
  onLocal
}: {
  chatId: string
  picks: PickChip[]
  onRole: (id: string, role: PickRole) => void
  onRemove: (id: string) => void
  /** The switches of a pick from the user's own Chrome (the side panel). */
  onLocal?: (id: string, patch: LocalChange) => void
}) {
  const [open, setOpen] = useState<string | null>(null)
  if (picks.length === 0) return null
  const opened = picks.filter(isLocal).find((p) => p.id === open)
  return (
    <div className="draft-attachments draft-picks" data-testid="draft-picks">
      {picks.map((p) => {
        const other: PickRole = p.role === 'target' ? 'reference' : 'target'
        return (
          <span key={p.id} className="pick-chip" data-testid="draft-pick" data-role={p.role}>
            {!isLocal(p) ? (
              <PickThumb url={shotUrl(chatId, pickShotName(p.id, 'before'))} />
            ) : p.local.picture && p.local.shot ? (
              <PickThumb url={p.local.shot} />
            ) : null}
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
            {isLocal(p) ? (
              <button
                type="button"
                className="picker-text"
                data-testid="pick-open"
                aria-expanded={open === p.id}
                data-tip="What is sent"
                onClick={() => setOpen(open === p.id ? null : p.id)}
              >
                {p.label}
              </button>
            ) : (
              <span className="picker-text" data-tip={`${p.label}\n${p.page}`}>
                {p.label}
              </span>
            )}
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
      {opened && <LocalPickCard p={opened} onChange={(patch) => onLocal?.(opened.id, patch)} />}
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
          {!p.withheld && (
            <PickThumb url={p.attachmentId ? attachmentUrl(chatId, p.attachmentId) : shotUrl(chatId, pickShotName(p.id, 'before'))} />
          )}
          <span className="pick-role static">{ROLE_LABEL[p.role]}</span>
          <span className="picker-text" data-tip={`${p.label}\n${p.page}`}>
            {p.label}
          </span>
          {p.noImage && (
            <span className="pick-note" data-testid="pick-no-image" data-tip={p.withheld ? WITHHELD : NO_IMAGE}>
              no image
            </span>
          )}
        </span>
      ))}
    </div>
  )
}
