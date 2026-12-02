import type { Attachment } from '@zumibot/shared/types'
import { attachmentUrl } from '@zumibot/shared/attachments'
import { sentItems, viewer } from '../state/viewer'
import { AttachmentThumb } from './Attachments'

/**
 * The images a tool run captured, as thumbnails under it: outside the fold, so a screenshot shows the moment it is taken.
 * A click opens the in-app viewer, with the run's other captures a step away.
 */
export function ToolImages({ chatId, images }: { chatId: string; images: Attachment[] }) {
  if (images.length === 0) return null
  const open = (i: number): void => viewer.open(sentItems(chatId, images), i)
  return (
    <div className="tool-images" data-testid="tool-images">
      {images.map((a, i) => (
        <span key={a.id} className="tool-image" data-testid="tool-image">
          <AttachmentThumb sent url={attachmentUrl(chatId, a.id)} name={a.name} onOpen={() => open(i)} />
        </span>
      ))}
    </div>
  )
}
