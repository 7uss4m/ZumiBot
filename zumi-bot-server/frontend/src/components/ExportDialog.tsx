import { useEffect, useRef, useState } from 'react'
import { exportFileName, type ExportFormat, type ExportOptions } from '@zumibot/shared/chatExport'
import { expiresIn, SHARE_TTL_LABEL, SHARE_TTLS, shareUrl, type ShareLink, type ShareTtl } from '@zumibot/shared/share'
import { api } from '../api'
import type { ChatMeta } from '@zumibot/shared/types'
import { nextTrapIndex } from '../net/folderPicker'
import { SearchSelect } from './SearchSelect'
import { copyPending, EXPORT_MIME, ExportError, fetchExport, pageZone, saveText } from '../net/chatExport'

interface Props {
  chat: Pick<ChatMeta, 'id' | 'title'>
  /** The agent message it was opened from: offers that reply alone. Null = the whole chat only. */
  item: string | null
  onClose: () => void
}

// The expiry picker is a `SearchSelect` button; its open menu is portalled out of the dialog and owns Esc and Tab.
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)'
const menuOpen = (): boolean => document.querySelector('.search-select-menu') !== null

type Mode = ExportFormat | 'link'

const FORMATS: { value: Mode; title: string; sub: string }[] = [
  { value: 'md', title: 'Markdown', sub: 'A .md file for GitHub, notes or docs.' },
  { value: 'html', title: 'Web page', sub: 'A .html file anyone can open in a browser.' },
  { value: 'link', title: 'Share link', sub: 'A page at a private link, until it expires.' }
]

const linkUrl = (l: ShareLink): string => shareUrl(window.location.origin, l.token)
const failure = (e: unknown, fallback: string): string => (e instanceof Error && e.message ? e.message : fallback)

/** Export: the chat, or one reply of it, as Markdown or a self-contained web page, to download or copy. */
export function ExportDialog({ chat, item, onClose }: Props) {
  const [mode, setMode] = useState<Mode>('md')
  const [ttl, setTtl] = useState<ShareTtl>('1d')
  const [links, setLinks] = useState<ShareLink[]>([])
  const [made, setMade] = useState<string | null>(null) // the link just created: its row is marked
  const [copiedLink, setCopiedLink] = useState<string | null>(null)
  const [steps, setSteps] = useState(false)
  const [reply, setReply] = useState(item !== null)
  const [busy, setBusy] = useState<'download' | 'copy' | 'share' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)

  const options = (f: ExportFormat): ExportOptions => ({ format: f, steps, item: reply ? item : null, timeZone: pageZone() })

  useEffect(() => {
    let live = true
    api.shares.list(chat.id).then(
      (l) => live && setLinks(l),
      () => undefined // the list is a convenience: the dialog still exports without it
    )
    return () => {
      live = false
    }
  }, [chat.id])

  const copyLink = (l: ShareLink): void => {
    navigator.clipboard.writeText(linkUrl(l)).then(
      () => setCopiedLink(l.id),
      () => setError('Could not copy. Select the link and copy it.')
    )
  }

  const share = (): void => {
    if (busy) return
    setBusy('share')
    setError(null)
    api.shares.create(chat.id, { item: reply ? item : null, steps, timeZone: pageZone(), ttl }).then(
      (l) => {
        setBusy(null)
        setLinks((prev) => [l, ...prev])
        setMade(l.id)
        copyLink(l)
      },
      (e: unknown) => {
        setBusy(null)
        setError(failure(e, 'Could not create the link. Try again.'))
      }
    )
  }

  const revoke = (l: ShareLink): void => {
    setError(null)
    api.shares.revoke(l.id).then(
      () => setLinks((prev) => prev.filter((x) => x.id !== l.id)),
      (e: unknown) => setError(failure(e, 'Could not revoke the link. Try again.'))
    )
  }

  const primary = (): void => (mode === 'link' ? share() : download())

  const download = (): void => {
    if (busy || mode === 'link') return
    const format = mode
    setBusy('download')
    setError(null)
    fetchExport(chat.id, options(format)).then(
      (text) => {
        saveText(exportFileName(chat.title, format, reply && item !== null), text, EXPORT_MIME[format])
        onClose()
      },
      (e: unknown) => {
        setBusy(null)
        setError(e instanceof ExportError ? e.message : 'Export failed. Try again.')
      }
    )
  }

  // Always Markdown: it pastes well into chat apps, issues and docs, where HTML source would not.
  const copy = (): void => {
    if (busy) return
    setBusy('copy')
    setError(null)
    setCopied(false)
    copyPending(fetchExport(chat.id, options('md'))).then(
      () => {
        setBusy(null)
        setCopied(true)
      },
      (e: unknown) => {
        setBusy(null)
        // Anything but the export's own failure is the clipboard refusing.
        setError(e instanceof ExportError ? e.message : 'Could not copy. Download it instead.')
      }
    )
  }

  const keys = useRef({ onClose, primary })
  keys.current = { onClose, primary }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || menuOpen()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        keys.current.onClose()
      } else if (e.key === 'Tab') {
        const els = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const to = nextTrapIndex(els.length, els.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (to !== null) {
          e.preventDefault()
          els[to].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('[data-testid="export-download"]')?.focus()
  }, [])

  return (
    <div className="modal-backdrop export-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
        aria-busy={busy !== null}
        data-testid="export-dialog"
      >
        <h2 id="export-title" className="modal-title">
          {item !== null ? 'Export reply' : 'Export chat'}
        </h2>
        <p className="export-for" dir="auto">
          {chat.title}
        </p>

        {item !== null && (
          <div className="export-scope" role="radiogroup" aria-label="What to export">
            <label>
              <input
                type="radio"
                name="export-scope"
                data-testid="export-scope-reply"
                checked={reply}
                disabled={busy !== null}
                onChange={() => setReply(true)}
              />
              This reply
            </label>
            <label>
              <input
                type="radio"
                name="export-scope"
                data-testid="export-scope-chat"
                checked={!reply}
                disabled={busy !== null}
                onChange={() => setReply(false)}
              />
              Whole chat
            </label>
          </div>
        )}

        <div className="clone-options export-formats" role="radiogroup" aria-label="Format">
          {FORMATS.map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              className="clone-option"
              data-testid={`export-format-${f.value}`}
              aria-checked={mode === f.value}
              aria-pressed={mode === f.value}
              disabled={busy !== null}
              onClick={() => setMode(f.value)}
            >
              <span className="clone-option-title">{f.title}</span>
              <span className="clone-option-sub">{f.sub}</span>
            </button>
          ))}
        </div>

        <label className="export-check">
          <input
            type="checkbox"
            data-testid="export-steps"
            checked={steps}
            disabled={busy !== null}
            onChange={(e) => setSteps(e.target.checked)}
          />
          Include tool steps and errors
        </label>
        <p className="clone-hint">
          Messages, answered questions and plans are always in. Side questions, to-dos and the chat's folder are not.
        </p>

        {mode === 'link' && (
          <>
            <div className="export-check">
              <span>Expires after</span>
              <SearchSelect
                aria-label="Expires after"
                data-testid="share-ttl"
                value={ttl}
                disabled={busy !== null}
                onChange={(v) => setTtl(v as ShareTtl)}
              >
                {SHARE_TTLS.map((t) => (
                  <option key={t} value={t}>
                    {SHARE_TTL_LABEL[t]}
                  </option>
                ))}
              </SearchSelect>
            </div>
            <p className="clone-hint">
              Anyone with the link can read it, without signing in. It shows the chat as it is now; later messages are not added.
            </p>
          </>
        )}

        {links.length > 0 && (
          <div className="share-links" data-testid="share-links">
            <h3 className="share-links-title">Share links</h3>
            <ul>
              {links.map((l) => (
                <li key={l.id} className={l.id === made ? 'share-link new' : 'share-link'} data-testid="share-link">
                  <input
                    readOnly
                    className="field share-link-url"
                    value={linkUrl(l)}
                    aria-label="Share link"
                    onFocus={(e) => e.target.select()}
                  />
                  <span className="share-link-meta">
                    {l.item === null ? 'Whole chat' : 'Reply'} · {expiresIn(l.expiresAt, Date.now())}
                  </span>
                  <button type="button" className="btn" data-testid="share-copy" onClick={() => copyLink(l)}>
                    {copiedLink === l.id ? 'Copied' : 'Copy'}
                  </button>
                  <button type="button" className="btn danger" data-testid="share-revoke" onClick={() => revoke(l)}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {error !== null && (
          <p className="clone-error" role="alert" data-testid="export-error">
            {error}
          </p>
        )}

        <div className="modal-buttons clone-buttons">
          {mode !== 'link' && (
            <button type="button" className="btn" data-testid="export-copy" disabled={busy !== null} onClick={copy}>
              {busy === 'copy' ? 'Copying…' : copied ? 'Copied' : 'Copy Markdown'}
            </button>
          )}
          <span className="modal-spacer" />
          <button type="button" className="btn" data-testid="export-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" data-testid="export-download" disabled={busy !== null} onClick={primary}>
            {busy === 'download' ? 'Exporting…' : busy === 'share' ? 'Creating…' : mode === 'link' ? 'Create link' : 'Download'}
          </button>
        </div>
      </div>
    </div>
  )
}
