import { keepFocus } from '../media'

export type RewriteView = { state: 'loading' } | { state: 'ready'; text: string } | { state: 'error'; message: string }

/** Haiku's rewrite of the draft, over the box: nothing is sent until the user takes it and presses Send. */
export function RewriteStrip({ view, onUse, onDismiss }: { view: RewriteView; onUse: () => void; onDismiss: () => void }) {
  return (
    <div className="rewrite-strip" data-testid="rewrite-strip" data-state={view.state} aria-live="polite">
      <div className="rewrite-strip-body">
        <span className="rewrite-strip-name">{view.state === 'loading' ? 'Rewriting your draft…' : 'Rewritten draft'}</span>
        {view.state === 'ready' && (
          <div className="rewrite-strip-text" data-testid="rewrite-text">
            {view.text}
          </div>
        )}
        {view.state === 'error' && (
          <span className="rewrite-strip-error" role="alert">
            {view.message}
          </span>
        )}
      </div>
      <div className="rewrite-strip-actions">
        {view.state === 'ready' && (
          <button type="button" className="rewrite-use" data-testid="rewrite-use" onMouseDown={keepFocus} onClick={onUse}>
            Use rewrite
          </button>
        )}
        <button type="button" className="rewrite-dismiss" data-testid="rewrite-dismiss" onMouseDown={keepFocus} onClick={onDismiss}>
          {view.state === 'ready' ? 'Keep mine' : view.state === 'loading' ? 'Cancel' : 'Close'}
        </button>
      </div>
    </div>
  )
}
