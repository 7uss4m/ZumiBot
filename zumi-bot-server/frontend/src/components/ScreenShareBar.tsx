import { useScreenCapture } from '../useScreenCapture'

/** Over the composer while this tab holds a screen capture for the chat; Stop sharing also answers any look still waiting. */
export function ScreenShareBar({ chatId, pendingIds }: { chatId: string; pendingIds: readonly string[] }) {
  const capture = useScreenCapture()
  if (!capture.held(chatId)) return null
  return (
    <div className="screen-share-bar" data-testid="screen-share-bar" role="status">
      <span>Screen shared with this chat. Each look still needs your click.</span>
      <button type="button" className="btn small ghost" onClick={() => void capture.stop(chatId, pendingIds)}>
        Stop sharing
      </button>
    </div>
  )
}
