import { SearchSelect } from './SearchSelect'
import { useEffect, useRef, useState } from 'react'
import type { TeleportOptions } from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { nextTrapIndex } from '../net/folderPicker'
import { formatBytes } from '../state/diagnostics'
import {
  canMove,
  checkSentences,
  firstTarget,
  moveLabel,
  readyText,
  targetKey,
  targetNote,
  type CheckState,
  type TeleportMode
} from '../state/teleport'

interface Props {
  chat: ChatMeta
  mode: TeleportMode
  onClose: () => void
  onOpenPeers: () => void
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)'

/** Move to another server, and Bring back: the server, what stands in the way or will be missing there, and the ignored files. */
export function TeleportDialog({ chat, mode, onClose, onOpenPeers }: Props) {
  const away = mode === 'back' ? chat.teleport?.peer : undefined
  const [options, setOptions] = useState<TeleportOptions | null>(null)
  const [to, setTo] = useState<{ id: string; dir: 'out' | 'in'; label: string } | null>(away ?? null)
  const [check, setCheck] = useState<CheckState>({ state: 'checking' })
  const [folder, setFolder] = useState('')
  const [asked, setAsked] = useState('') // the folder the shown check was made with
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [again, setAgain] = useState(0)
  const dialog = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (mode === 'back') return
    let live = true
    api.teleport.options(chat.id).then(
      (o) => {
        if (!live) return
        setOptions(o)
        setTo(firstTarget(o.targets, chat.teleport))
      },
      (e: unknown) => live && setError(errorMessage(e))
    )
    return () => {
      live = false
    }
  }, [chat.id, mode])

  const refusal = options?.refusal ?? null
  const key = to && refusal === null ? targetKey(to) : null
  useEffect(() => {
    if (key === null || !to) return
    let live = true
    setCheck({ state: 'checking' })
    api.teleport.check(chat.id, { id: to.id, dir: to.dir }, asked || undefined).then(
      (c) => {
        if (!live) return
        setCheck({ state: 'done', check: c })
        setTicked((cur) => new Set(c.ignored.map((f) => f.path).filter((p) => cur.has(p))))
      },
      (e: unknown) => live && setCheck({ state: 'failed', error: errorMessage(e) })
    )
    return () => {
      live = false
    }
  }, [chat.id, key, asked, again])

  const keys = useRef({ onClose, busy })
  keys.current = { onClose, busy }
  useEffect(() => {
    dialog.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.defaultPrevented) return // an open list over the dialog had the key
      if (e.key === 'Escape') {
        if (document.querySelector('.search-select-menu')) return // closes the open list only
        e.preventDefault()
        if (!keys.current.busy) keys.current.onClose()
      } else if (e.key === 'Tab') {
        const items = Array.from(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        const next = nextTrapIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey)
        if (next !== null) {
          e.preventDefault()
          items[next].focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const go = (): void => {
    if (!to || !canMove(check)) return
    setBusy(true)
    setError(null)
    const o = { ignored: [...ticked], ...(asked ? { folder: asked } : {}) }
    const started = mode === 'back' ? api.teleport.bringBack(chat.id, o) : api.teleport.move(chat.id, { id: to.id, dir: to.dir }, o)
    started.then(onClose, (e: unknown) => {
      setBusy(false)
      setError(errorMessage(e))
    })
  }

  const found = check.state === 'done' ? check.check : null
  const there = mode === 'back' ? 'this server' : (to?.label ?? '')
  const none = mode === 'move' && options !== null && refusal === null && options.targets.length === 0
  const toggle = (path: string, on: boolean): void =>
    setTicked((cur) => {
      const next = new Set(cur)
      if (on) next.add(path)
      else next.delete(path)
      return next
    })

  return (
    <div className="modal-backdrop clone-backdrop" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div
        ref={dialog}
        tabIndex={-1}
        className="modal clone-dialog teleport-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="teleport-title"
        aria-busy={busy}
        data-testid="teleport-dialog"
      >
        <h2 id="teleport-title" className="modal-title">
          {mode === 'back' ? `Bring back from ${to?.label ?? ''}` : 'Move to another server'}
        </h2>
        <div className="clone-body">
          <p className="clone-keeps">
            {mode === 'back'
              ? 'The chat, its worktree and its unsaved changes come back here, and the agent carries on here.'
              : 'The chat, its worktree and its unsaved changes go there, and the agent carries on there. You can bring it back the same way.'}
          </p>
          {refusal !== null && (
            <p className="teleport-line block" role="alert" data-testid="teleport-refusal">
              {refusal}
            </p>
          )}
          {none && (
            <p className="teleport-line" data-testid="teleport-none">
              No server can take this chat yet. Pair one in Settings › Peers and mark it as yours. A server that paired with this one must
              also be allowed to move chats.
            </p>
          )}
          {mode === 'move' && refusal === null && options !== null && options.targets.length > 0 && (
            <>
              <label className="clone-label" htmlFor="teleport-to">
                Server
              </label>
              <SearchSelect
                id="teleport-to"
                className="field"
                data-testid="teleport-to"
                disabled={busy}
                value={to ? targetKey(to) : ''}
                onChange={(v) => {
                  setTo(options.targets.find((t) => targetKey(t) === v) ?? null)
                  setFolder('')
                  setAsked('')
                }}
              >
                {options.targets.map((t) => (
                  <option key={targetKey(t)} value={targetKey(t)}>
                    {targetNote(t) ? `${t.label} (${targetNote(t)})` : t.label}
                  </option>
                ))}
              </SearchSelect>
            </>
          )}
          {key !== null && check.state === 'checking' && (
            <p className="teleport-line checking" role="status" data-testid="teleport-checking">
              <span className="spinner" aria-hidden="true" /> Checking what {there} has…
            </p>
          )}
          {key !== null && check.state === 'failed' && (
            <p className="teleport-line block" role="alert" data-testid="teleport-check-error">
              {check.error}{' '}
              <button type="button" className="btn small" onClick={() => setAgain((n) => n + 1)}>
                Try again
              </button>
            </p>
          )}
          {key !== null && found && (
            <div className="teleport-found" role="status" data-testid="teleport-check">
              {checkSentences(found.blocks, there).map((l) => (
                <p key={l.kind} className="teleport-line block" data-kind={l.kind}>
                  {l.text}
                </p>
              ))}
              {found.blocks.length === 0 && <p className="teleport-line">{readyText(found, there)}</p>}
              {found.warnings.length > 0 && (
                <ul className="teleport-warnings" aria-label="Good to know">
                  {checkSentences(found.warnings, there).map((l) => (
                    <li key={l.kind} data-kind={l.kind}>
                      {l.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {/* Kept while a typed folder is checked, so the field does not vanish under the user. */}
          {key !== null && (found?.needsFolder || asked !== '') && (
            <form
              className="teleport-folder"
              onSubmit={(e) => {
                e.preventDefault()
                setAsked(folder.trim())
                setAgain((n) => n + 1)
              }}
            >
              <label className="clone-label" htmlFor="teleport-folder">
                Folder of this repository on {there}
              </label>
              <span>
                <input
                  id="teleport-folder"
                  className="field"
                  data-testid="teleport-folder"
                  placeholder="/home/you/project"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                />
                <button type="submit" className="btn" disabled={busy || folder.trim() === ''}>
                  Check
                </button>
              </span>
            </form>
          )}
          {key !== null && found && found.blocks.length === 0 && found.ignored.length > 0 && (
            <fieldset className="teleport-ignored" data-testid="teleport-ignored">
              <legend className="clone-label">Files git ignores</legend>
              <p className="clone-hint">They stay behind unless you tick them. They may hold secrets.</p>
              <div className="teleport-files">
                {found.ignored.map((f) => (
                  <label key={f.path}>
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={ticked.has(f.path)}
                      data-path={f.path}
                      onChange={(e) => toggle(f.path, e.target.checked)}
                    />
                    <span className="teleport-path">{f.path}</span>
                    <span className="clone-hint">{formatBytes(f.bytes)}</span>
                  </label>
                ))}
              </div>
              {found.more && <p className="clone-hint">There are more. Large files and caches are not listed.</p>}
            </fieldset>
          )}
          {error !== null && (
            <p className="clone-error" role="alert" data-testid="teleport-error">
              {error}
            </p>
          )}
        </div>
        <div className="modal-buttons clone-buttons">
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {none || refusal !== null ? 'Close' : 'Cancel'}
          </button>
          {none ? (
            <button type="button" className="btn primary" data-testid="teleport-peers" onClick={onOpenPeers}>
              Open Settings › Peers
            </button>
          ) : (
            refusal === null && (
              <button
                type="button"
                className="btn primary"
                data-testid="teleport-go"
                disabled={busy || key === null || !canMove(check)}
                onClick={go}
              >
                {moveLabel(mode, busy, found?.pending === true)}
              </button>
            )
          )}
        </div>
      </div>
    </div>
  )
}
