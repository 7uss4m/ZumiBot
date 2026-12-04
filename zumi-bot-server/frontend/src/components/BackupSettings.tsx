import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BACKUP_DOWNLOAD_ROUTE, backupFileName, type BackupStatus, type RestoreSummary } from '@zumibot/shared/backup'
import { api } from '../api'
import { errorMessage } from '../errors'
import { BackupUploadError, backupStatus, uploadBackup } from '../net/backup'
import { RESTORE_WARNING, busyPrompt, homeWarning, percent, restoreSettled, resultLine, sizeLabel, summaryLine } from '../state/backup'
import { ConfirmDialog } from './ConfirmDialog'

type Step =
  | { kind: 'idle' }
  | { kind: 'uploading'; name: string; sent: number; total: number }
  | { kind: 'checking' }
  | { kind: 'ready'; summary: RestoreSummary }
  | { kind: 'busy'; summary: RestoreSummary; prompt: string }
  | { kind: 'restarting'; id: string }

const POLL_MS = 2000

/** Settings › Backup: download the data folder and ~/.claude as a zip, or restore one here (docs/architecture/backup.md). */
export function BackupSettings() {
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<BackupStatus | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    void backupStatus().then(setStatus)
    return () => abort.current?.abort()
  }, [])

  const choose = async (file: File): Promise<void> => {
    setError(null)
    const ctl = new AbortController()
    abort.current = ctl
    setStep({ kind: 'uploading', name: file.name, sent: 0, total: file.size })
    try {
      const id = await uploadBackup(file, (sent) => setStep({ kind: 'uploading', name: file.name, sent, total: file.size }), ctl.signal)
      setStep({ kind: 'checking' })
      setStep({ kind: 'ready', summary: await api.backup.inspect(id) })
    } catch (e) {
      if (ctl.signal.aborted) return
      setError(e instanceof BackupUploadError ? e.message : errorMessage(e))
      setStep({ kind: 'idle' })
    } finally {
      if (abort.current === ctl) abort.current = null
    }
  }

  const restore = async (summary: RestoreSummary, force: boolean): Promise<void> => {
    setError(null)
    try {
      const r = await api.backup.restore(summary.id, { force })
      if ('busy' in r) return setStep({ kind: 'busy', summary, prompt: busyPrompt(r.busy) })
      setStep({ kind: 'restarting', id: summary.id })
    } catch (e) {
      setError(errorMessage(e))
      setStep({ kind: 'ready', summary })
    }
  }

  const cancel = (): void => {
    abort.current?.abort()
    if (step.kind === 'ready' || step.kind === 'busy') void api.backup.cancel(step.summary.id).catch(() => undefined)
    setStep({ kind: 'idle' })
    setError(null)
  }

  const last = resultLine(status?.last ?? null)
  const working = step.kind !== 'idle'
  return (
    <div data-testid="settings-backup">
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Download a backup</span>
            <span className="set-hint">
              One zip with your chats, rooms, to-dos, routines, workflows, settings and the vault (still locked by its key), plus your
              agents, skills, agent memory and Claude Code session logs from ~/.claude. It leaves out the vault key, the audit log, this
              server's sign-in and what only works on this machine. Keep it somewhere safe: it holds your whole chat history.
            </span>
          </span>
          {/* A plain link: the browser streams the zip to disk, however large, instead of holding it in the page. */}
          <a className="btn" href={BACKUP_DOWNLOAD_ROUTE} download={backupFileName(new Date())} data-testid="backup-download">
            Download backup
          </a>
        </div>
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Restore from a backup</span>
            <span className="set-hint">
              Replaces this server's data with a backup's, for example to move to another machine. The vault opens only with the vault key
              of the server that made the backup: copy that key here too (npm run sync's key step does it).
            </span>
          </span>
          <button type="button" className="btn" disabled={working} onClick={() => input.current?.click()} data-testid="backup-choose">
            Choose backup…
          </button>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            hidden
            data-testid="backup-file"
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void choose(f)
            }}
          />
        </div>
        {step.kind === 'uploading' && (
          <div className="set-block" data-testid="backup-progress">
            <p className="set-hint">
              Uploading {step.name}: {sizeLabel(step.sent)} of {sizeLabel(step.total)} ({percent(step.sent, step.total)}%)
            </p>
            <progress max={step.total || 1} value={step.sent} />
            <div className="set-actions">
              <button type="button" className="btn small" onClick={cancel}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {step.kind === 'checking' && (
          <div className="set-block">
            <p className="set-hint">Checking the backup…</p>
          </div>
        )}
        {(step.kind === 'ready' || step.kind === 'busy') && (
          <div className="set-block" data-testid="backup-summary">
            <p className="set-hint">{summaryLine(step.summary)}</p>
            {homeWarning(step.summary) && <p className="set-note bad">{homeWarning(step.summary)}</p>}
            <p className="set-hint">{RESTORE_WARNING}</p>
            <div className="set-actions">
              <button type="button" className="btn danger" onClick={() => void restore(step.summary, false)} data-testid="backup-restore">
                Restore and restart
              </button>
              <button type="button" className="btn" onClick={cancel}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {error && (
          <div className="set-block">
            <p className="set-note bad" role="alert" data-testid="backup-error">
              {error}
            </p>
          </div>
        )}
        {last && !working && (
          <div className="set-block">
            <p className={last.bad ? 'set-note bad' : 'set-hint'} data-testid="backup-last">
              {last.text}
            </p>
          </div>
        )}
      </div>
      {step.kind === 'busy' && (
        <ConfirmDialog
          title="Restore now?"
          message={step.prompt}
          buttons={[
            { label: 'Cancel', value: 'no' },
            { label: 'Restore anyway', value: 'yes', danger: true }
          ]}
          onResolve={(v) => {
            if (v === 'yes') void restore(step.summary, true)
            else setStep({ kind: 'ready', summary: step.summary })
          }}
        />
      )}
      {step.kind === 'restarting' && <RestoringOverlay id={step.id} />}
    </div>
  )
}

/** Covers the app across the restart; reloads once the server's status names this restore. */
function RestoringOverlay({ id }: { id: string }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const root = document.getElementById('root')
    if (root) root.inert = true
    let stop = false
    const started = Date.now()
    const poll = async (): Promise<void> => {
      while (!stop) {
        await new Promise((r) => setTimeout(r, POLL_MS))
        if (Date.now() - started > 90_000) setSlow(true)
        const s = await backupStatus()
        // The old server answers until it stops; only a status written by the new start settles it.
        if (s && restoreSettled(id, s)) return location.reload()
      }
    }
    void poll()
    return () => {
      stop = true
      if (root) root.inert = false
    }
  }, [id])
  return createPortal(
    <div className="updating-overlay" role="status" aria-live="polite" data-testid="restoring-overlay">
      <div className="spinner" aria-hidden="true" />
      <p className="updating-title">Restoring the backup…</p>
      <p className="updating-sub">ZumiBot restarts to finish. This page reloads when it is back.</p>
      {slow && (
        <p className="updating-sub">
          This is taking longer than expected. A server with nothing to restart it (no desktop app, systemd, Docker or launchd) needs to be
          started again by hand; the restore is applied when it starts.{' '}
          <button type="button" className="btn small" autoFocus onClick={() => location.reload()}>
            Reload
          </button>
        </p>
      )}
    </div>,
    document.body
  )
}
