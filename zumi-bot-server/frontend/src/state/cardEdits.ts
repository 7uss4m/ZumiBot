import {
  inFolder,
  normalizeTodoComment,
  normalizeTodoDescription,
  normalizeTodoText,
  withAssignee,
  type TodoBoard,
  type TodoItem,
  type TodoPriority,
  type TodoStatus
} from '@zumibot/shared/todos'
import { errorMessage } from '../errors'

/** What a change made here sets on a card; a key left out stays as it is. `assignee` null is nobody. */
export interface CardChange {
  status?: TodoStatus
  assignee?: string | null
  /** The assigned agent's folder, when it is known already. */
  folder?: string | null
  /** null is none. */
  priority?: TodoPriority | null
  /** The card (and its subtasks) leave the lists; false is Undo. */
  removed?: boolean
  /** Any other field, as the server will write it. */
  patch?: (item: TodoItem, at: number) => TodoItem
}

/** Text the user typed in an edit: a refused edit keeps it under `key` (a card's or a comment's id), so none is lost. */
export interface CardDraft {
  key: string
  text: string
  description?: string
}

/** The lists the server last answered with, before any edit is laid over them. */
export interface CardSources {
  board: TodoBoard | null
  /** The shown chat's To-dos panel; null while there is none. */
  items: TodoItem[] | null
}

/** A change shown before the server confirms it. `settled` holds the lists it was stored after: it goes once newer ones land. */
export interface CardEdit {
  key: number
  ids: readonly string[]
  change: CardChange
  at: number
  settled: CardSources | null
}

/** A change the server refused, already taken back on the card: the toast that says so opens the card. */
export interface CardFailure {
  key: number
  id: string
  title: string
  reason: string
}

export interface CardEditState {
  edits: readonly CardEdit[]
  failures: readonly CardFailure[]
  drafts: Readonly<Record<string, CardDraft>>
}

function applyEdit(item: TodoItem, { change, at }: CardEdit): TodoItem {
  let next = change.assignee === undefined ? item : withAssignee(item, change.assignee, change.folder ?? null)
  if (change.priority !== undefined) {
    const { priority: _old, ...rest } = next
    next = change.priority === null ? rest : { ...rest, priority: change.priority }
  }
  if (change.patch) next = change.patch(next, at)
  if (change.status === undefined) return next
  if (change.status !== 'done') return { ...next, status: change.status, done: null }
  return next.done !== null ? next : { ...next, status: 'done', done: { at, by: 'user' } }
}

/** The items with the edits laid over them, in the order they were made; the same list when none applies. */
export function editedItems(items: TodoItem[] | null, edits: readonly CardEdit[]): TodoItem[] | null {
  if (items === null || edits.length === 0) return items
  const gone = new Set<string>()
  const touched = new Set<string>()
  for (const { ids, change } of edits) {
    for (const id of ids) {
      touched.add(id)
      if (change.removed === true) gone.add(id)
      else if (change.removed === false) gone.delete(id)
    }
  }
  // A main task takes its subtasks with it, as on the server.
  const isGone = (i: TodoItem): boolean => gone.has(i.id) || (i.parentId !== undefined && gone.has(i.parentId))
  if (!items.some((i) => touched.has(i.id) || isGone(i))) return items
  return items.filter((i) => !isGone(i)).map((i) => edits.reduce((cur, e) => (e.ids.includes(i.id) ? applyEdit(cur, e) : cur), i))
}

/** The board with the edits laid over it: a card changes column at once, also into and out of Done. */
export function editedBoard(board: TodoBoard | null, edits: readonly CardEdit[]): TodoBoard | null {
  if (board === null) return null
  const open = editedItems(board.open, edits)!
  const done = editedItems(board.done, edits)!
  if (open === board.open && done === board.done) return board
  const ticked = open.filter((i) => i.done !== null)
  const reopened = done.filter((i) => i.done === null)
  return {
    ...board,
    open: [...open.filter((i) => i.done === null), ...reopened],
    done: [...ticked, ...done.filter((i) => i.done !== null)],
    doneTotal: Math.max(0, board.doneTotal + ticked.length - reopened.length - (board.done.length - done.length))
  }
}

/** The column each edited card must show in, whatever its task chat's state would say; null when none is being moved. */
export function statusOverrides(edits: readonly CardEdit[]): Record<string, TodoStatus> | null {
  const moved = edits.flatMap((e) => (e.change.status === undefined ? [] : e.ids.map((id) => [id, e.change.status!] as const)))
  return moved.length === 0 ? null : Object.fromEntries(moved)
}

const landedSince = (settled: CardSources, now: CardSources): boolean =>
  now.board !== settled.board && (settled.items === null || now.items !== settled.items)

export type CardRef = Pick<TodoItem, 'id' | 'text'>

export interface CardEditStore {
  get(): CardEditState
  subscribe(cb: () => void): () => void
  /** The lists the server last answered with: stored edits they already hold are dropped. */
  landed(sources: CardSources): void
  /** Shows the change now and sends it; a failure takes it back and leaves a `CardFailure`. */
  submit(card: CardRef | readonly CardRef[], change: CardChange, send: () => Promise<unknown>, draft?: CardDraft): void
  /** The user took the draft up, or let it go. */
  dropDraft(key: string): void
  dismiss(id: string): void
}

export function createCardEditStore(deps: { refresh: () => void; now: () => number }): CardEditStore {
  let state: CardEditState = { edits: [], failures: [], drafts: {} }
  let sources: CardSources = { board: null, items: null }
  let key = 0
  const listeners = new Set<() => void>()
  // One card's changes go one after the other: a move must not reach the server before the assignee it needs.
  const queues = new Map<string, Promise<void>>()
  const set = (next: Partial<CardEditState>): void => {
    state = { ...state, ...next }
    for (const cb of listeners) cb()
  }
  const without = (ids: readonly string[]): readonly CardFailure[] => state.failures.filter((f) => !ids.includes(f.id))
  const withoutDraft = (key: string): CardEditState['drafts'] => {
    const { [key]: _gone, ...rest } = state.drafts
    return rest
  }
  return {
    get: () => state,
    subscribe: (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    landed: (next) => {
      sources = next
      const edits = state.edits.filter((e) => e.settled === null || !landedSince(e.settled, next))
      if (edits.length !== state.edits.length) set({ edits })
    },
    submit: (card, change, send, draft) => {
      const cards = 'id' in card ? [card] : card
      if (cards.length === 0) return
      const ids = cards.map((c) => c.id)
      const mine = ++key
      set({
        edits: [...state.edits, { key: mine, ids, change, at: deps.now(), settled: null }],
        failures: without(ids),
        ...(draft ? { drafts: withoutDraft(draft.key) } : {})
      })
      const before = Promise.all(ids.map((id) => queues.get(id) ?? Promise.resolve()))
      const sent = before.then(send).then(
        () => set({ edits: state.edits.map((e) => (e.key === mine ? { ...e, settled: sources } : e)) }),
        (e: unknown) => {
          const title = cards.length === 1 ? cards[0].text : `${cards[0].text} and ${cards.length - 1} more`
          set({
            edits: state.edits.filter((x) => x.key !== mine),
            // A change queued behind a failed one often fails because of it: the first reason is the real one.
            failures: state.failures.some((f) => f.id === ids[0])
              ? state.failures
              : [...state.failures, { key: mine, id: ids[0], title, reason: errorMessage(e) }],
            ...(draft ? { drafts: { ...state.drafts, [draft.key]: draft } } : {})
          })
        }
      )
      const queued: Promise<void> = sent.then(() => {
        for (const id of ids) if (queues.get(id) === queued) queues.delete(id)
        deps.refresh() // also after a failure: the card may have moved under us
      })
      for (const id of ids) queues.set(id, queued)
    },
    dropDraft: (key) => {
      if (state.drafts[key]) set({ drafts: withoutDraft(key) })
    },
    dismiss: (id) => set({ failures: without([id]) })
  }
}

// ---------- What each other edit changes, as `shared/todos.ts` will on the server ----------

type Patch = NonNullable<CardChange['patch']>

export const folderPatch =
  (folder: string | null): Patch =>
  (item) =>
    inFolder(item, folder ?? undefined)

// Dependencies are between siblings, so a card that moves waits on none.
export const parentPatch =
  (parentId: string | null): Patch =>
  (item) => {
    const { parentId: _old, dependsOn: _deps, ...rest } = item
    return parentId === null ? rest : { ...rest, parentId }
  }

export const detailsPatch =
  (text: string, description: string): Patch =>
  (item) => {
    const { description: _old, ...rest } = item
    const notes = normalizeTodoDescription(description)
    return { ...rest, text: normalizeTodoText(text), ...(notes === '' ? {} : { description: notes }) }
  }

export const removeFilePatch =
  (fileId: string): Patch =>
  (item) => ({ ...item, files: (item.files ?? []).filter((f) => f.id !== fileId) })

export const recordProofPatch =
  (on: boolean): Patch =>
  (item) => {
    const { recordProof: _old, ...rest } = item
    return on ? { ...rest, recordProof: true } : rest
  }

export const clearNightAttemptsPatch: Patch = (item) => {
  const { nightAttempts: _old, ...rest } = item
  return rest
}

export const editCommentPatch =
  (commentId: string, text: string): Patch =>
  (item, at) => ({
    ...item,
    comments: (item.comments ?? []).map((c) => (c.id === commentId ? { ...c, text: normalizeTodoComment(text), editedAt: at } : c))
  })

export const deleteCommentPatch =
  (commentId: string): Patch =>
  (item, at) => ({
    ...item,
    comments: (item.comments ?? []).map((c) =>
      c.id === commentId ? { id: c.id, text: '', by: c.by, at: c.at, deletedAt: at, ...(c.replyTo ? { replyTo: c.replyTo } : {}) } : c
    )
  })
