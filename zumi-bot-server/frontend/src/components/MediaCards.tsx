import { formatSize } from '@zumibot/shared/attachments'
import { mediaUrl } from '@zumibot/shared/media'
import { useMediaFiles } from '../useMediaFiles'

/**
 * Players for the videos and audio a reply names (a render's `out/final.mp4`), with a Download, so a file made on the server
 * can be watched and saved from the chat. Only files in the chat's own folder are found (see core/media/mediaFiles.ts).
 */
export function MediaCards({ chatId, text }: { chatId: string | null; text: string }) {
  const files = useMediaFiles(chatId, text)
  if (!chatId || files.length === 0) return null
  return (
    <div className="media-cards">
      {files.map((f) => (
        <figure key={f.path} className={`media-card media-${f.kind}`} data-testid="media-card">
          {f.kind === 'video' ? (
            // metadata only: a chat with several renders must not download them all on open.
            <video src={mediaUrl(chatId, f.path)} controls preload="metadata" playsInline />
          ) : (
            <audio src={mediaUrl(chatId, f.path)} controls preload="metadata" />
          )}
          <figcaption className="media-card-bar">
            <span className="media-card-name" data-tip={f.path}>
              {f.name}
            </span>
            <span className="media-card-size">{formatSize(f.size)}</span>
            <a className="btn media-card-download" href={mediaUrl(chatId, f.path, true)} download={f.name}>
              Download
            </a>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}
