import { Fragment, useCallback, useEffect, useState } from 'react'
import type { FleetOpenTarget } from '@zumibot/shared/fleet'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { CoachEntry } from '@zumibot/shared/coach'
import { api } from '../api'
import { fleetLineText, foreignOpenTarget, type ForeignLine, type ForeignOpen, type ForeignOrigin } from '../state/fleet'
import { inboxRows, rowKey, type AnsweredLine, type InboxAnswer, type WaitingEntry } from '../state/inbox'
import { InboxCard } from './InboxCard'
import { InboxReminder } from './InboxReminder'
import { InboxAutoskill } from './InboxAutoskill'
import type { AutoskillKind, AutoskillSuggestion } from '@zumibot/shared/autoskill'
import { CoachBatchBar } from './CoachBatchBar'
import { CoachDecided } from './CoachDecided'
import { buildBatchApplyItems, filterCoachEntries, linesBesideDecided, type CoachBatchFilter, type CoachDraft } from '../state/coach'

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
  /** True when the Inbox's Coach chip is selected: shows only Coach cards + batch controls. */
  coachOnly?: boolean
  /** Coachable 👎 ratings from the last 7 days. */
  weekDownCount?: number
  reviewingWeek?: boolean
  reviewStatus?: string | null
  reviewError?: string | null
  onReviewWeek?: () => void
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
  /** An Autoskill offer's Make: sends the pick to Zumi Bot; false when nothing could be sent. */
  onMakeAutoskill: (s: AutoskillSuggestion, kind: AutoskillKind) => Promise<boolean>
  /** A failed press on an Autoskill offer: fetch the list again. */
  onAutoskillReload: () => void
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
  coachOnly = false,
  weekDownCount = 0,
  reviewingWeek = false,
  reviewStatus = null,
  reviewError = null,
  onReviewWeek,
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
  onRemindersReload,
  onMakeAutoskill,
  onAutoskillReload
}: Props) {
  const [now, setNow] = useState(() => Date.now())
  const [coachFilter, setCoachFilter] = useState<CoachBatchFilter>('all')
  const [coachAgent, setCoachAgent] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, CoachDraft>>({})
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchStatus, setBatchStatus] = useState<string | null>(null)
  const [batchError, setBatchError] = useState<string | null>(null)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), TICK_MS)
    return () => clearInterval(t)
  }, [])

  // Starting a review from the Inbox header clears any older batch status/error so the new review result is visible.
  useEffect(() => {
    if (reviewingWeek) {
      setBatchStatus(null)
      setBatchError(null)
    }
  }, [reviewingWeek])

  const onCoachDraft = useCallback((id: string, draft: CoachDraft) => {
    setDrafts((cur) => ({ ...cur, [id]: draft }))
  }, [])

  const pendingCoach = coach.filter((e) => e.proposal.status === 'pending')
  const pendingKey = pendingCoach.map((e) => e.proposal.id).join(',')
  // Drop stale drafts once a proposal leaves pending (applied, dismissed, or decided elsewhere), so an Undo starts fresh.
  useEffect(() => {
    const live = new Set(pendingKey === '' ? [] : pendingKey.split(','))
    setDrafts((cur) => {
      const keys = Object.keys(cur)
      if (keys.every((k) => live.has(k))) return cur
      return Object.fromEntries(keys.filter((k) => live.has(k)).map((k) => [k, cur[k]]))
    })
  }, [pendingKey])

  const clearDrafts = useCallback((ids: readonly string[]) => {
    const drop = new Set(ids)
    setDrafts((cur) => {
      const keys = Object.keys(cur)
      if (!keys.some((k) => drop.has(k))) return cur
      return Object.fromEntries(keys.filter((k) => !drop.has(k)).map((k) => [k, cur[k]]))
    })
  }, [])

  const activeAgent = coachAgent !== null && pendingCoach.some((e) => e.proposal.agent === coachAgent) ? coachAgent : null
  // Exclude cards with a single-card send already in flight so Apply all / Dismiss all never collides with them.
  const inFlightCoach = new Set(lines.filter((l) => l.until === null && l.key.startsWith('coach:')).map((l) => l.key.slice(6)))
  const filteredCoach = filterCoachEntries(pendingCoach, coachFilter, activeAgent, now)
  const batchEligible = filteredCoach.filter((e) => !inFlightCoach.has(e.proposal.id))
  const batchPlan = buildBatchApplyItems(batchEligible, drafts)

  const handleApplyAll = (): void => {
    if (batchBusy || batchPlan.ready.length === 0) return
    setBatchBusy(true)
    setBatchError(null)
    setBatchStatus(null)
    void api.coach
      .applyMany(batchPlan.ready)
      .then((res) => {
        if (res.applied.length > 0) clearDrafts(res.applied)
        onCoachReload()
        const skipped = batchPlan.invalid > 0 ? ` · skipped ${batchPlan.invalid} invalid` : ''
        if (res.failed.length > 0) {
          const head = res.applied.length > 0 ? `Applied ${res.applied.length}; ` : ''
          setBatchError(`${head}${res.failed.length} failed: ${res.failed[0].error}${skipped}`)
        } else {
          const noun = res.applied.length === 1 ? 'suggestion' : 'suggestions'
          setBatchStatus(`Applied ${res.applied.length} ${noun}${skipped}.`)
        }
      })
      .catch((err) => {
        onCoachReload()
        setBatchError(err instanceof Error ? err.message : 'Could not apply suggestions.')
      })
      .finally(() => setBatchBusy(false))
  }

  const handleDismissAll = (): void => {
    const ids = batchEligible.map((e) => e.proposal.id)
    if (batchBusy || ids.length === 0) return
    setBatchBusy(true)
    setBatchError(null)
    setBatchStatus(null)
    void api.coach
      .dismissMany(ids)
      .then((res) => {
        clearDrafts(ids)
        onCoachReload()
        const noun = res.dismissed === 1 ? 'suggestion' : 'suggestions'
        setBatchStatus(`Dismissed ${res.dismissed} ${noun}.`)
      })
      .catch((err) => {
        onCoachReload()
        setBatchError(err instanceof Error ? err.message : 'Could not dismiss suggestions.')
      })
      .finally(() => setBatchBusy(false))
  }

  // The app drops expired lines itself; the clock here is only for "waiting N min", so lines are judged at this render.
  // A decided suggestion shows as its own row with Undo, so the answered line it left is not shown a second time.
  const allRows = inboxRows(entries, linesBesideDecided(lines, coach), Date.now())
  const allowedCoachKeys = new Set(filteredCoach.map((e) => `coach:${e.proposal.id}`))
  const rows = coachOnly
    ? allRows.filter((r) => (r.kind === 'entry' ? allowedCoachKeys.has(r.entry.key) : r.line.key.startsWith('coach:')))
    : allRows
  const decidedRowsShown = (
    <CoachDecided
      entries={coach}
      onReload={onCoachReload}
      onUndone={(id) => {
        clearDrafts([id])
        onCoachUndone(`coach:${id}`)
      }}
    />
  )
  const batchBar = coachOnly ? (
    <CoachBatchBar
      pending={pendingCoach}
      filtered={batchEligible}
      readyCount={batchPlan.ready.length}
      weekDownCount={weekDownCount}
      filter={coachFilter}
      onFilter={setCoachFilter}
      agent={activeAgent}
      onAgent={setCoachAgent}
      now={now}
      reviewing={reviewingWeek}
      batchBusy={batchBusy}
      status={batchStatus ?? reviewStatus}
      error={batchError ?? reviewError}
      onReviewWeek={() => {
        setBatchStatus(null)
        setBatchError(null)
        onReviewWeek?.()
      }}
      onApplyAll={handleApplyAll}
      onDismissAll={handleDismissAll}
    />
  ) : null

  if (rows.length === 0 && (coachOnly || foreignLines.length === 0)) {
    return (
      <>
        {batchBar}
        <div className="file-note" data-testid="inbox-waiting-empty">
          {coachOnly
            ? pendingCoach.length > 0
              ? 'No Coach suggestions match this filter.'
              : 'No Coach suggestions waiting.'
            : 'Nothing is waiting for you.'}
        </div>
        {decidedRowsShown}
      </>
    )
  }
  return (
    <>
      {batchBar}
      {rows.map((row) => {
        const line = row.kind === 'answered' ? row.line : null
        const e = row.entry
        const origin = e === null ? undefined : origins.get(e.key)
        const cardChats = origin?.chats ?? chats
        const chat =
          e === null || e.kind === 'workflow' || e.kind === 'todo' || e.kind === 'coach' || e.kind === 'reminder' || e.kind === 'autoskill'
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
            {e?.kind === 'autoskill' && (
              <InboxAutoskill suggestion={e.suggestion} agents={agents} onMake={onMakeAutoskill} onReload={onAutoskillReload} />
            )}
            {e && e.kind !== 'reminder' && e.kind !== 'autoskill' && (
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
                onCoachDraft={e.kind === 'coach' ? onCoachDraft : undefined}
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
      {!coachOnly &&
        foreignLines.map((l) => {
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
