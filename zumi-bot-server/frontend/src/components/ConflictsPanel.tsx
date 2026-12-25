import { useMemo, useState } from 'react'
import type { ChatConflict } from '@zumibot/shared/conflicts'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { conflictChipView } from '../state/conflicts'
import { SideBackButton } from './SidePanelMenu'

/**
 * The side panel's Conflicts view, opened from the warning icon: per other chat, the overlapping files, the suggested
 * merge order with a heads-up button, and Pause actions for either chat (docs/architecture/conflict-radar.md).
 */
export function ConflictsPanel({
  chat,
  conflicts,
  allChats,
  agents,
  offline,
  onOpenChat,
  onOpenFile,
  onPauseChat,
  onAskRebase,
  onBack,
  onClose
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
  onBack: () => void
  onClose: () => void
}) {
  const view = useMemo(() => conflictChipView(chat, conflicts, allChats, agents, offline), [chat, conflicts, allChats, agents, offline])
  // Which other chat's heads-up went out from this panel, so its button reads "Heads-up sent".
  const [sentTo, setSentTo] = useState<string | null>(null)

  return (
    <aside className="files-panel side-panel conflicts-panel" data-testid="conflicts-panel" aria-label="Worktree file conflicts">
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Conflicts</span>
        </span>
        <button type="button" className="icon-btn" data-testid="conflicts-close" aria-label="Close conflicts" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="side-list conflicts-list">
        {!view ? (
          <div className="file-note" data-testid="conflicts-empty">
            No overlapping edits with other worktrees right now.
          </div>
        ) : (
          <>
            <div className="conflicts-intro">Overlapping edits in another worktree</div>
            {view.items.map((item) => (
              <section key={item.conflict.otherChatId} className="conflict-card" data-testid="conflict-card">
                <div className="conflict-card-head">
                  <button
                    type="button"
                    className="conflict-chat-link"
                    data-testid="conflict-open-chat"
                    data-tip={`Open ${item.otherTitle}`}
                    onClick={() => onOpenChat(item.conflict.otherChatId)}
                  >
                    {item.otherTitle}
                  </button>
                  {item.otherBranch && (
                    <span className="conflict-branch" data-tip={item.otherBranch}>
                      {item.otherBranch}
                    </span>
                  )}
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
                        onClick={() => onOpenFile(file)}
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
                      onClick={() => onPauseChat(chat.id)}
                    >
                      {item.pauseSelf.label}
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      data-testid="conflict-pause-other"
                      disabled={item.pauseOther.disabled}
                      data-tip={item.pauseOther.title}
                      onClick={() => onPauseChat(item.conflict.otherChatId)}
                    >
                      {item.pauseOther.label}
                    </button>
                  </div>
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </aside>
  )
}
