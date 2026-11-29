import { splitSrc } from '../state/splitView'

/** The second chat of split view: that chat's popout page, with a close button over its header. */
export function SplitPane({ chatId, onClose }: { chatId: string; onClose: () => void }) {
  return (
    <section className="split-pane" data-testid="split-pane" aria-label="Split view">
      <iframe className="split-frame" key={chatId} src={splitSrc(chatId)} aria-label="Split view chat" />
      <button
        type="button"
        className="split-close"
        data-testid="split-close"
        aria-label="Close split view"
        data-tip="Close split view"
        onClick={onClose}
      >
        ×
      </button>
    </section>
  )
}
