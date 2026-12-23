import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type ReactNode
} from 'react'
import {
  TODO_STATUSES,
  unanswered,
  type TaskState,
  type TodoBoard as Board,
  type TodoItem,
  type TodoPriority,
  type TodoStatus
} from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { agentInk } from '../state/bot'
import {
  COLLAPSED_KEY,
  COLUMN_LABEL,
  DRAWER_EXPANDED_KEY,
  NO_FILTER,
  applyOptimisticMoves,
  assigneeLabel,
  avatarInitials,
  boardAssignees,
  boardColumns,
  boardCreators,
  cardNeighbors,
  cardStepKey,
  clearSettledMoves,
  columnOf,
  creatorLabel,
  dropAction,
  familyLines,
  subtaskCounts,
  filterActive,
  filterCount,
  kanbanOrder,
  parseCollapsed,
  pendingStatusMap,
  toggleCollapsed,
  type BoardFilter,
  type CardNeighbors,
  type PendingMove
} from '../state/todoBoard'
import { COLUMN_PAGE_SIZE, ESTIMATED_CARD_HEIGHT, nextPageLimit, shouldLoadMore, virtualWindow } from '../state/todoVirtual'
import { STATE_LABEL, cardStateFromMap, quickFolder, statusTone } from '../state/todoCard'
import { ageLabel, isOld } from '../state/todosPage'
import { GRID_SORT, SHOW_DONE_KEY, SHOW_SUBTASKS_KEY, gridRows, type GridSort, type TodoView } from '../state/todoGrid'
import { Markdown } from './Markdown'
import { todosPath } from '../state/route'
import { AssigneeMenu } from './TodoAssignee'
import { PRIORITY_OPTIONS, PriorityIcon, PriorityTag, priorityName } from './TodoPriority'
import { TodoCard, TodoCardEnvContext, TodoHints, TodoListContext } from './TodoCard'
import { TodoFilters } from './TodoFilters'
import { TodoGrid } from './TodoGrid'
import { NightShiftPanel } from './NightShiftPanel'
import { TodoAddForm, TodoUndoToast, useTodoActions } from './TodoParts'

// Per device; storage can be blocked or throw, and the board works without it.
function loadCollapsed(): TodoStatus[] {
  try {
    return parseCollapsed(localStorage.getItem(COLLAPSED_KEY))
  } catch {
    return []
  }
}
function saveCollapsed(list: TodoStatus[]): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(list))
  } catch {
    /* not remembered */
  }
}
// The drawer's size (expanded: the card left, its comments right) is per device too.
function loadExpanded(): boolean {
  try {
    return localStorage.getItem(DRAWER_EXPANDED_KEY) === '1'
  } catch {
    return false
  }
}
function saveExpanded(on: boolean): void {
  try {
    localStorage.setItem(DRAWER_EXPANDED_KEY, on ? '1' : '0')
  } catch {
    /* not remembered */
  }
}
// The grid hides completed cards until asked; the choice is per device.
function loadShowDone(): boolean {
  try {
    return localStorage.getItem(SHOW_DONE_KEY) === '1'
  } catch {
    return false
  }
}
function saveShowDone(on: boolean): void {
  try {
    localStorage.setItem(SHOW_DONE_KEY, on ? '1' : '0')
  } catch {
    /* not remembered */
  }
}

function loadShowSubtasks(): boolean {
  try {
    return localStorage.getItem(SHOW_SUBTASKS_KEY) === '1'
  } catch {
    return false
  }
}
function saveShowSubtasks(on: boolean): void {
  try {
    localStorage.setItem(SHOW_SUBTASKS_KEY, on ? '1' : '0')
  } catch {
    /* not remembered */
  }
}

const MOVE_TOAST_MS = 5000

const VIEWS: { view: TodoView; label: string; icon: string }[] = [
  { view: 'kanban', label: 'Kanban', icon: 'M2.5 3h3v10h-3zM6.5 3h3v7h-3zM10.5 3h3v5h-3z' },
  { view: 'grid', label: 'Grid', icon: 'M2.5 3h11v10h-11zM2.5 6.5h11M2.5 9.75h11M6.5 3v10' }
]

const CollapseIcon = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      d={open ? 'M9.5 4L5.5 8l4 4' : 'M6.5 4l4 4-4 4'}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

interface Props {
  /** null until the first answer. */
  board: Board | null
  agents: AgentSummary[]
  chats: ChatMeta[]
  approvals: Record<string, number>
  /** The card shown in the drawer (the address's `/todos/<id>`); null: none. */
  openId: string | null
  onOpen: (id: string | null) => void
  onRefresh: () => void
  now: number
  /** Kanban (the default each time the app starts) or Grid; held by the app, so it lasts while the page is left. */
  view: TodoView
  onView: (view: TodoView) => void
  /** Search, assignee and creator, for both views; held by the app with the view. */
  filter: BoardFilter
  onFilter: (filter: BoardFilter) => void
  /** The server is a VPS: the Night Shift panel's closed-lid note is for a PC serving itself. */
  vps?: boolean
}

/**
 * The task board: every task, wherever it was made, as Kanban (a column per status) or Grid (one sortable table). A card is dragged (or moved with its menu or
 * its drawer's Status) to any column. To do starts its agent, New and Done stop it; one nobody is assigned asks who first.
 * A task chat's turns move its card on by themselves: In progress, then Blocked, In review or New.
 */
export function TodoBoard({
  board,
  agents,
  chats,
  approvals,
  openId,
  onOpen,
  onRefresh,
  now,
  view,
  onView,
  filter,
  onFilter,
  vps = false
}: Props) {
  const actions = useTodoActions(null, onRefresh)
  const [showDone, setShowDone] = useState(loadShowDone)
  const showCompleted = (on: boolean): void => {
    setShowDone(on)
    saveShowDone(on)
  }
  const [showSubtasks, setShowSubtasks] = useState(loadShowSubtasks)
  const toggleSubtasks = (on: boolean): void => {
    setShowSubtasks(on)
    saveShowSubtasks(on)
  }
  const [error, setError] = useState<string | null>(null)
  const [moveToast, setMoveToast] = useState<string | null>(null)
  const moveToastTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(moveToastTimer.current), [])
  const showMoveToast = useCallback((msg: string): void => {
    setMoveToast(msg)
    clearTimeout(moveToastTimer.current)
    moveToastTimer.current = setTimeout(() => setMoveToast(null), MOVE_TOAST_MS)
  }, [])
  const dismissMoveToast = useCallback((): void => {
    clearTimeout(moveToastTimer.current)
    setMoveToast(null)
  }, [])
  // Optimistic status moves: cards move immediately on drop/change, and roll back with a toast if the API fails.
  const [pendingMoves, setPendingMoves] = useState<Record<string, PendingMove>>({})
  const moveToken = useRef(0)
  const latestMoveTokenRef = useRef(new Map<string, number>())
  useEffect(() => {
    setPendingMoves((cur) => clearSettledMoves(cur))
  }, [board])
  // A card nobody has, dropped on To do or In progress: its drawer opens with the assignee picker up, then it moves.
  const [assigning, setAssigning] = useState<{ id: string; then: TodoStatus } | null>(null)
  const [drag, setDrag] = useState<{ id: string; from: TodoStatus } | null>(null)
  const dragRef = useRef<{ id: string; from: TodoStatus } | null>(null)
  const [over, setOver] = useState<TodoStatus | null>(null)
  // Columns folded to a strip: still a place to drop on, with their count.
  const [collapsed, setCollapsed] = useState<TodoStatus[]>(loadCollapsed)
  const toggle = useCallback((col: TodoStatus): void => {
    setCollapsed((list) => {
      const next = toggleCollapsed(list, col)
      saveCollapsed(next)
      return next
    })
  }, [])
  const overrides = useMemo(() => pendingStatusMap(pendingMoves), [pendingMoves])
  const effectiveBoard = useMemo(() => (board ? applyOptimisticMoves(board, pendingMoves) : null), [board, pendingMoves])
  const allItems = useMemo(() => (effectiveBoard ? [...effectiveBoard.open, ...effectiveBoard.done] : []), [effectiveBoard])
  const allItemsRef = useRef(allItems)
  allItemsRef.current = allItems
  const families = useMemo(() => familyLines(allItems), [allItems])
  const counts = useMemo(() => subtaskCounts(allItems), [allItems])
  const agentByName = useMemo(() => new Map(agents.map((a) => [a.name, a])), [agents])
  const chatById = useMemo(() => new Map(chats.map((c) => [c.id, c])), [chats])
  const cols = useMemo(
    () => (effectiveBoard ? boardColumns(effectiveBoard, chats, approvals, filter, overrides, showSubtasks) : null),
    [effectiveBoard, chats, approvals, filter, overrides, showSubtasks]
  )
  const creators = useMemo(() => boardCreators(effectiveBoard), [effectiveBoard])
  const assignees = useMemo(() => boardAssignees(effectiveBoard), [effectiveBoard])
  const filtering = filterActive(filter)
  const filterKey = `${filter.text}\0${filter.creator}\0${filter.assignee}\0${filter.priority}`
  // A phone folds the filters behind the head's Filters button, so the board keeps the screen; they start open while
  // one is set (filters outlive the page), so a filtered board never hides why.
  const [toolsOpen, setToolsOpen] = useState(filtering)
  const filtersSet = filterCount(filter)
  const openItem = useMemo(
    () => (openId === null || !effectiveBoard ? null : (allItems.find((i) => i.id === openId) ?? null)),
    [openId, effectiveBoard, allItems]
  )
  // The grid's sort lives here, so the drawer steps through the rows in the order the table shows them.
  const [sort, setSort] = useState<GridSort>(GRID_SORT)
  const order = useMemo(() => {
    if (!effectiveBoard || !cols) return []
    return view === 'grid'
      ? gridRows(effectiveBoard, chats, approvals, filter, sort, showDone, overrides, showSubtasks).map((r) => r.item.id)
      : kanbanOrder(cols)
  }, [effectiveBoard, cols, view, chats, approvals, filter, sort, showDone, overrides, showSubtasks])
  const neighbors = useMemo(() => cardNeighbors(order, openId), [order, openId])

  const run = useCallback(
    async (what: () => Promise<unknown>): Promise<void> => {
      setError(null)
      try {
        await what()
      } catch (e) {
        setError(errorMessage(e))
      }
      onRefresh()
    },
    [onRefresh]
  )
  /** A card going to `to`: an optimistic move (rolls back with a toast on failure), or the assignee picker when nobody has it. */
  const moveCard = useCallback(
    (item: TodoItem, from: TodoStatus, to: TodoStatus): void => {
      const act = dropAction(item, from, to)
      if (!act) return
      if (act.kind === 'assign') {
        setAssigning({ id: item.id, then: act.to })
        onOpen(item.id)
        return
      }
      const token = ++moveToken.current
      const at = Date.now()
      latestMoveTokenRef.current.set(item.id, token)
      setError(null)
      setPendingMoves((cur) => ({ ...cur, [item.id]: { to: act.to, token, at, settled: false } }))
      void api.todos.move(item.id, act.to).then(
        () => {
          if (latestMoveTokenRef.current.get(item.id) !== token) return
          setPendingMoves((cur) => {
            const entry = cur[item.id]
            if (!entry || entry.token !== token) return cur
            return { ...cur, [item.id]: { ...entry, settled: true } }
          })
          onRefresh()
        },
        (e) => {
          if (latestMoveTokenRef.current.get(item.id) !== token) return
          setPendingMoves((cur) => {
            const entry = cur[item.id]
            if (!entry || entry.token !== token) return cur
            const next = { ...cur }
            delete next[item.id]
            return next
          })
          showMoveToast(`Failed to update task: ${errorMessage(e)}`)
          onRefresh()
        }
      )
    },
    [onOpen, onRefresh, showMoveToast]
  )

  const chatsRef = useRef(chats)
  chatsRef.current = chats
  /** The assignee menu's pick: an agent gets the folder the drawer's picker would start at, without asking. */
  const assignCard = useCallback(
    (item: TodoItem, who: string | null): void => {
      void run(async () => {
        let folder: string | null = null
        if (who !== null && who !== 'user') {
          folder =
            quickFolder(item, who, chatsRef.current.find((c) => c.id === item.from.chatId) ?? null) ?? (await api.app.newChatFolder(who))
        }
        await api.todos.assign(item.id, who, folder)
      })
    },
    [run]
  )

  const priorityCard = useCallback(
    (item: TodoItem, p: TodoPriority | null): void => {
      void run(() => api.todos.setPriority(item.id, p))
    },
    [run]
  )

  const openIdRef = useRef(openId)
  openIdRef.current = openId
  const removeActionRef = useRef(actions.remove)
  removeActionRef.current = actions.remove

  const openCard = useCallback(
    (id: string): void => {
      setAssigning(null)
      onOpen(id)
    },
    [onOpen]
  )
  // onOpen lets the drawer's Subtasks list open one subtask's card in place of the main task's.
  const listEnv = useMemo(() => ({ chatId: null, onRefresh, onOpen: openCard }), [onRefresh, openCard])
  const removeCard = useCallback(
    (item: TodoItem): void => {
      if (openIdRef.current === item.id) onOpen(null)
      void removeActionRef.current(item)
    },
    [onOpen]
  )

  const onDragStart = useCallback((e: DragEvent, item: TodoItem, from: TodoStatus): void => {
    e.dataTransfer.setData('text/plain', item.id)
    e.dataTransfer.effectAllowed = 'move'
    const next = { id: item.id, from }
    dragRef.current = next
    setDrag(next)
  }, [])
  const end = useCallback((): void => {
    dragRef.current = null
    setDrag(null)
    setOver(null)
  }, [])
  // Safety net: if a dragged card leaves the board mid-drag (e.g. removed elsewhere), dragend on window still clears drag state.
  useEffect(() => {
    if (drag === null) return
    window.addEventListener('dragend', end)
    return () => window.removeEventListener('dragend', end)
  }, [drag, end])
  const onDragOverCol = useCallback((col: TodoStatus): void => {
    setOver((o) => (o === col ? o : col))
  }, [])
  const onDragLeaveCol = useCallback((col: TodoStatus): void => {
    setOver((o) => (o === col ? null : o))
  }, [])
  const onDropCol = useCallback(
    (col: TodoStatus, e: DragEvent): void => {
      e.preventDefault()
      const d = dragRef.current
      end()
      const item = d ? allItemsRef.current.find((i) => i.id === d.id) : undefined
      if (d && item) moveCard(item, d.from, col)
    },
    [end, moveCard]
  )

  return (
    <TodoListContext.Provider value={listEnv}>
      <section className="todos-page board-page" data-testid="todo-board" aria-label="To-dos">
        <header className="todos-page-head board-head">
          <div className="todos-page-title">
            <h2>To-dos</h2>
            <span className="todos-page-who">Every task, wherever it was made</span>
          </div>
          {effectiveBoard && (
            <span className="count-badge todos-page-count" data-testid="board-open-count">
              {effectiveBoard.open.length} open
            </span>
          )}
          <span className="grow" />
          <NightShiftPanel board={effectiveBoard} agents={agents} chats={chats} now={now} local={!vps && 'zumibotDesktop' in window} />
          <div className="board-views" role="group" aria-label="View">
            {VIEWS.map((v) => (
              <button
                key={v.view}
                type="button"
                className={view === v.view ? 'board-view on' : 'board-view'}
                data-testid="board-view"
                data-view={v.view}
                aria-pressed={view === v.view}
                onClick={() => onView(v.view)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d={v.icon} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
                </svg>
                {v.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={toolsOpen ? 'board-tools-toggle on' : 'board-tools-toggle'}
            data-testid="board-tools-toggle"
            aria-expanded={toolsOpen}
            aria-controls="board-tools"
            onClick={() => setToolsOpen(!toolsOpen)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2.5 3.5h11l-4.25 5v4l-2.5 1.25V8.5z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
            Filters
            {filtersSet > 0 && (
              <span className="board-tools-count" data-testid="board-tools-count">
                {filtersSet}
              </span>
            )}
          </button>
        </header>
        <div className="board-bar">
          <div className="board-add">
            <TodoAddForm actions={actions} primary />
          </div>
          <TodoFilters
            filter={filter}
            onFilter={onFilter}
            assignees={assignees}
            creators={creators}
            folded={!toolsOpen}
            showSubtasks={showSubtasks}
            onShowSubtasks={toggleSubtasks}
            {...(view === 'grid' ? { showDone, onShowDone: showCompleted } : {})}
          />
        </div>
        {(error || actions.error) && (
          <div className="side-error todo-error" role="alert" data-testid="board-error">
            {error ?? actions.error}
          </div>
        )}
        {cols === null || effectiveBoard === null ? (
          <div className="file-note" data-testid="board-loading">
            Loading…
          </div>
        ) : view === 'grid' ? (
          <TodoGrid
            board={effectiveBoard}
            chats={chats}
            approvals={approvals}
            filter={filter}
            showDone={showDone}
            showSubtasks={showSubtasks}
            onShowDone={showCompleted}
            sort={sort}
            onSort={setSort}
            onClearFilter={() => onFilter(NO_FILTER)}
            openId={openId}
            now={now}
            onOpen={openCard}
            onMove={moveCard}
            agents={agents}
            onAssign={assignCard}
            onPriority={priorityCard}
            overrides={overrides}
            onRemove={(ids) => {
              if (openId !== null && ids.includes(openId)) onOpen(null)
              void actions.removeIds(ids)
            }}
          />
        ) : (
          <div className="board-columns" data-testid="board-columns">
            {TODO_STATUSES.map((col) => {
              const items = cols[col]
              const canDrop = drag !== null && drag.from !== col
              const folded = collapsed.includes(col)
              // Done counts every done card, also the older ones not loaded, unless a filter picks among them.
              const count = col === 'done' && !filtering ? effectiveBoard.doneTotal : items.length
              const olderDone =
                col === 'done' && !filtering && effectiveBoard.doneTotal > effectiveBoard.done.length
                  ? effectiveBoard.doneTotal - effectiveBoard.done.length
                  : 0
              return (
                <BoardColumn
                  key={col}
                  col={col}
                  items={items}
                  count={count}
                  olderDone={olderDone}
                  folded={folded}
                  filtering={filtering}
                  filterKey={filterKey}
                  canDrop={canDrop}
                  isOver={canDrop && over === col}
                  draggingId={drag?.from === col ? drag.id : null}
                  openId={openId}
                  families={families}
                  counts={counts}
                  agents={agents}
                  agentByName={agentByName}
                  chatById={chatById}
                  approvals={approvals}
                  now={now}
                  onToggle={toggle}
                  onOpen={openCard}
                  onRemove={removeCard}
                  onAssign={assignCard}
                  onPriority={priorityCard}
                  onDragStart={onDragStart}
                  onDragEnd={end}
                  onDragOverCol={onDragOverCol}
                  onDragLeaveCol={onDragLeaveCol}
                  onDropCol={onDropCol}
                />
              )
            })}
          </div>
        )}
        {/* The board dims under the drawer; a click there closes it, as Esc does. */}
        {openId !== null && (
          <div
            className="board-scrim"
            data-testid="board-scrim"
            aria-hidden="true"
            onClick={() => {
              setAssigning(null)
              onOpen(null)
            }}
          />
        )}
        {openId !== null && (
          <CardDrawer
            item={openItem}
            loaded={board !== null}
            assignThen={assigning?.id === openId ? assigning.then : null}
            colOverride={overrides?.[openId] ?? null}
            neighbors={neighbors}
            onMove={moveCard}
            onStep={(id) => {
              setAssigning(null)
              onOpen(id)
            }}
            onClose={() => {
              setAssigning(null)
              onOpen(null)
            }}
            onRemove={(item) => {
              void actions.remove(item)
              onOpen(null)
            }}
          />
        )}
        <TodoUndoToast actions={actions} />
        {moveToast !== null && (
          <div
            className={actions.undo ? 'todo-toast board-move-toast above-undo' : 'todo-toast board-move-toast'}
            role="alert"
            data-testid="board-move-toast"
          >
            <span>{moveToast}</span>
            <button
              type="button"
              className="icon-btn board-move-toast-close"
              aria-label="Dismiss"
              data-testid="board-move-toast-close"
              onClick={dismissMoveToast}
            >
              ✕
            </button>
          </div>
        )}
      </section>
    </TodoListContext.Provider>
  )
}

const NO_NEIGHBORS: CardNeighbors = { prev: null, next: null, index: -1, total: 0 }

/**
 * One card's drawer over another page (a chat, the Inbox): what a card's link opens there, so the page stays put. The
 * same drawer as the board's, with no stepping (there is no view order) and the move made plainly, without the board's
 * optimistic column. Kept mounted with no card (`taskId` null) so a removal's Undo outlives the drawer it closed.
 */
export function CardDialog({
  taskId,
  board,
  onRefresh,
  onClose
}: {
  taskId: string | null
  board: Board | null
  onRefresh: () => void
  onClose: () => void
}) {
  const actions = useTodoActions(null, onRefresh)
  const [assignThen, setAssignThen] = useState<TodoStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Another card (or none) starts clean: a pending assign or a failed move belongs to the card it was made on.
  useEffect(() => {
    setAssignThen(null)
    setError(null)
  }, [taskId])
  const item = useMemo(() => (board ? ([...board.open, ...board.done].find((i) => i.id === taskId) ?? null) : null), [board, taskId])
  const listEnv = useMemo(() => ({ chatId: null, onRefresh }), [onRefresh])
  const move = useCallback(
    (it: TodoItem, from: TodoStatus, to: TodoStatus): void => {
      const act = dropAction(it, from, to)
      if (!act) return
      if (act.kind === 'assign') return setAssignThen(act.to)
      setError(null)
      void api.todos.move(it.id, act.to).then(onRefresh, (e) => {
        setError(`Failed to update task: ${errorMessage(e)}`)
        onRefresh()
      })
    },
    [onRefresh]
  )
  return (
    <TodoListContext.Provider value={listEnv}>
      {taskId !== null && (
        <div className="card-dialog" data-testid="card-dialog">
          <div className="board-scrim" data-testid="card-dialog-scrim" aria-hidden="true" onClick={onClose} />
          <CardDrawer
            item={item}
            loaded={board !== null}
            assignThen={assignThen}
            colOverride={null}
            neighbors={NO_NEIGHBORS}
            onMove={move}
            onStep={() => undefined}
            onClose={onClose}
            onRemove={(it) => {
              void actions.remove(it)
              onClose()
            }}
          />
          {error !== null && (
            <div className="todo-toast board-move-toast" role="alert" data-testid="card-dialog-toast">
              <span>{error}</span>
              <button type="button" className="icon-btn board-move-toast-close" aria-label="Dismiss" onClick={() => setError(null)}>
                ✕
              </button>
            </div>
          )}
        </div>
      )}
      {actions.undo && (
        <div className="card-dialog-undo">
          <TodoUndoToast actions={actions} />
        </div>
      )}
    </TodoListContext.Provider>
  )
}

const EMPTY: Record<TodoStatus, string> = {
  new: 'Nothing new.',
  todo: 'Nothing waits to start.',
  blocked: 'No agent is waiting on you.',
  progress: 'No agent is working.',
  review: 'Nothing to check.',
  done: '—'
}

// Field icons: 16px line drawings in the text colour, so dark mode follows.
const Icon = ({ d }: { d: string }) => (
  <svg className="board-field-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
const ICON = {
  status: 'M5.5 2.5h5M5 2.5H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-10a1 1 0 0 0-1-1h-1M6 7h4M6 10h4',
  creator: 'M10.5 3 13 5.5 6 12.5H3.5V10L10.5 3ZM9 4.5 11.5 7',
  priority: 'M3.5 13V10M8 13V7M12.5 13V3.5',
  agent: 'M2 8h2.5l1.5-4 3 8 1.5-4H14',
  questions: 'M6 6a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.2v.5M8 12v.01'
}
const CalendarIcon = () => (
  <svg className="board-card-date-icon" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="2.5" y="3.5" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.4" />
    <path d="M5.5 2v3M10.5 2v3M2.5 7h11" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
)

function Field({ icon, label, children }: { icon: keyof typeof ICON; label: string; children: ReactNode }) {
  return (
    <div className="board-field">
      <Icon d={ICON[icon]} />
      <span className="board-field-label">{label}</span>
      <span className="board-field-value">{children}</span>
    </div>
  )
}

interface BoardColumnProps {
  col: TodoStatus
  items: TodoItem[]
  count: number
  olderDone: number
  folded: boolean
  filtering: boolean
  filterKey: string
  canDrop: boolean
  isOver: boolean
  draggingId: string | null
  openId: string | null
  families: ReadonlyMap<string, string>
  counts: ReadonlyMap<string, { done: number; total: number }>
  agents: AgentSummary[]
  agentByName: ReadonlyMap<string, AgentSummary>
  chatById: ReadonlyMap<string, ChatMeta>
  approvals: Record<string, number>
  now: number
  onToggle: (col: TodoStatus) => void
  onOpen: (id: string) => void
  onRemove: (item: TodoItem) => void
  onAssign: (item: TodoItem, who: string | null) => void
  onPriority: (item: TodoItem, p: TodoPriority | null) => void
  onDragStart: (e: DragEvent, item: TodoItem, from: TodoStatus) => void
  onDragEnd: () => void
  onDragOverCol: (col: TodoStatus) => void
  onDragLeaveCol: (col: TodoStatus) => void
  onDropCol: (col: TodoStatus, e: DragEvent) => void
}

const BoardColumn = memo(function BoardColumn({
  col,
  items,
  count,
  olderDone,
  folded,
  filtering,
  filterKey,
  canDrop,
  isOver,
  draggingId,
  openId,
  families,
  counts,
  agents,
  agentByName,
  chatById,
  approvals,
  now,
  onToggle,
  onOpen,
  onRemove,
  onAssign,
  onPriority,
  onDragStart,
  onDragEnd,
  onDragOverCol,
  onDragLeaveCol,
  onDropCol
}: BoardColumnProps) {
  const cardsRef = useRef<HTMLDivElement>(null)
  const [limit, setLimit] = useState(COLUMN_PAGE_SIZE)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [measureTick, setMeasureTick] = useState(0)
  const heightsRef = useRef(new Map<string, number>())
  const cardElsRef = useRef(new Map<string, HTMLElement>())
  const cardObsRef = useRef<ResizeObserver | null>(null)
  const measureRafRef = useRef(0)
  const scrollRafRef = useRef(0)

  // Reset pagination and scroll position when filters change.
  useEffect(() => {
    setLimit(COLUMN_PAGE_SIZE)
    setScrollTop(0)
    if (cardsRef.current) cardsRef.current.scrollTop = 0
  }, [filterKey])

  // Track the column's visible scroll viewport height, and reset scrollTop across collapse/expand remounts.
  useEffect(() => {
    if (folded) {
      setScrollTop(0)
      return
    }
    const el = cardsRef.current
    if (!el) return
    setScrollTop(el.scrollTop)
    const update = (): void => setViewportHeight(el.clientHeight)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [folded])

  // Observe mounted cards' heights so variable-height virtualization stays exact.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const bump = (): void => {
      if (measureRafRef.current) return
      measureRafRef.current = requestAnimationFrame(() => {
        measureRafRef.current = 0
        setMeasureTick((t) => t + 1)
      })
    }
    const ro = new ResizeObserver((entries) => {
      let changed = false
      const scroller = cardsRef.current
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        const id = el.dataset.todoId
        if (!id) continue
        const h = Math.round(el.offsetHeight)
        const prevH = heightsRef.current.get(id) ?? ESTIMATED_CARD_HEIGHT
        if (h > 0 && Math.abs(prevH - h) > 1) {
          heightsRef.current.set(id, h)
          // Compensate scrollTop when a card above the visible viewport resizes so visible cards stay anchored.
          if (scroller && scroller.scrollTop > 0 && el.offsetTop < scroller.scrollTop) {
            scroller.scrollTop = Math.max(0, scroller.scrollTop + (h - prevH))
          }
          changed = true
        }
      }
      if (changed) bump()
    })
    cardObsRef.current = ro
    for (const el of cardElsRef.current.values()) ro.observe(el)
    return () => {
      ro.disconnect()
      cardObsRef.current = null
      if (measureRafRef.current) {
        cancelAnimationFrame(measureRafRef.current)
        measureRafRef.current = 0
      }
    }
  }, [])

  useEffect(
    () => () => {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current)
    },
    []
  )

  const onMeasure = useCallback((id: string, el: HTMLElement | null): void => {
    const prev = cardElsRef.current.get(id)
    if (prev && prev !== el) {
      cardObsRef.current?.unobserve(prev)
      cardElsRef.current.delete(id)
    }
    if (!el) return
    cardElsRef.current.set(id, el)
    cardObsRef.current?.observe(el)
    const h = Math.round(el.offsetHeight)
    const prevH = heightsRef.current.get(id) ?? ESTIMATED_CARD_HEIGHT
    if (h > 0 && Math.abs(prevH - h) > 1) {
      heightsRef.current.set(id, h)
      const scroller = cardsRef.current
      if (scroller && scroller.scrollTop > 0 && el.offsetTop < scroller.scrollTop) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop + (h - prevH))
      }
      if (!measureRafRef.current) {
        measureRafRef.current = requestAnimationFrame(() => {
          measureRafRef.current = 0
          setMeasureTick((t) => t + 1)
        })
      }
    }
  }, [])

  const loaded = useMemo(() => (items.length > limit ? items.slice(0, limit) : items), [items, limit])
  const loadedIds = useMemo(() => loaded.map((i) => i.id), [loaded])
  const slice = useMemo(
    () => virtualWindow({ ids: loadedIds, heights: heightsRef.current, scrollTop, viewportHeight }),
    [loadedIds, scrollTop, viewportHeight, measureTick]
  )
  const visible = useMemo(() => loaded.slice(slice.start, slice.end), [loaded, slice.start, slice.end])
  // Keep an active drag source mounted even if scrolled/shifted outside the virtual window so dragend always fires.
  const pinnedDragItem = useMemo(() => {
    if (draggingId === null) return null
    if (visible.some((i) => i.id === draggingId)) return null
    return items.find((i) => i.id === draggingId) ?? null
  }, [draggingId, visible, items])

  // Infinite load: advance by 50 when the user scrolls near the bottom of the loaded slice.
  useEffect(() => {
    if (shouldLoadMore(scrollTop, viewportHeight, slice.totalHeight, loaded.length, items.length)) {
      setLimit((cur) => nextPageLimit(cur, items.length))
    }
  }, [scrollTop, viewportHeight, slice.totalHeight, loaded.length, items.length])

  const onScroll = useCallback((): void => {
    if (scrollRafRef.current) return
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = 0
      const el = cardsRef.current
      if (el) setScrollTop(el.scrollTop)
    })
  }, [])

  const cls = ['board-col', folded ? 'collapsed' : '', canDrop ? 'can-drop' : '', isOver ? 'over' : ''].filter(Boolean).join(' ')
  return (
    <section
      className={cls}
      data-testid="board-col"
      data-col={col}
      data-collapsed={folded}
      aria-label={COLUMN_LABEL[col]}
      onDragOver={(e) => {
        if (!canDrop) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        onDragOverCol(col)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
        onDragLeaveCol(col)
      }}
      onDrop={(e) => onDropCol(col, e)}
    >
      {folded ? (
        <button
          type="button"
          className="board-col-strip"
          data-testid="board-col-expand"
          aria-expanded={false}
          aria-label={`Expand ${COLUMN_LABEL[col]}`}
          data-tip={`Expand ${COLUMN_LABEL[col]}`}
          onClick={() => onToggle(col)}
        >
          <CollapseIcon open={false} />
          <span className="board-col-dot" aria-hidden="true" />
          <span className="count-badge" data-testid="board-col-count">
            {count}
          </span>
          <span className="board-col-name">{COLUMN_LABEL[col]}</span>
        </button>
      ) : (
        <>
          <header className="board-col-head">
            <span className="board-col-dot" aria-hidden="true" />
            <h3>{COLUMN_LABEL[col]}</h3>
            <span className="count-badge" data-testid="board-col-count">
              {count}
            </span>
            <button
              type="button"
              className="icon-btn board-col-collapse"
              data-testid="board-col-collapse"
              aria-expanded={true}
              aria-label={`Collapse ${COLUMN_LABEL[col]}`}
              data-tip={`Collapse ${COLUMN_LABEL[col]}`}
              onClick={() => onToggle(col)}
            >
              <CollapseIcon open />
            </button>
          </header>
          <div className="board-col-cards" ref={cardsRef} onScroll={onScroll}>
            {loaded.length > 0 && (
              <div className="board-col-list" style={{ paddingTop: slice.topPad, paddingBottom: slice.bottomPad }}>
                {visible.map((item) => (
                  <BoardCard
                    key={item.id}
                    item={item}
                    family={families.get(item.id) ?? null}
                    progress={counts.get(item.id) ?? null}
                    col={col}
                    agents={agents}
                    assignedAgent={item.assignee && item.assignee !== 'user' ? agentByName.get(item.assignee) : undefined}
                    state={cardStateFromMap(item, chatById, approvals)}
                    now={now}
                    dragging={draggingId === item.id}
                    open={openId === item.id}
                    onOpen={onOpen}
                    onRemove={onRemove}
                    onAssign={onAssign}
                    onPriority={onPriority}
                    onDragStart={onDragStart}
                    onDragEnd={onDragEnd}
                    onMeasure={onMeasure}
                  />
                ))}
              </div>
            )}
            {pinnedDragItem && (
              <div className="board-card-drag-pin" aria-hidden="true">
                <BoardCard
                  item={pinnedDragItem}
                  family={families.get(pinnedDragItem.id) ?? null}
                  progress={counts.get(pinnedDragItem.id) ?? null}
                  col={col}
                  agents={agents}
                  assignedAgent={
                    pinnedDragItem.assignee && pinnedDragItem.assignee !== 'user' ? agentByName.get(pinnedDragItem.assignee) : undefined
                  }
                  state={cardStateFromMap(pinnedDragItem, chatById, approvals)}
                  now={now}
                  dragging
                  open={openId === pinnedDragItem.id}
                  onOpen={onOpen}
                  onRemove={onRemove}
                  onAssign={onAssign}
                  onPriority={onPriority}
                  onDragStart={onDragStart}
                  onDragEnd={onDragEnd}
                  onMeasure={onMeasure}
                />
              </div>
            )}
            {items.length === 0 && <p className="board-col-empty">{filtering ? 'No matches.' : EMPTY[col]}</p>}
            {loaded.length < items.length && (
              <p className="board-col-more" data-testid="board-col-more">
                Showing {loaded.length} of {items.length}
              </p>
            )}
            {loaded.length >= items.length && olderDone > 0 && (
              <p className="board-col-more" data-testid="board-done-more">
                {olderDone} older done
              </p>
            )}
          </div>
        </>
      )}
    </section>
  )
})

const BoardCard = memo(function BoardCard({
  item,
  family,
  progress,
  col,
  agents,
  assignedAgent,
  state,
  now,
  dragging,
  open,
  onOpen,
  onRemove,
  onAssign,
  onPriority,
  onDragStart,
  onDragEnd,
  onMeasure
}: {
  item: TodoItem
  family: string | null // Subtask of X, or n/m subtasks done
  progress: { done: number; total: number } | null // a main task's subtasks, drawn as a bar
  col: TodoStatus
  agents: AgentSummary[]
  assignedAgent: AgentSummary | undefined
  state: TaskState | null
  now: number
  dragging: boolean
  open: boolean
  onOpen: (id: string) => void
  onRemove: (item: TodoItem) => void
  onAssign: (item: TodoItem, who: string | null) => void
  onPriority: (item: TodoItem, p: TodoPriority | null) => void
  onDragStart: (e: DragEvent, item: TodoItem, from: TodoStatus) => void
  onDragEnd: () => void
  onMeasure: (id: string, el: HTMLElement | null) => void
}) {
  const [menu, setMenu] = useState(false)
  // Priority › opens its choices inside the menu, under their row.
  const [prioSub, setPrioSub] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLElement>(null)
  useEffect(() => {
    onMeasure(item.id, cardRef.current)
    return () => onMeasure(item.id, null)
  }, [item.id, onMeasure])
  // The menu closes on a click anywhere else, as a menu does.
  useEffect(() => {
    if (!menu) return
    const close = (e: MouseEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menu])
  const questions = unanswered(item).length
  const avatarTint =
    item.assignee === 'user' ? 'var(--accent)' : assignedAgent && assignedAgent.error === null ? agentInk(assignedAgent.color) : null
  const avatar = item.assignee ? (
    <span
      className="board-avatar"
      style={avatarTint ? { background: avatarTint } : undefined}
      data-tip={`Assignee: ${assigneeLabel(item.assignee)}`}
    >
      {avatarInitials(item.assignee)}
    </span>
  ) : (
    <span className="board-avatar nobody" data-tip="Unassigned" />
  )
  return (
    <article
      ref={cardRef}
      className={['board-card', dragging ? 'dragging' : '', open ? 'open' : ''].filter(Boolean).join(' ')}
      data-testid="board-card"
      data-todo-id={item.id}
      data-col={col}
      draggable
      onDragStart={(e) => onDragStart(e, item, col)}
      onDragEnd={onDragEnd}
    >
      <div className="board-card-top">
        {/* Not a <button>: a title's links must be clickable, and a link cannot sit inside a button. */}
        <div
          role="button"
          tabIndex={0}
          className="board-card-open"
          data-testid="board-card-open"
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest('a')) onOpen(item.id)
          }}
          onKeyDown={(e) => {
            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault()
              onOpen(item.id)
            }
          }}
        >
          <Markdown text={item.text} inline />
          <TodoHints item={item} />
          {item.parentId !== undefined && family !== null && (
            <div className="board-card-family" data-testid="board-card-family">
              {family}
            </div>
          )}
          {progress !== null && (
            <div className="board-card-progress" data-testid="board-card-progress">
              <span className="board-card-progress-label">
                {progress.done}/{progress.total}
              </span>
              <span
                className="board-card-progress-bar"
                role="progressbar"
                aria-label="Subtasks done"
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.done}
              >
                <span style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} />
              </span>
            </div>
          )}
        </div>
        <div className="board-card-menu" ref={menuRef}>
          <button
            type="button"
            className="icon-btn"
            data-testid="board-card-menu"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-label="Card actions"
            data-tip="Card actions"
            onClick={() => {
              setPrioSub(false)
              setMenu((m) => !m)
            }}
          >
            ⋯
          </button>
          {menu && (
            <div className="board-menu" role="menu" data-testid="board-menu">
              <button
                type="button"
                role="menuitem"
                data-testid="board-menu-open"
                onClick={() => {
                  setMenu(false)
                  onOpen(item.id)
                }}
              >
                Open
              </button>
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={prioSub}
                data-testid="board-menu-priority"
                onClick={() => setPrioSub((v) => !v)}
              >
                Priority ›
              </button>
              {prioSub &&
                PRIORITY_OPTIONS.map((p) => (
                  <button
                    key={p ?? 'none'}
                    type="button"
                    role="menuitemradio"
                    aria-checked={p === (item.priority ?? null)}
                    className="board-menu-sub"
                    data-testid="board-menu-priority-item"
                    data-priority={p ?? 'none'}
                    onClick={() => {
                      setMenu(false)
                      if (p !== (item.priority ?? null)) onPriority(item, p)
                    }}
                  >
                    <span className="priority-menu-icon" data-priority={p ?? 'none'}>
                      <PriorityIcon priority={p} />
                    </span>
                    {priorityName(p)}
                    {p === (item.priority ?? null) && <span aria-hidden="true">{' ✓'}</span>}
                  </button>
                ))}
              <button
                type="button"
                role="menuitem"
                data-testid="board-menu-copy-link"
                onClick={() => {
                  setMenu(false)
                  void navigator.clipboard.writeText(new URL(todosPath(item.id), window.location.origin).href).catch(() => undefined)
                }}
              >
                Copy link
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                data-testid="board-menu-remove"
                onClick={() => {
                  setMenu(false)
                  onRemove(item)
                }}
              >
                Remove
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="board-card-fields">
        <Field icon="status" label="Status">
          <span className="board-tag status" data-col={col}>
            {COLUMN_LABEL[col]}
          </span>
        </Field>
        <Field icon="creator" label="Created by">
          <span className="board-card-by" data-testid="board-card-creator">
            {creatorLabel(item.addedBy)}
          </span>
        </Field>
        {item.priority && (
          <Field icon="priority" label="Priority">
            <PriorityTag priority={item.priority} testId="board-card-priority" />
          </Field>
        )}
        {state && (
          <Field icon="agent" label="Agent">
            <span className={`todo-status ${statusTone(state)}`} data-testid="board-card-state">
              {STATE_LABEL[state]}
            </span>
          </Field>
        )}
        {questions > 0 && item.done === null && (
          <Field icon="questions" label="Questions">
            <span className="todo-status you" data-testid="board-card-questions">
              {questions === 1 ? '1 question' : `${questions} questions`}
            </span>
          </Field>
        )}
      </div>
      <div className="board-card-foot">
        {item.done === null ? (
          <AssigneeMenu item={item} agents={agents} buttonTestId="board-card-assignee" bare onPick={(who) => onAssign(item, who)}>
            {avatar}
          </AssigneeMenu>
        ) : (
          avatar
        )}
        <span className="board-card-sep" aria-hidden="true" />
        <span className={isOld(item.from.at, now) && item.done === null ? 'board-card-date old' : 'board-card-date'} data-tip="Created">
          <CalendarIcon />
          {ageLabel(item.from.at, now)}
        </span>
      </div>
    </article>
  )
})

function CardDrawer({
  item,
  loaded,
  assignThen,
  colOverride,
  neighbors,
  onMove,
  onStep,
  onClose,
  onRemove
}: {
  item: TodoItem | null
  loaded: boolean
  assignThen: TodoStatus | null
  colOverride: TodoStatus | null
  neighbors: CardNeighbors
  onMove: (item: TodoItem, from: TodoStatus, to: TodoStatus) => void
  onStep: (id: string) => void
  onClose: () => void
  onRemove: (item: TodoItem) => void
}) {
  const ref = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(loadExpanded)
  const toggleExpanded = (): void => {
    setExpanded((on) => {
      saveExpanded(!on)
      return !on
    })
  }
  // Esc closes it, from anywhere in it.
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented) onClose()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [onClose])
  // K and J step to the card before and after in the view's order, unless the user is typing.
  const { prev, next } = neighbors
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.defaultPrevented) return
      const dir = cardStepKey({
        key: e.key,
        altKey: e.altKey,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        target: e.target instanceof HTMLElement ? e.target : null
      })
      const to = dir === 'prev' ? prev : dir === 'next' ? next : null
      if (to === null) return
      e.preventDefault()
      onStep(to)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [prev, next, onStep])
  useEffect(() => {
    ref.current?.focus()
  }, [item?.id])
  const env = useContext(TodoCardEnvContext)
  const col = colOverride ?? (item && env ? columnOf(item, env.chats, env.approvals) : null)
  // Two columns only where the CSS lays them out: expanded, on a window wide enough.
  const wideWindow = useWideWindow()
  const wide = expanded && wideWindow
  return (
    <aside
      className={expanded ? 'board-drawer expanded' : 'board-drawer'}
      data-testid="board-drawer"
      data-expanded={expanded}
      aria-label="To-do card"
      tabIndex={-1}
      ref={ref}
    >
      <header className="board-drawer-head">
        {neighbors.index >= 0 && neighbors.total > 1 && (
          <div className="board-drawer-nav" role="group" aria-label="Step through cards">
            <button
              type="button"
              className="board-drawer-step"
              data-testid="board-drawer-prev"
              aria-label="Previous card"
              data-tip="Previous card (← or K)"
              disabled={prev === null}
              onClick={() => {
                if (prev !== null) onStep(prev)
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M10 4l-4 4 4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <span className="board-drawer-pos" data-testid="board-drawer-pos">
              {neighbors.index + 1} of {neighbors.total}
            </span>
            <button
              type="button"
              className="board-drawer-step"
              data-testid="board-drawer-next"
              aria-label="Next card"
              data-tip="Next card (→ or J)"
              disabled={next === null}
              onClick={() => {
                if (next !== null) onStep(next)
              }}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )}
        {col && (
          <span className="board-drawer-col" data-testid="board-drawer-col">
            in <strong>{COLUMN_LABEL[col]}</strong>
          </span>
        )}
        {!item && <h3 className="board-drawer-missing">{loaded ? 'Not on the board' : 'Loading…'}</h3>}
        <span className="grow" />
        <button
          type="button"
          className="icon-btn board-drawer-close board-drawer-expand"
          data-testid="board-drawer-expand"
          aria-pressed={expanded}
          aria-label={expanded ? 'Shrink' : 'Expand'}
          data-tip={expanded ? 'Shrink' : 'Expand'}
          onClick={toggleExpanded}
        >
          {expanded ? (
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M9.5 2.5v4h4M6.5 13.5v-4h-4M9.5 6.5l4-4M6.5 9.5l-4 4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M10 2.5h3.5V6M6 13.5H2.5V10M13.5 2.5L9 7M2.5 13.5L7 9"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </button>
        <button
          type="button"
          className="icon-btn board-drawer-close"
          data-testid="board-drawer-close"
          aria-label="Close"
          data-tip="Close (Esc)"
          onClick={onClose}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      {item ? (
        // Keyed by card and the drop that asks who, so a new drop opens the picker again.
        <TodoCard
          key={`${item.id}:${assignThen ?? ''}`}
          item={item}
          assignThen={assignThen}
          drawer={{ wide }}
          colOverride={colOverride}
          onMove={onMove}
        />
      ) : (
        loaded && <p className="file-note">This card was removed, or is an older done one the board does not load.</p>
      )}
      {item && (
        <footer className="board-drawer-foot">
          <button type="button" className="board-drawer-remove" data-testid="board-drawer-remove" onClick={() => onRemove(item)}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.2c.05.7.6 1.3 1.3 1.3h3.2c.7 0 1.25-.6 1.3-1.3l.6-8.2"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Remove card
          </button>
          <span className="grow" />
          <span className="board-drawer-keys" aria-hidden="true">
            {neighbors.total > 1 && (
              <>
                <kbd>←</kbd> <kbd>→</kbd> to move ·{' '}
              </>
            )}
            <kbd>Esc</kbd> to close
          </span>
        </footer>
      )}
    </aside>
  )
}

const WIDE_QUERY = '(min-width: 900px)' // the width styles/board.css gives the expanded drawer its two columns at
const onWideChange = (changed: () => void): (() => void) => {
  const q = window.matchMedia(WIDE_QUERY)
  q.addEventListener('change', changed)
  return () => q.removeEventListener('change', changed)
}
const useWideWindow = (): boolean => useSyncExternalStore(onWideChange, () => window.matchMedia(WIDE_QUERY).matches)
