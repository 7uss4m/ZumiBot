import { useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import type { ShiftReportEntry } from '@zumibot/shared/inbox'
import { PRIORITY_LABEL, TODO_REPLY_MAX, unanswered, type TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta, GitChanges } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useConnected } from '../useConnected'
import { reportRows, wantsDiff, type ReportRow } from '../state/shiftReport'
import { messageTime } from '../state/inbox'
import { CardQuestions, TodoCardEnvContext } from './TodoCard'

interface Props {
  entry: ShiftReportEntry
  items: ReadonlyMap<string, TodoItem> | null // null: the board is not loaded yet
  chats: ReadonlyMap<string, ChatMeta>
  approvals: Record<string, number>
  isNew: boolean
  lit: boolean
  now: number
  /** Archive / Unarchive and Delete, as for any message. */
  actions: ReactNode
  onOpenChat: (chatId: string) => void
  onOpenTodo: (todoId: string) => void
}

const CI_TEXT = { passing: 'checks passing', failing: 'checks failing', pending: 'checks running' } as const

/** The diff since base of every row that has a chat, read when the rows' state moves (a finished turn changes the numbers). */
function useDiffReads(rows: readonly ReportRow[], setDiffs: Dispatch<SetStateAction<ReadonlyMap<string, GitChanges | null>>>): void {
  const connected = useConnected()
  const wanted = rows.filter((r) => r.chatId !== null && wantsDiff(r.outcome)).map((r) => r.chatId!)
  // The outcome is in the key: a finished turn moves it, which reads the numbers again.
  const key = rows.map((r) => `${r.chatId}:${r.outcome}`).join(',')
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (!connected) return
    for (const id of wanted) {
      const set = (c: GitChanges | null): void => {
        if (live.current) setDiffs((prev) => new Map(prev).set(id, c))
      }
      api.chats.gitChanges(id, 'base').then(set, () => set(null))
    }
  }, [key, connected]) // eslint-disable-line react-hooks/exhaustive-deps
}

function Pr({ row }: { row: ReportRow }) {
  if (!row.pr) return null
  const { pr, ci } = row
  return (
    <a className="picker set pr-chip" data-testid="shift-report-pr" href={pr.url} target="_blank" rel="noreferrer">
      <span className="picker-text">#{pr.number}</span>
      <span className="pr-chip-state">{pr.state}</span>
      {ci && (
        <span className={`pr-chip-dot ${ci}`} role="img" aria-label={CI_TEXT[ci]} data-testid="shift-report-ci">
          ●
        </span>
      )}
    </a>
  )
}

/** One card of the report: its facts, and the actions its live state allows. */
function Row({
  row,
  item,
  onOpenChat,
  onOpenTodo
}: {
  row: ReportRow
  item: TodoItem | undefined
  onOpenChat: Props['onOpenChat']
  onOpenTodo: Props['onOpenTodo']
}) {
  const edits = useContext(TodoCardEnvContext)?.edits
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reply, setReply] = useState<string | null>(null) // null = the box is closed
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const has = (a: ReportRow['actions'][number]): boolean => row.actions.includes(a)
  const agent = row.agent ?? 'the agent'
  const send = async (): Promise<void> => {
    const text = (reply ?? '').trim()
    if (text !== '' && (await run(() => api.todos.reply(row.todoId, text)))) setReply(null)
  }
  return (
    <li className="shift-row" data-testid="shift-report-row" data-outcome={row.outcome} data-todo-id={row.todoId}>
      <div className="shift-row-head">
        {row.priority && (
          <span className="board-tag priority" data-priority={row.priority}>
            {PRIORITY_LABEL[row.priority]}
          </span>
        )}
        <span className="shift-row-title">{row.title}</span>
      </div>
      <div className="shift-row-facts">
        {row.agent && <span>@{row.agent}</span>}
        {row.changes && <span data-testid="shift-report-changes">{row.changes}</span>}
        {row.outcome === 'attempts' && <span>{row.attemptCount} attempts ready</span>}
        {row.outcome === 'done' && <span>Done</span>}
        {row.outcome === 'running' && <span>Still running</span>}
        {row.outcome === 'approval' && <span>Waiting for approval</span>}
        {row.outcome === 'paused' && <span>Paused</span>}
        {row.outcome === 'waiting' && <span>Waiting on a usage limit</span>}
        {row.outcome === 'failed' && <span>Stopped without a result</span>}
        {row.note && <span>{row.note}</span>}
        <Pr row={row} />
      </div>
      {row.prLine && (
        <div className="shift-row-line" data-testid="shift-report-pr-line">
          {row.prLine}
        </div>
      )}
      {has('answer') && item && (
        <CardQuestions
          questions={unanswered(item)}
          editable
          busy={busy}
          onSend={(answers) => run(() => api.todos.answer(row.todoId, answers))}
        />
      )}
      {reply !== null && (
        <form
          className="todo-card-reply"
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          <textarea
            className="field"
            data-testid="shift-reply-input"
            rows={2}
            value={reply}
            maxLength={TODO_REPLY_MAX}
            placeholder={`Write to ${agent}…`}
            aria-label={`Write to ${agent}`}
            onChange={(e) => setReply(e.target.value)}
          />
          <button type="submit" className="btn small primary" data-testid="shift-reply-send" disabled={busy || reply.trim() === ''}>
            Send
          </button>
        </form>
      )}
      {(row.actions.length > 0 || error) && (
        <div className="shift-row-actions">
          {has('approve') && (
            <button
              type="button"
              className="btn small primary"
              data-testid="shift-approve"
              disabled={busy}
              onClick={() => edits?.move({ id: row.todoId, text: row.title }, 'done')}
            >
              Approve
            </button>
          )}
          {has('retry') && (
            <button
              type="button"
              className="btn small"
              data-testid="shift-retry"
              disabled={busy}
              onClick={() => void run(() => api.nightShift.retry(row.todoId))}
            >
              Retry
            </button>
          )}
          {has('reply') && reply === null && (
            <button type="button" className="btn small" data-testid="shift-reply" disabled={busy} onClick={() => setReply('')}>
              Reply
            </button>
          )}
          {has('compare') && (
            <button type="button" className="inbox-link" data-testid="shift-compare" onClick={() => onOpenTodo(row.todoId)}>
              Compare →
            </button>
          )}
          {has('open') && row.chatId !== null && (
            <button type="button" className="inbox-link" data-testid="shift-open-chat" onClick={() => onOpenChat(row.chatId!)}>
              Open chat →
            </button>
          )}
          {error && (
            <span className="side-error" role="alert" data-testid="shift-error">
              {error}
            </span>
          )}
        </div>
      )}
    </li>
  )
}

/** A Night Shift report in the Messages stream: the headline, then a live row per card (state is read now, not at filing). */
export function ShiftReport({ entry, items, chats, approvals, isNew, lit, now, actions, onOpenChat, onOpenTodo }: Props) {
  const [diffs, setDiffs] = useState<ReadonlyMap<string, GitChanges | null>>(new Map())
  const rows = useMemo(() => reportRows(entry, items, chats, approvals, diffs), [entry, items, chats, approvals, diffs])
  useDiffReads(rows, setDiffs)
  return (
    <article
      className={lit ? 'inbox-msg shift-report lit' : 'inbox-msg shift-report'}
      data-testid="shift-report"
      data-message-id={entry.id}
      data-new={isNew ? 'true' : undefined}
    >
      <div className="inbox-msg-head">
        <span className="inbox-head-source">
          <span className="inbox-av" aria-hidden="true">
            ☾
          </span>
          <span className="inbox-msg-where">Night Shift · {messageTime(entry.at, now)}</span>
        </span>
        <span className="inbox-msg-actions">{actions}</span>
      </div>
      <div className="inbox-msg-title">{entry.title}</div>
      <div className="inbox-msg-body">{entry.headline}</div>
      {rows.length > 0 && (
        <ul className="shift-rows">
          {rows.map((r) => (
            <Row key={r.todoId} row={r} item={items?.get(r.todoId)} onOpenChat={onOpenChat} onOpenTodo={onOpenTodo} />
          ))}
        </ul>
      )}
      {entry.autopilot && entry.autopilot.length > 0 && (
        <ul className="shift-rows" data-testid="shift-autopilot">
          {entry.autopilot.map((a) => (
            <li key={a.runId} className="shift-row" data-testid="shift-autopilot-row" data-run-id={a.runId}>
              <div className="shift-row-head">
                <span className="shift-row-title">{a.title}</span>
              </div>
              <div className="shift-row-line">{a.headline}</div>
              {/* A hub report's run is in the hub's chat: it opens there. */}
              {entry.hub === undefined && (
                <div className="shift-row-actions">
                  <button type="button" className="inbox-link" onClick={() => onOpenChat(a.chatId)}>
                    Open chat
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}
