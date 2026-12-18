import { desktopRow, desktopWorking } from '../state/desktopUpdate'
import { dismissMessage, dismissToast, startUpdate, useUpdate } from '../useUpdate'

/** "A new version is out", bottom right; What's new opens Settings › About. An error from Update is its own line. */
export function UpdateToast({ onWhatsNew }: { onWhatsNew: () => void }) {
  const { toast, message, desktopError, desktop, pending, reload } = useUpdate()
  const error = message ?? desktopError
  const progress = desktop && desktopWorking(desktop) ? desktopRow(desktop).line : null
  // A message alone shows too: after Local mode's restart the new server has not checked yet, so there is no version to
  // offer, but why the update failed must not wait for that check.
  if (toast === null && reload === null && error === null && progress === null) return null
  return (
    <div className="update-toast" role="status" data-testid="update-toast">
      {reload !== null && (
        <div className="update-toast-row" data-testid="update-toast-reload-row">
          <span className="update-toast-text">{reload}</span>
          <button type="button" className="btn small primary" data-testid="update-toast-reload" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      )}
      {toast !== null && (
        <div className="update-toast-row">
          <span className="update-toast-text">{toast.text}</span>
          <button
            type="button"
            className="btn small primary"
            data-testid="update-toast-install"
            disabled={pending}
            onClick={() => void startUpdate('install')}
          >
            Update
          </button>
          {toast.notes && (
            <button type="button" className="btn small" data-testid="update-toast-notes" onClick={onWhatsNew}>
              What's new
            </button>
          )}
          <button type="button" className="update-toast-x" aria-label="Dismiss" data-testid="update-toast-dismiss" onClick={dismissToast}>
            ✕
          </button>
        </div>
      )}
      {/* aria-live off: the toast is a live region, and it must not read out every percent. */}
      {progress !== null && (
        <div className="update-toast-row" aria-live="off" data-testid="update-toast-progress">
          <span className="update-toast-text">{progress}</span>
        </div>
      )}
      {error !== null && (
        <div className="update-toast-row update-toast-error" role="alert" data-testid="update-toast-error">
          <span className="update-toast-text">{error}</span>
          <button type="button" className="btn small" data-testid="update-toast-error-ok" onClick={dismissMessage}>
            OK
          </button>
        </div>
      )}
    </div>
  )
}
