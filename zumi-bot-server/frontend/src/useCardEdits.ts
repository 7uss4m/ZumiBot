import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { TodoBoard, TodoItem, TodoPriority, TodoStatus } from '@zumibot/shared/todos'
import { api } from './api'
import {
  clearNightAttemptsPatch,
  createCardEditStore,
  deleteCommentPatch,
  detailsPatch,
  editCommentPatch,
  editedBoard,
  editedItems,
  folderPatch,
  parentPatch,
  recordProofPatch,
  removeFilePatch,
  statusOverrides,
  type CardDraft,
  type CardFailure,
  type CardRef
} from './state/cardEdits'
import { batches } from './state/todoGrid'

/** Changes a card that exists: it shows at once everywhere, and goes back with a toast if the server refuses. */
export interface CardEdits {
  /** The column each card being moved shows in; null when none is. */
  overrides: Readonly<Record<string, TodoStatus>> | null
  move(card: CardRef, to: TodoStatus): void
  /** `folder` null for an agent asks the server for its new-chat folder; `then` moves the card after the assign. */
  assign(card: CardRef, who: string | null, folder: string | null, then?: TodoStatus | null): void
  setPriority(card: CardRef, priority: TodoPriority | null): void
  setFolder(card: CardRef, folder: string | null): void
  /** Under a main task, or a card of its own (null). */
  setParent(card: CardRef, parentId: string | null): void
  /** A subtask's tick; an untick goes back to New. */
  tick(card: CardRef, done: boolean): void
  setDetails(card: CardRef, text: string, description: string): void
  removeFile(card: CardRef, fileId: string): void
  setRecordProof(card: CardRef, on: boolean): void
  clearNightAttempts(card: CardRef): void
  editComment(card: CardRef, commentId: string, text: string): void
  deleteComment(card: CardRef, commentId: string): void
  remove(ids: readonly string[]): void
  restore(ids: readonly string[]): void
  /** Text of refused edits, by card or comment id: its editor opens with it again. */
  drafts: Readonly<Record<string, CardDraft>>
  dropDraft(key: string): void
}

/** The one place card edits live, above every view, so a failed one is still told after its page or drawer closed. */
export function useCardEdits(
  board: TodoBoard | null,
  items: TodoItem[] | null,
  refresh: () => void
): {
  board: TodoBoard | null
  items: TodoItem[] | null
  edits: CardEdits
  failures: readonly CardFailure[]
  dismiss: (id: string) => void
} {
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const [store] = useState(() => createCardEditStore({ refresh: () => refreshRef.current(), now: Date.now }))
  const state = useSyncExternalStore(store.subscribe, store.get)
  useLayoutEffect(() => store.landed({ board, items }), [store, board, items])
  const listsRef = useRef({ board, items })
  listsRef.current = { board, items }
  const actions = useMemo<Omit<CardEdits, 'overrides' | 'drafts'>>(() => {
    const titles = new Map<string, string>() // of removed cards, which the lists no longer hold at Undo
    const refs = (ids: readonly string[]): CardRef[] => {
      const { board: b, items: list } = listsRef.current
      for (const i of [...(b?.open ?? []), ...(b?.done ?? []), ...(list ?? [])]) if (ids.includes(i.id)) titles.set(i.id, i.text)
      return ids.map((id) => ({ id, text: titles.get(id) ?? 'To-do' }))
    }
    return {
      move: (card, to) => store.submit(card, { status: to }, () => api.todos.move(card.id, to)),
      assign: (card, who, folder, then = null) =>
        store.submit(card, { assignee: who, folder, ...(then ? { status: then } : {}) }, async () => {
          const agent = who !== null && who !== 'user'
          await api.todos.assign(card.id, who, agent ? (folder ?? (await api.app.newChatFolder(who))) : null)
          if (then) await api.todos.move(card.id, then)
        }),
      setPriority: (card, priority) => store.submit(card, { priority }, () => api.todos.setPriority(card.id, priority)),
      setFolder: (card, folder) => store.submit(card, { patch: folderPatch(folder) }, () => api.todos.setFolder(card.id, folder)),
      setParent: (card, parentId) => store.submit(card, { patch: parentPatch(parentId) }, () => api.todos.setParent(card.id, parentId)),
      tick: (card, done) => store.submit(card, { status: done ? 'done' : 'new' }, () => api.todos.check([card.id], done)),
      setDetails: (card, text, description) =>
        store.submit(card, { patch: detailsPatch(text, description) }, () => api.todos.edit(card.id, { text, description }), {
          key: card.id,
          text,
          description
        }),
      removeFile: (card, fileId) =>
        store.submit(card, { patch: removeFilePatch(fileId) }, () => api.todos.edit(card.id, { removeFiles: [fileId] })),
      setRecordProof: (card, on) => store.submit(card, { patch: recordProofPatch(on) }, () => api.proof.setRecord(card.id, on)),
      clearNightAttempts: (card) =>
        store.submit(card, { patch: clearNightAttemptsPatch }, () => api.todos.setNightAttempts(card.id, null, null)),
      editComment: (card, commentId, text) =>
        store.submit(card, { patch: editCommentPatch(commentId, text) }, () => api.todos.editComment(card.id, commentId, text), {
          key: commentId,
          text
        }),
      deleteComment: (card, commentId) =>
        store.submit(card, { patch: deleteCommentPatch(commentId) }, () => api.todos.deleteComment(card.id, commentId)),
      // The server takes a bounded list per call; a batch that fails brings back only its own cards.
      remove: (ids) => {
        for (const batch of batches([...ids])) store.submit(refs(batch), { removed: true }, () => api.todos.remove(batch))
      },
      restore: (ids) => {
        for (const batch of batches([...ids])) store.submit(refs(batch), { removed: false }, () => api.todos.restore(batch))
      },
      dropDraft: store.dropDraft
    }
  }, [store])
  const edits = useMemo<CardEdits>(
    () => ({ ...actions, overrides: statusOverrides(state.edits), drafts: state.drafts }),
    [actions, state.edits, state.drafts]
  )
  return {
    board: useMemo(() => editedBoard(board, state.edits), [board, state.edits]),
    items: useMemo(() => editedItems(items, state.edits), [items, state.edits]),
    edits,
    failures: state.failures,
    dismiss: store.dismiss
  }
}
