import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ChatConflict } from '@zumibot/shared/conflicts'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { conflictChipView } from '../state/conflicts'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { MenuIcon } from './MenuIcon'

/**
 * Warning chip beside `GitChip` when another live chat in a different worktree of the same repo edits overlapping files.
 * Click opens a popover with the overlapping files, a link to the other chat, the suggested merge order (with a
 * one-click heads-up button), and Pause actions for either chat.
 */
export function ConflictChip({
  chat,
  conflicts,
  allChats,
  agents,
  offline,
  onOpenChat,
  onOpenFile,
  onPauseChat,
  onAskRebase
}: {
  chat: ChatMeta
  conflicts: readonly ChatConflict[]
  allChats: readonly ChatMeta[]
  agents: readonly AgentSummary[]
  offline: boolean
  onOpenChat: (chatId: string) => void
  onOpenFile: (path: string) => void
  onPauseChat: (chatId: string) => void
  onAskRebase: (chatId: string, text: string) => void
}) {
  const view = useMemo(() => conflictChipView(chat, conflicts, allChats, agents, offline), [chat, conflicts, allChats, agents, offline])
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const close = useCallback(() => {
    setPos(null)
    setSentTo(null)
  }, [])
  const popRef = useRef<HTMLDivElement>(null)
  useDismiss(pos !== null, close, popRef)
  useFitInViewport(popRef, pos)

  useEffect(() => {
    if (pos === null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [pos, close])

  useEffect(() => {
    if (!view) close()
  }, [view, close])

  if (!view) return null

  return (
    <>
      <button
        type="button"
        className={`picker set conflict-chip chat-conflict${pos ? ' open' : ''}`}
        data-testid="chat-conflict"
        aria-haspopup="dialog"
        aria-expanded={pos !== null}
        aria-label={view.label}
        data-tip={view.title}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (pos) return close()
          const r = e.currentTarget.getBoundingClientRect()
          setPos({ left: r.left, bottom: window.innerHeight - r.top + 4 })
        }}
      >
        <MenuIcon name="alertTriangle" className="menu-icon conflict-icon" />
        <span className="picker-text conflict-label-short">{view.shortLabel}</span>
        <span className="picker-text conflict-label-long">{view.label}</span>
      </button>
      {pos && (
        <div
          ref={popRef}
          className="menu conflict-menu"
          role="dialog"
          aria-label="Worktree file conflicts"
          data-testid="chat-conflict-menu"
          style={{ left: pos.left, bottom: pos.bottom }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="menu-label">Overlapping edits in another worktree</div>
          {view.items.map((item) => (
            <div key={item.conflict.otherChatId} className="conflict-card" data-testid="conflict-card">
              <div className="conflict-card-head">
                <button
                  type="button"
                  className="conflict-chat-link"
                  data-testid="conflict-open-chat"
                  data-tip={`Open ${item.otherTitle}`}
                  onClick={() => {
                    close()
                    onOpenChat(item.conflict.otherChatId)
                  }}
                >
                  {item.otherTitle}
                </button>
                {item.otherBranch && <span className="conflict-branch">{item.otherBranch}</span>}
              </div>

              <div className="conflict-files-wrap">
                <div className="conflict-count" data-testid="conflict-count">
                  {item.countLabel}
                </div>
                <div className="conflict-files" data-testid="conflict-files">
                  {item.files.map((file) => (
                    <button
                      key={file}
                      type="button"
                      className="conflict-file-row"
                      data-testid="conflict-file"
                      data-tip={`Show ${file} in Changes`}
                      onClick={() => {
                        close()
                        onOpenFile(file)
                      }}
                    >
                      {file}
                    </button>
                  ))}
                  {item.more > 0 && <div className="conflict-more">+{item.more} more</div>}
                </div>
              </div>

              <div className="conflict-section" data-testid="conflict-merge-order">
                <div className="conflict-section-label">Merge order</div>
                <div className="conflict-order-text">{item.mergeSuggestion}</div>
                {item.mergeBranches && (
                  <div className="conflict-order-branches" data-testid="conflict-merge-branches">
                    {item.mergeBranches}
                  </div>
                )}
                <div className="conflict-order-reason">{item.mergeReason}</div>
                <button
                  type="button"
                  className="btn small conflict-rebase-btn"
                  data-testid="conflict-ask-rebase"
                  disabled={item.rebaseDisabled}
                  data-tip={item.rebaseButtonTitle}
                  onClick={() => {
                    onAskRebase(item.rebaseTargetId, item.rebasePrompt)
                    setSentTo(item.conflict.otherChatId)
                  }}
                >
                  {sentTo === item.conflict.otherChatId ? 'Heads-up sent' : item.rebaseButtonLabel}
                </button>
              </div>

              <div className="conflict-section" data-testid="conflict-pause-actions">
                <div className="conflict-section-label">Pause one</div>
                <div className="conflict-pause-row">
                  <button
                    type="button"
                    className="btn small"
                    data-testid="conflict-pause-self"
                    disabled={item.pauseSelf.disabled}
                    data-tip={item.pauseSelf.title}
                    onClick={() => {
                      onPauseChat(chat.id)
                      close()
                    }}
                  >
                    {item.pauseSelf.label}
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    data-testid="conflict-pause-other"
                    disabled={item.pauseOther.disabled}
                    data-tip={item.pauseOther.title}
                    onClick={() => {
                      onPauseChat(item.conflict.otherChatId)
                      close()
                    }}
                  >
                    {item.pauseOther.label}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  )
}
