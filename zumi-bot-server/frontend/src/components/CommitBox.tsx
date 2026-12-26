import { useState } from 'react'
import { COMMIT_MESSAGE_MAX } from '@zumibot/shared/gitChanges'
import { isPrivateChat } from '@zumibot/shared/privateChat'
import type { ChatMeta, GitChanges } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { commitAllAsk, commitBlock, loadMessage, saveMessage, type ChangeGroup } from '../state/commitBox'
import { ConfirmDialog } from './ConfirmDialog'
import { MenuIcon } from './MenuIcon'
import { isMac } from './WorkflowMenu'

/** The message box over the Changes list, as in VS Code: Ctrl+Enter or Commit commits what is staged, the sparkle writes the message. */
export function CommitBox({
  chat,
  changes,
  groups,
  acting,
  onDone
}: {
  chat: ChatMeta
  changes: GitChanges
  groups: readonly ChangeGroup[]
  /** A stage or discard is running: a commit now would race it. */
  acting: boolean
  onDone: () => void
}) {
  const [message, setMessage] = useState(() => loadMessage(chat.id))
  const [busy, setBusy] = useState<'commit' | 'write' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const staged = groups.some((g) => g.id === 'index')
  const block = commitBlock(message, groups)
  const off = block !== null || busy !== null || acting
  const keys = isMac() ? '⌘Enter' : 'Ctrl+Enter'

  const change = (text: string): void => {
    setMessage(text)
    saveMessage(chat.id, text)
  }
  const commit = (stageAll: boolean): void => {
    setBusy('commit')
    setError(null)
    api.chats
      .gitCommit(chat.id, changes.top, message, stageAll)
      .then(
        () => change(''),
        (e: unknown) => setError(errorMessage(e))
      )
      .finally(() => {
        setBusy(null)
        onDone()
      })
  }
  const press = (): void => {
    if (off) return
    if (staged) commit(false)
    else setAsking(true)
  }
  const write = (): void => {
    setBusy('write')
    setError(null)
    api.chats
      .gitCommitMessage(chat.id)
      .then(change, (e: unknown) => setError(errorMessage(e)))
      .finally(() => setBusy(null))
  }
  const ask = commitAllAsk(changes.files.length + changes.more)
  return (
    <div className="commit-box" data-testid="commit-box">
      <div className="commit-input">
        <textarea
          className="commit-message"
          data-testid="commit-message"
          aria-label="Commit message"
          rows={1}
          maxLength={COMMIT_MESSAGE_MAX}
          placeholder={busy === 'write' ? 'Writing a message…' : `Message (${keys} to commit on "${changes.branch ?? changes.head}")`}
          value={message}
          readOnly={busy !== null}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.repeat) return
            e.preventDefault()
            press()
          }}
        />
        {!isPrivateChat(chat) && (
          <button
            type="button"
            className="commit-write"
            data-testid="commit-write"
            aria-label="Write the commit message with AI"
            data-tip={staged ? 'Write a message for the staged changes' : 'Write a message for all changes'}
            disabled={busy !== null}
            onClick={write}
          >
            {busy === 'write' ? <span className="spinner" aria-hidden="true" /> : <MenuIcon name="sparkles" className="menu-icon" />}
          </button>
        )}
      </div>
      {/* The tip sits on a wrapper: a disabled button gets no hover. */}
      <span className="commit-send-wrap" data-tip={block ?? `Commit (${keys})`}>
        <button type="button" className="btn primary commit-send" data-testid="commit-send" disabled={off} onClick={press}>
          {busy === 'commit' ? <span className="spinner" aria-hidden="true" /> : <MenuIcon name="check" className="menu-icon" />}
          {busy === 'commit' ? 'Committing…' : 'Commit'}
        </button>
      </span>
      {error !== null && (
        <div className="commit-error" role="alert" data-testid="commit-error">
          {error}
        </div>
      )}
      {asking && (
        <ConfirmDialog
          title={ask.title}
          message={ask.message}
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: ask.confirm, value: 'commit' }
          ]}
          initialFocus="commit"
          onResolve={(v) => {
            setAsking(false)
            if (v === 'commit') commit(true)
          }}
        />
      )}
    </div>
  )
}
