import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { SideQuestion } from '@zumibot/shared/btw'
import { COMMAND_PROMPT_MAX } from '@zumibot/shared/commands'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { errorMessage } from '../errors'
import { coarsePointer, keepFocus } from '../media'
import { agentColor } from '../state/bot'
import { findAgent } from '../state/groupChat'
import {
  groupThreads,
  pickChips,
  sideTexts,
  sideThreads,
  threadCountText,
  threadLine,
  threadOf,
  tooLong,
  type PickChip,
  type SideThread
} from '../state/sideQuestions'
import { SideBackButton } from './SidePanelMenu'
import { addSideTab, closeSideTab, pruneSideTabs } from '../state/sideTabs'
import { SideThreadView, type ThreadOpen } from './SideThreadView'

interface Props {
  chat: ChatMeta
  chats: readonly ChatMeta[]
  list: SideQuestion[]
  agents: AgentSummary[]
  /** Any entry of a thread: the panel opens the thread that holds it and shows that entry. */
  focusId: string | null
  focusRequest: number
  failed: boolean
  /** An A→B chat's source chat is still listed (always true elsewhere); its asker cannot answer without it. */
  sourceExists: boolean
  onRetry(): void
  /** One btw:ask for one text, resolving the new entry's id; the panel calls it once per text of a pick, in order. */
  onAsk(text: string): Promise<string>
  /** One btw:follow on the thread `threadId`. */
  onFollow(threadId: string, text: string): Promise<void>
  /** Back to the side panel's list. */
  onBack(): void
  onClose(): void
  /** Called with a thread's root id, the one its chip under the message carries. */
  onShowInChat(rootId: string): void
  onStop(id: string): Promise<void>
  onAgain(id: string): Promise<void>
  /** A link chip: the side entry another agent answered in its own chat. */
  onOpenLink(chatId: string, entryId: string): void
}

/** Enter asks, as in the composer: Shift+Enter is a new line, and so is Enter on a touch keyboard (Ctrl/Cmd+Enter asks there). */
export function askOnEnter(e: KeyboardEvent<HTMLTextAreaElement>, ask: () => void): void {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
  if (coarsePointer() && !e.metaKey && !e.ctrlKey) return
  e.preventDefault()
  ask()
}

/** The composer's round send button, labelled Ask. */
export function AskButton({ testId, disabled }: { testId: string; disabled: boolean }) {
  return (
    <button
      type="submit"
      className="send-btn"
      data-testid={testId}
      aria-label="Ask"
      data-tip="Ask"
      disabled={disabled}
      onMouseDown={keepFocus}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M8 13V3.5M3.75 7.5L8 3.25l4.25 4.25"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="sr-only">Ask</span>
    </button>
  )
}

export function AgentDot({ agents, name }: { agents: AgentSummary[]; name: string }) {
  const agent = findAgent(agents, name)
  const color = agent && agent.error === null ? agentColor(agent.color) : null
  return <span className="file-dot" aria-hidden="true" style={color ? { background: color } : undefined} />
}

export function SideTime({ at }: { at: number }) {
  const date = new Date(at)
  return (
    <time dateTime={date.toISOString()} data-tip={date.toLocaleString()}>
      {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
    </time>
  )
}

// The Dispatched agents dot classes: green pulsing while open, else the last entry's state (grey when done).
const DOT: Record<SideThread['status'], string> = { running: 'running', done: '', error: 'failed', stopped: 'stopped' }

// Hidden from screen readers: the row's line and the thread's entries already say Answering…, Stopped or the error.
export function ThreadDot({ thread }: { thread: SideThread }) {
  return <span className={`dispatch-dot ${DOT[thread.status]}`} aria-hidden="true" />
}

const LINE_CLASS = { live: 'dispatch-now', error: 'side-row-error', muted: 'dispatch-usage' } as const

const groupTime = (ms: number): string =>
  new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function SideRow({ thread: t, agents, onOpen }: { thread: SideThread; agents: AgentSummary[]; onOpen(): void }) {
  const { root } = t
  const line = threadLine(t)
  const count = threadCountText(t)
  return (
    <button
      type="button"
      className="dispatch-row side-row"
      data-testid="side-row"
      data-thread-id={t.id}
      data-status={t.status}
      onClick={onOpen}
    >
      <span className="dispatch-row-top">
        <ThreadDot thread={t} />
        <span className="dispatch-name side-row-title">{root.question}</span>
        {count !== null && (
          <span className="dispatch-type" data-testid="side-row-count">
            {count}
          </span>
        )}
        <span className="dispatch-chev" aria-hidden="true">
          ›
        </span>
      </span>
      <span className={`side-row-line ${LINE_CLASS[line.tone]}`} data-testid="side-row-line">
        {line.text}
      </span>
      <span className="side-row-meta">
        {root.agent && (
          <span className="side-who">
            <AgentDot agents={agents} name={root.agent} />
            {displayName(root.agent)}
          </span>
        )}
        {root.from && (
          <span className="side-who">
            from <AgentDot agents={agents} name={root.from} />
            {displayName(root.from)}
          </span>
        )}
        <SideTime at={root.askedAt} />
      </span>
    </button>
  )
}

const chipColor = (chip: PickChip, agents: AgentSummary[]): string | null => {
  const agent = chip.agent ? findAgent(agents, chip.agent) : undefined
  return agent && agent.error === null ? agentColor(agent.color) : null
}

/** The question box at the top of the panel, with "Answer from" chips where there is a choice. */
function SideInput({
  chat,
  agents,
  sourceExists,
  list,
  text,
  onText,
  pick,
  onPick,
  onAsk,
  onAsked,
  focusRequest
}: {
  chat: ChatMeta
  agents: AgentSummary[]
  sourceExists: boolean
  list: SideQuestion[]
  text: string
  onText(text: string | ((prev: string) => string)): void
  pick: string
  onPick(key: string): void
  onAsk(text: string): Promise<string>
  onAsked(ids: string[]): void
  /** Bumped by the + tab: the box takes the keyboard focus. */
  focusRequest: number
}) {
  const chips = useMemo(() => pickChips(chat, agents, sourceExists, list), [chat, agents, sourceExists, list])
  // A pick that became unusable (Both once a slot fills, A once its chat is gone) falls back to the first usable chip.
  const chosen = (chips.find((c) => c.key === pick && c.disabled === null) ?? chips.find((c) => c.disabled === null))?.key ?? ''
  useEffect(() => {
    if (chosen !== pick) onPick(chosen)
  }, [chosen, pick, onPick])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const asking = useRef(false) // a guard, not `disabled`: a disabled box would drop its focus
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (focusRequest > 0) box.current?.focus()
  }, [focusRequest])
  const texts = sideTexts(chat, chosen, text)

  const ask = async (): Promise<void> => {
    if (texts.length === 0 || asking.current) return
    if (tooLong(texts)) {
      setError(`Question is longer than ${COMMAND_PROMPT_MAX} characters`)
      box.current?.focus()
      return
    }
    asking.current = true
    setBusy(true)
    setError(null)
    const sent = text
    const ids: string[] = []
    let done = true
    // In order, so Both's second answer (the asker's) lands on top; the first failure stops the rest.
    for (const t of texts) {
      try {
        ids.push(await onAsk(t))
      } catch (e) {
        setError(errorMessage(e))
        done = false
        break
      }
    }
    // Text typed while the ask was in flight belongs to the next one.
    if (done) onText((prev) => (prev === sent ? '' : prev))
    asking.current = false
    setBusy(false)
    box.current?.focus()
    if (done) onAsked(ids)
  }
  return (
    <form
      className="side-ask"
      onSubmit={(e) => {
        e.preventDefault()
        void ask()
      }}
    >
      {chips.length > 0 && (
        <div className="side-picks" role="group" aria-label="Answer from">
          <span className="side-picks-label">Answer from</span>
          {chips.map((c) => {
            const color = chipColor(c, agents)
            return (
              <button
                key={c.key}
                type="button"
                className="side-pick"
                data-testid="side-pick"
                data-pick={c.key}
                aria-pressed={c.key === chosen}
                disabled={c.disabled !== null}
                data-tip={c.disabled ?? undefined}
                onClick={() => onPick(c.key)}
              >
                {c.agent && <span className="file-dot" style={color ? { background: color } : undefined} />}
                {c.label}
              </button>
            )
          })}
        </div>
      )}
      <div className="composer-box">
        <textarea
          ref={box}
          className="composer-input side-input"
          data-testid="side-input"
          rows={1}
          value={text}
          maxLength={COMMAND_PROMPT_MAX}
          placeholder="Ask a side question…"
          aria-label="Ask a side question"
          onChange={(e) => {
            onText(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => askOnEnter(e, () => void ask())}
        />
        <AskButton testId="side-ask" disabled={busy || texts.length === 0} />
      </div>
      {error && (
        <div className="side-error side-input-error" role="alert" data-testid="side-input-error">
          {error}
        </div>
      )}
    </form>
  )
}

/** Each chat's open tabs for this page's life, so leaving the panel or the chat and coming back keeps them. */
const remembered = new Map<string, { ids: string[]; active: string | null }>()

/** One thread's tab, drawn like a Terminal tab: its status dot, its root question, and a close button. */
function ThreadTab({ thread: t, active, onSelect, onClose }: { thread: SideThread; active: boolean; onSelect(): void; onClose(): void }) {
  return (
    <span className={`terminal-tab side-tab${active ? ' on' : ''}`} data-testid="side-tab" data-thread-id={t.id} data-status={t.status}>
      <button
        type="button"
        role="tab"
        aria-selected={active}
        className="terminal-tab-main"
        data-tip={t.root.question}
        data-testid="side-tab-select"
        // A middle click closes the tab, as in a browser; preventing its mousedown stops the autoscroll cursor.
        onMouseDown={(e) => {
          if (e.button === 1) e.preventDefault()
        }}
        onAuxClick={(e) => {
          if (e.button === 1) onClose()
        }}
        onClick={onSelect}
      >
        <ThreadDot thread={t} />
        <span className="terminal-tab-title">{t.root.question}</span>
      </button>
      <button type="button" className="terminal-tab-close" data-testid="side-tab-close" aria-label="Close tab" onClick={onClose}>
        ✕
      </button>
    </span>
  )
}

/** The side panel's Side questions: an All tab with the question box and every thread, and one tab per opened thread. */
export function SidePanel({
  chat,
  chats,
  list,
  agents,
  focusId,
  focusRequest,
  failed,
  sourceExists,
  onRetry,
  onAsk,
  onFollow,
  onBack,
  onClose,
  onShowInChat,
  onStop,
  onAgain,
  onOpenLink
}: Props) {
  const listRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const threads = useMemo(() => sideThreads(list), [list])
  const groups = useMemo(() => groupThreads(threads, groupTime), [threads])
  // The drafts live here, not in the boxes, so switching tabs loses no typed text or pick.
  // The panel is keyed by chat id, so every chat starts empty and on its default pick.
  const [askText, setAskText] = useState('')
  const [pick, setPick] = useState('')
  const [askFocus, setAskFocus] = useState(0)
  const [followTexts, setFollowTexts] = useState<Record<string, string>>({})
  // A request already listed opens its thread on the first render, so the list never flashes before it.
  const initial = focusId ? threadOf(threads, focusId) : undefined
  const [tabs, setTabs] = useState<string[]>(() => {
    const ids = remembered.get(chat.id)?.ids ?? []
    return initial ? addSideTab(ids, initial.id) : ids
  })
  // The shown tab: null is All. `id` is always a thread's root id.
  const [open, setOpen] = useState<ThreadOpen | null>(() => {
    if (initial) return { id: initial.id, focus: focusId }
    const active = remembered.get(chat.id)?.active
    return active ? { id: active, focus: null } : null
  })
  const show = useCallback((o: ThreadOpen): void => {
    setTabs((ids) => addSideTab(ids, o.id))
    setOpen(o)
  }, [])

  // A focus request names any entry; it waits here until the list holds it.
  const handled = useRef<string | null>(open?.focus ? `${focusRequest}:${open.focus}` : null)
  useEffect(() => {
    if (!focusId) return
    const request = `${focusRequest}:${focusId}`
    if (handled.current === request) return
    const t = threadOf(threads, focusId)
    if (!t) return
    handled.current = request
    show({ id: t.id, focus: focusId })
  }, [focusId, focusRequest, threads, show])

  // An id just asked may not be listed yet, so only a thread that was listed and then went away loses its tab.
  // Remembered tabs were listed before; an empty list may be one still loading, so it prunes nothing.
  const seen = useRef<Set<string> | null>(null)
  seen.current ??= new Set(remembered.get(chat.id)?.ids)
  useEffect(() => {
    if (threads.length === 0 || !seen.current) return
    for (const t of threads) seen.current.add(t.id)
    const live = new Set(threads.map((t) => t.id))
    setTabs((ids) => {
      const next = pruneSideTabs(ids, live, seen.current ?? new Set())
      return next.length === ids.length ? ids : next
    })
  }, [threads])
  const thread = open === null ? undefined : threadOf(threads, open.id)
  useEffect(() => {
    if (open !== null && !thread && threads.length > 0 && seen.current?.has(open.id)) setOpen(null)
  }, [open, thread, threads.length])

  useEffect(() => {
    remembered.set(chat.id, { ids: tabs, active: open?.id ?? null })
  }, [chat.id, tabs, open])

  const activeId = thread ? thread.id : null
  // A tab opened past the strip's edge scrolls into view.
  useEffect(() => {
    const el = tabsRef.current?.querySelector<HTMLElement>(activeId ? `[data-thread-id="${CSS.escape(activeId)}"]` : '.side-tab-all')
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId])

  const closeTab = (id: string): void => {
    const next = closeSideTab(tabs, id, activeId)
    setTabs(next.ids)
    if (next.active !== activeId) setOpen(next.active ? { id: next.active, focus: null } : null)
  }

  return (
    <aside className="files-panel side-panel" data-testid="side-panel" aria-label="Side questions">
      <header className="files-head">
        <span className="side-head-title">
          <SideBackButton onBack={onBack} />
          <span className="files-title">Side questions · {threads.length}</span>
        </span>
        <button type="button" className="icon-btn" data-testid="side-close" aria-label="Close side questions" onClick={onClose}>
          ✕
        </button>
      </header>
      <div className="terminal-tabs side-tabs" role="tablist" aria-label="Side question tabs" data-testid="side-tabs" ref={tabsRef}>
        <span className={`terminal-tab side-tab-all${activeId === null ? ' on' : ''}`}>
          <button
            type="button"
            role="tab"
            aria-selected={activeId === null}
            className="terminal-tab-main"
            data-testid="side-tab-list"
            data-tip="Every side question"
            onClick={() => setOpen(null)}
          >
            <svg className="side-tab-icon" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3 4.5h10M3 8h10M3 11.5h10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            <span className="terminal-tab-title">All</span>
          </button>
        </span>
        {tabs.map((id) => {
          const t = threadOf(threads, id)
          return t ? (
            <ThreadTab
              key={id}
              thread={t}
              active={activeId === id}
              onSelect={() => show({ id, focus: null })}
              onClose={() => closeTab(id)}
            />
          ) : null
        })}
        <button
          type="button"
          className="terminal-add"
          data-testid="side-tab-new"
          aria-label="New side question"
          data-tip="New side question"
          onClick={() => {
            setOpen(null)
            setAskFocus((n) => n + 1)
          }}
        >
          +
        </button>
      </div>
      {thread && open !== null ? (
        <SideThreadView
          key={thread.id}
          thread={thread}
          open={open}
          chat={chat}
          chats={chats}
          agents={agents}
          sourceExists={sourceExists}
          draft={followTexts[thread.id] ?? ''}
          onDraft={(text) =>
            setFollowTexts((prev) => ({ ...prev, [thread.id]: typeof text === 'function' ? text(prev[thread.id] ?? '') : text }))
          }
          onShowInChat={() => onShowInChat(thread.id)}
          onFollow={(text) => onFollow(thread.id, text)}
          onStop={onStop}
          onAgain={onAgain}
          onOpenLink={onOpenLink}
        />
      ) : (
        <>
          <SideInput
            chat={chat}
            agents={agents}
            sourceExists={sourceExists}
            list={list}
            text={askText}
            onText={setAskText}
            pick={pick}
            onPick={setPick}
            onAsk={onAsk}
            focusRequest={askFocus}
            // One question opens its thread in a new tab to watch it and follow up; Both's two land on top of the newest-first list.
            onAsked={(ids) => {
              if (ids.length === 1) show({ id: ids[0], focus: null, box: true })
              else listRef.current?.scrollTo({ top: 0 })
            }}
          />
          <div className="side-list" ref={listRef}>
            {failed && (
              <div className="file-note" role="alert">
                Couldn't load side questions.{' '}
                <button type="button" className="btn small" data-testid="side-retry" onClick={onRetry}>
                  Retry
                </button>
              </div>
            )}
            {!failed && threads.length === 0 && <div className="file-note">No side questions yet.</div>}
            {groups.map((g) => (
              <section key={g.key} className="dispatch-group" data-testid="side-group">
                <div className="dispatch-group-head">{g.label}</div>
                {g.rows.map((t) => (
                  <SideRow key={t.id} thread={t} agents={agents} onOpen={() => show({ id: t.id, focus: null })} />
                ))}
              </section>
            ))}
          </div>
        </>
      )}
    </aside>
  )
}
