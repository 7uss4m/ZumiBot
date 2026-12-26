import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import { PLAN_TOOL } from '@zumibot/shared/plans'
import { QUESTION_TOOL } from '@zumibot/shared/questions'
import type { ChatItem } from '@zumibot/shared/types'
import { splitBoardPrompt } from '@zumibot/shared/whiteboard'
import type { ApprovalItem, ApprovalReply } from '../state/approvals'
import { waitingLine } from '../state/guest'
import { AttachmentChip } from '../components/Attachments'
import { ItemBoundary } from '../components/ErrorBoundary'
import { ForeignContent, Markdown } from '../components/Markdown'
import { PlanCard } from '../components/PlanCard'
import { QuestionCard } from '../components/QuestionCard'

const NEAR_BOTTOM_PX = 80
const OLDER_PX = 300
const PLAN_HELD = 'Waiting for the owner to approve the plan'

interface Props {
  items: readonly ChatItem[]
  streaming: string
  running: boolean
  waiting: boolean
  loading: boolean
  hasOlder: boolean
  onLoadOlder: () => void
  /** The guest's own name: their bubbles sit on the right, anyone else's (the owner, another guest) on the left under a name. */
  me: string
  allowPlans: boolean
  onAnswer: (requestId: string, reply: ApprovalReply) => void
  /** Drawn when the chat is empty. */
  empty: ReactNode
}

/**
 * The guest's thread. A slim list, not the owner's MessageList: that one is built on ChatMeta and carries edit, fork,
 * reactions, Allow cards, notes and the rest of the owner's state. It reuses what a guest sees: Markdown, the question
 * card and the plan card.
 */
export function GuestMessages({
  items,
  streaming,
  running,
  waiting,
  loading,
  hasOlder,
  onLoadOlder,
  me,
  allowPlans,
  onAnswer,
  empty
}: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const lastTop = useRef<{ first: string | null; height: number } | null>(null)

  // Follows the newest text while the reader is at the bottom; an older page going in above keeps the place.
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    const prev = lastTop.current
    const first = items[0]?.id ?? null
    if (prev !== null && prev.first !== first && prev.first !== null && !stick.current) el.scrollTop += el.scrollHeight - prev.height
    else if (stick.current) el.scrollTop = el.scrollHeight
    lastTop.current = { first, height: el.scrollHeight }
  })

  const onScroll = (): void => {
    const el = scroller.current
    if (!el) return
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX
    if (hasOlder && el.scrollTop < OLDER_PX) onLoadOlder()
  }

  // The held notice is drawn once, as the waiting line below the thread.
  const blocks = useMemo(() => blocksOf(items.filter((i) => !(i.type === 'notice' && i.kind === 'held'))), [items])
  const showWorking = running && !waiting && streaming === ''

  // The thread is the owner's server's text on a guest page: no in-app links (a `/chat/abc` link would put an owner path in
  // the guest's address bar), no images, no diagrams (see ForeignContent).
  return (
    <ForeignContent.Provider value={true}>
      <div className="messages guest-messages" ref={scroller} onScroll={onScroll} data-testid="guest-messages">
        <div className="messages-inner">
          {loading ? (
            <div className="chat-loading" role="status">
              <span className="spinner" aria-label="Loading" />
            </div>
          ) : blocks.length === 0 && streaming === '' ? (
            empty
          ) : (
            <>
              {blocks.map((b) => (
                <Fragment key={b.key}>
                  <ItemBoundary>
                    {b.tools ? (
                      <ToolLine tools={b.tools} />
                    ) : (
                      <Row item={b.item} me={me} allowPlans={allowPlans} running={running} onAnswer={onAnswer} />
                    )}
                  </ItemBoundary>
                </Fragment>
              ))}
              {streaming !== '' && (
                <div className="bubble assistant" data-streaming data-testid="streaming-bubble" dir="auto">
                  <Markdown text={streaming} live images={false} />
                </div>
              )}
            </>
          )}
          {waiting && (
            <div className="notice guest-waiting" role="status" data-testid="guest-waiting">
              {waitingLine(items)}
            </div>
          )}
          {showWorking && (
            <div className="working">
              <span className="spinner" role="status" aria-label="Reply running" /> Working…
            </div>
          )}
        </div>
      </div>
    </ForeignContent.Provider>
  )
}

type ToolItem = Extract<ChatItem, { type: 'tool' }>
type Block = { key: string; item: ChatItem; tools?: undefined } | { key: string; tools: ToolItem[]; item?: undefined }

// A run of tool calls is one quiet line.
function blocksOf(rows: readonly ChatItem[]): Block[] {
  const out: Block[] = []
  for (const item of rows) {
    const last = out.at(-1)
    if (item.type !== 'tool') out.push({ key: item.id, item })
    else if (last?.tools) last.tools.push(item)
    else out.push({ key: item.id, tools: [item] })
  }
  return out
}

// A guest sees which tools ran, never their input or output (the server blanks both).
function ToolLine({ tools }: { tools: readonly ToolItem[] }) {
  const names = [...new Set(tools.map((t) => t.name))].join(', ')
  const failed = tools.some((t) => t.blocked || t.isError)
  return (
    <div className={failed ? 'guest-tool failed' : 'guest-tool'} data-testid="guest-tool">
      {tools.length > 1 ? `${tools.length} steps: ${names}` : names}
    </div>
  )
}

function Row({
  item,
  me,
  allowPlans,
  running,
  onAnswer
}: {
  item: ChatItem
  me: string
  allowPlans: boolean
  running: boolean
  onAnswer: (requestId: string, reply: ApprovalReply) => void
}) {
  switch (item.type) {
    case 'user': {
      const mine = item.guest?.name === me
      const sketch = splitBoardPrompt(item.text)
      const said = sketch ? sketch.note : item.text
      // The owner's messages carry no `guest`; another guest's carry theirs.
      const who = item.guest?.name ?? 'Owner'
      return (
        <div className={mine ? 'guest-msg mine' : 'guest-msg'} data-testid="guest-user-message">
          {!mine && <div className="guest-author">{who}</div>}
          {sketch && <AttachmentChip name="Whiteboard" />}
          {(said !== '' || !sketch) && (
            <div className="bubble user" dir="auto">
              {said}
            </div>
          )}
        </div>
      )
    }
    case 'assistant':
      return (
        <div className="guest-msg" data-testid="agent-message">
          {item.agent !== undefined && <div className="guest-author">{displayName(item.agent)}</div>}
          <div className="bubble assistant" dir="auto">
            {/* images off: a link into the owner's files would only fail for a guest */}
            <Markdown text={item.text} images={false} />
          </div>
        </div>
      )
    case 'notice':
      if (item.kind === 'expired' || item.kind === 'fresh') {
        return (
          <div className="divider" role="separator">
            <span>{item.text}</span>
          </div>
        )
      }
      return <div className="notice">{item.text}</div>
    case 'error':
      return (
        <div className="bubble error" data-testid="error-bubble" role="alert">
          {item.text}
        </div>
      )
    case 'approval':
      return <Card item={item} allowPlans={allowPlans} running={running} onAnswer={onAnswer} />
    default:
      return null
  }
}

function Card({
  item,
  allowPlans,
  running,
  onAnswer
}: {
  item: ApprovalItem
  allowPlans: boolean
  running: boolean
  onAnswer: (requestId: string, reply: ApprovalReply) => void
}) {
  if (item.toolName === QUESTION_TOOL) return <QuestionCard item={item} chatRunning={running} onAnswer={onAnswer} />
  // Approve and Keep planning are the owner's unless the invite lets plans through.
  if (item.toolName === PLAN_TOOL)
    return <PlanCard item={item} chatRunning={running} onAnswer={onAnswer} {...(allowPlans ? {} : { heldLine: PLAN_HELD })} />
  return null
}
