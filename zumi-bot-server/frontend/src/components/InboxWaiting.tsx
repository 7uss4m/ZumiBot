import { Fragment, useEffect, useState } from 'react'
import type { FleetOpenTarget } from '@zumibot/shared/fleet'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { CoachEntry } from '@zumibot/shared/coach'
import { fleetLineText, foreignOpenTarget, type ForeignLine, type ForeignOpen, type ForeignOrigin } from '../state/fleet'
import { inboxRows, rowKey, type AnsweredLine, type InboxAnswer, type WaitingEntry } from '../state/inbox'
import { InboxCard } from './InboxCard'
import { InboxReminder } from './InboxReminder'
import { CoachDecided } from './CoachDecided'
import { linesBesideDecided } from '../state/coach'

type Point = { x: number; y: number }
type HandoffEntry = Extract<WaitingEntry, { kind: 'handoff' }>

interface Props {
  /** The same list the rail counts. */
  entries: readonly WaitingEntry[]
  chats: readonly ChatMeta[]
  agents: readonly AgentSummary[]
  /** Answered here: held while the send is on its way, then a few seconds (the app keeps them, see useInboxHolds). */
  lines: readonly AnsweredLine[]
  /** All the Coach's entries: its recently decided ones show here under the cards, with Undo. */
  coach: readonly CoachEntry[]
  onCoachReload: () => void
  /** An Undo went through: the answered line under that key (its press) is no longer true and goes. */
  onCoachUndone: (key: string) => void
  /** Why an answer from here failed, by entry key. */
  errors: Record<string, string>
  onAnswer: (entry: WaitingEntry, answer: InboxAnswer) => void
  onOpenChat: (chatId: string) => void
  onOpenRun: (workflowId: string, runId: string) => void
  /** A card's Open to-do →: the board, with the card open. */
  onOpenTodo: (todoId: string) => void
  onShowDesktop: (chatId: string, agent: string, point: Point | null) => void
  onOpenLive: (entry: HandoffEntry) => void
  /** Another server's entries, by their namespaced key: what their cards read, and where their answers and opens go. */
  origins: ReadonlyMap<string, ForeignOrigin>
  /** A server whose items cannot show here as cards: one "Open on <label> →" line each. */
  foreignLines: readonly ForeignLine[]
  /** Opens a foreign card's chat, run, to-do or Inbox on its own server. */
  onOpenForeign: (serverId: string, t: FleetOpenTarget) => void
  /** A failed Done, Snooze or Cancel on a reminder: fetch the list again. */
  onRemindersReload: () => void
}

const TICK_MS = 30_000 // "waiting N min" needs no finer clock

/**
 * The Waiting section. An entry answered here gives way at once to its result line; its card stays mounted but hidden
 * under the line (so it cannot be pressed twice and keeps what was typed in it) until the send settles. A failed send
 * shows the same card again, with the reason on it.
 */
export function InboxWaiting({
  entries,
  chats,
  agents,
  lines,
  coach,
  onCoachReload,
  onCoachUndone,
  errors,
  onAnswer,
  onOpenChat,
  onOpenRun,
  onOpenTodo,
  onShowDesktop,
  onOpenLive,
  origins,
  foreignLines,
  onOpenForeign,
  onRemindersReload
}: Props) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(t)
  }, [])

  // The app drops expired lines itself; the clock here is only for "waiting N min", so lines are judged at this render.
  // A decided suggestion shows as its own row with Undo, so the answered line it left is not shown a second time.
  const rows = inboxRows(entries, linesBesideDecided(lines, coach), Date.now())
  const decidedRowsShown = <CoachDecided entries={coach} onReload={onCoachReload} onUndone={(id) => onCoachUndone(`coach:${id}`)} />
  if (rows.length === 0 && foreignLines.length === 0) {
    return (
      <>
        <div className="file-note" data-testid="inbox-waiting-empty">
          Nothing is waiting for you.
        </div>
        {decidedRowsShown}
      </>
    )
  }
  return (
    <>
      {rows.map((row) => {
        const line = row.kind === 'answered' ? row.line : null
        const e = row.entry
        const origin = e === null ? undefined : origins.get(e.key)
        const cardChats = origin?.chats ?? chats
        const chat =
          e === null || e.kind === 'workflow' || e.kind === 'todo' || e.kind === 'coach' || e.kind === 'reminder'
            ? undefined
            : cardChats.find((c) => c.id === e.chatId)
        // A foreign card's opens go to its own server, which opens them as the island's requests are.
        const openForeign = (how: ForeignOpen): void => {
          const t = e === null || origin === undefined ? null : foreignOpenTarget(e, how)
          if (origin && t) onOpenForeign(origin.serverId, t)
        }
        // Same key and same child slots either way, so the card is the same component under its line.
        return (
          <Fragment key={rowKey(row)}>
            {line && (
              <div className={line.no ? 'inbox-done no' : 'inbox-done'} data-testid="inbox-answered" role="status">
                {line.text}
              </div>
            )}
            {e?.kind === 'reminder' && (
              <InboxReminder
                key={`${e.reminder.id}:${e.reminder.snoozes}`}
                reminder={e.reminder}
                now={now}
                onOpenChat={onOpenChat}
                onOpenTodo={onOpenTodo}
                onReload={onRemindersReload}
              />
            )}
            {e && e.kind !== 'reminder' && (
              <InboxCard
                entry={e}
                held={line !== null}
                chats={cardChats}
                agents={origin?.agents ?? agents}
                server={origin?.label}
                now={now}
                chatRunning={chat?.inFlight ?? false}
                error={line === null ? (errors[e.key] ?? null) : null}
                onAnswer={(a) => onAnswer(e, a)}
                onOpen={() =>
                  origin
                    ? openForeign({ via: 'open' })
                    : e.kind === 'workflow'
                      ? onOpenRun(e.approval.workflowId, e.approval.runId)
                      : e.kind === 'todo'
                        ? onOpenTodo(e.item.id)
                        : e.kind === 'coach'
                          ? onOpenChat(e.entry.proposal.chatId)
                          : onOpenChat(e.chatId)
                }
                onShowDesktop={(agent, point) => {
                  if (origin) openForeign({ via: 'desktop', agent, point })
                  else if (e.kind === 'card' || e.kind === 'handoff') onShowDesktop(e.chatId, agent, point)
                }}
                onOpenLive={() => {
                  if (origin) openForeign({ via: 'live' })
                  else if (e.kind === 'handoff') onOpenLive(e)
                }}
              />
            )}
          </Fragment>
        )
      })}
      {foreignLines.map((l) => {
        const { text, button } = fleetLineText(l)
        return (
          <div key={l.serverId} className="inbox-foreign-line" data-testid="inbox-foreign-line">
            {text}{' '}
            <button type="button" className="inbox-link" onClick={() => onOpenForeign(l.serverId, { kind: 'inbox' })}>
              {button}
            </button>
          </div>
        )
      })}
      {decidedRowsShown}
    </>
  )
}
