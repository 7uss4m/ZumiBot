import { describe, expect, it } from 'vitest'
import type { TodoBoard, TodoItem } from '@zumibot/shared/todos'
import {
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
  statusOverrides
} from '../src/state/cardEdits'

const card = (id: string, extra: Partial<TodoItem> = {}): TodoItem => ({
  id,
  text: `Card ${id}`,
  addedBy: 'user',
  from: { chatId: null, turn: null, itemId: null, label: null, at: 1 } as unknown as TodoItem['from'],
  done: null,
  removed: null,
  last: { at: 1, by: 'user', action: 'added' } as TodoItem['last'],
  rev: 1,
  ...extra
})
const boardOf = (open: TodoItem[], done: TodoItem[] = []): TodoBoard => ({ open, done, doneTotal: done.length }) as unknown as TodoBoard

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: Error) => void } {
  let resolve!: () => void
  let reject!: (e: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const never = (): Promise<void> => new Promise<void>(() => {})
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function setup(board = boardOf([card('a', { assignee: 'user' }), card('b')])) {
  let refreshes = 0
  const store = createCardEditStore({ refresh: () => void refreshes++, now: () => 500 })
  store.landed({ board, items: null })
  const shown = (): TodoBoard => editedBoard(board, store.get().edits)!
  const find = (id: string): TodoItem => [...shown().open, ...shown().done].find((i) => i.id === id)!
  return { store, board, shown, find, refreshes: () => refreshes }
}

describe('card edits', () => {
  it('leaves the lists alone (same reference) with no edits', () => {
    const { store, board } = setup()
    expect(editedBoard(board, store.get().edits)).toBe(board)
    expect(editedItems(board.open, store.get().edits)).toBe(board.open)
    expect(editedBoard(null, [])).toBeNull()
    expect(statusOverrides([])).toBeNull()
  })

  it('shows a status and an assignee before the server answers', () => {
    const { store, find } = setup()
    store.submit(card('a'), { status: 'review' }, never)
    store.submit(card('b'), { assignee: 'coder', folder: '/x' }, never)
    expect(find('a').status).toBe('review')
    expect(find('b')).toMatchObject({ assignee: 'coder', folder: '/x' })
    expect(statusOverrides(store.get().edits)).toEqual({ a: 'review' })
  })

  it('shows a priority at once, sets it back when refused, and clears it with null', async () => {
    const { store, find } = setup(boardOf([card('a', { priority: 'low' })]))
    store.submit(card('a'), { priority: null }, never)
    expect('priority' in find('a')).toBe(false)
    const { store: other, find: findOther } = setup(boardOf([card('a', { priority: 'low' })]))
    other.submit(card('a'), { priority: 'urgent' }, () => Promise.reject(new Error('no')))
    expect(findOther('a').priority).toBe('urgent')
    expect(statusOverrides(other.get().edits)).toBeNull()
    await flush()
    expect(findOther('a').priority).toBe('low')
  })

  it('moves cards into and out of Done, with the total', () => {
    const { store, shown } = setup(boardOf([card('a')], [card('z', { done: { at: 2, by: 'user' } })]))
    store.submit(card('a'), { status: 'done' }, never)
    expect(shown().done.map((i) => i.id)).toEqual(['a', 'z'])
    expect(shown().done[0].done).toEqual({ at: 500, by: 'user' })
    expect(shown().doneTotal).toBe(2)
    store.submit(card('z'), { status: 'new' }, never)
    expect(shown().open.map((i) => i.id)).toEqual(['z'])
    expect(shown().doneTotal).toBe(1)
  })

  it('drops the old agent’s work when the assignee changes, as the server does', () => {
    const task = { chatId: 'c', agent: 'coder', at: 1, review: null } as TodoItem['task']
    const { store, find } = setup(boardOf([card('a', { assignee: 'coder', folder: '/x', task, status: 'blocked' })]))
    store.submit(card('a'), { assignee: null }, never)
    expect(find('a').assignee).toBeUndefined()
    expect(find('a').task).toBeUndefined()
    expect(find('a').folder).toBe('/x') // the card's own, whoever does it
    expect(find('a').status).toBe('new')
  })

  it('keeps a stored edit until a fresh board lands, so the card never flashes back', async () => {
    const { store, board, find, refreshes } = setup()
    store.submit(card('a'), { status: 'review' }, () => Promise.resolve())
    await flush()
    expect(refreshes()).toBe(1)
    store.landed({ board, items: null }) // the same board again is not news
    expect(find('a').status).toBe('review')
    store.landed({ board: boardOf([card('a', { status: 'review' })]), items: null })
    expect(store.get().edits).toEqual([])
  })

  it('waits for the chat panel’s own list too', async () => {
    const { store, board } = setup()
    const items = [card('a')]
    store.landed({ board, items })
    store.submit(card('a'), { status: 'review' }, () => Promise.resolve())
    await flush()
    const fresh = boardOf([card('a', { status: 'review' })])
    store.landed({ board: fresh, items })
    expect(editedItems(items, store.get().edits)![0].status).toBe('review')
    store.landed({ board: fresh, items: [card('a', { status: 'review' })] })
    expect(store.get().edits).toEqual([])
  })

  it('puts the old values back on a failure and says which card it was', async () => {
    const { store, find, refreshes } = setup()
    store.submit(card('a'), { status: 'review', assignee: null }, () => Promise.reject(new Error('Folder not found')))
    expect(find('a').status).toBe('review')
    await flush()
    expect(find('a')).toMatchObject({ assignee: 'user' })
    expect(find('a').status).toBeUndefined()
    expect(store.get().failures).toMatchObject([{ id: 'a', title: 'Card a', reason: 'Folder not found' }])
    expect(refreshes()).toBe(1)
    store.dismiss('a')
    expect(store.get().failures).toEqual([])
  })

  it('rolls back only the edit that failed', async () => {
    const { store, find } = setup()
    const d = deferred()
    store.submit(card('a'), { status: 'review' }, () => d.promise)
    store.submit(card('a'), { assignee: null }, never)
    d.reject(new Error('no'))
    await flush()
    expect(find('a').status).toBeUndefined()
    expect(find('a').assignee).toBeUndefined()
  })

  it('sends one card’s edits in order, and different cards’ at once', async () => {
    const { store } = setup()
    const sent: string[] = []
    const first = deferred()
    const send =
      (name: string, p: Promise<void> = Promise.resolve()) =>
      () => {
        sent.push(name)
        return p
      }
    store.submit(card('a'), { assignee: 'coder' }, send('assign a', first.promise))
    store.submit(card('a'), { status: 'todo' }, send('move a'))
    store.submit(card('b'), { status: 'review' }, send('move b'))
    await flush()
    expect(sent).toEqual(['assign a', 'move b'])
    first.resolve()
    await flush()
    expect(sent).toEqual(['assign a', 'move b', 'move a'])
  })

  it('removes a card with its subtasks at once, and Undo or a refusal brings them back', async () => {
    const lists = boardOf([card('a'), card('s', { parentId: 'a' })], [card('z', { done: { at: 2, by: 'user' } })])
    const { store, shown } = setup(lists)
    store.submit([card('a'), card('z')], { removed: true }, () => Promise.reject(new Error('offline')))
    expect(shown()).toMatchObject({ open: [], done: [], doneTotal: 0 })
    await flush()
    expect(shown()).toBe(lists)
    expect(store.get().failures).toMatchObject([{ id: 'a', title: 'Card a and 1 more', reason: 'offline' }])
    store.submit(card('a'), { removed: true }, never)
    store.submit(card('a'), { removed: false }, never)
    expect(shown().open.map((i) => i.id)).toEqual(['a', 's'])
  })

  it('shows title, notes, files, proof and comment edits at once', () => {
    const { store, find } = setup(
      boardOf([
        card('a', {
          description: 'old',
          files: [{ id: 'f1' }, { id: 'f2' }] as TodoItem['files'],
          comments: [
            { id: 'c1', text: 'one', by: 'user', at: 1 },
            { id: 'c2', text: 'two', by: 'user', at: 2, replyTo: 'c1' }
          ]
        })
      ])
    )
    for (const patch of [
      detailsPatch('  New title ', ''),
      removeFilePatch('f1'),
      recordProofPatch(true),
      editCommentPatch('c1', 'uno'),
      deleteCommentPatch('c2')
    ])
      store.submit(card('a'), { patch }, never)
    const a = find('a')
    expect(a.text).toBe('New title')
    expect('description' in a).toBe(false)
    expect(a.files?.map((f) => f.id)).toEqual(['f2'])
    expect(a.recordProof).toBe(true)
    expect(a.comments).toEqual([
      { id: 'c1', text: 'uno', by: 'user', at: 1, editedAt: 500 },
      { id: 'c2', text: '', by: 'user', at: 2, deletedAt: 500, replyTo: 'c1' }
    ])
  })

  it('shows a folder at once, and an unassign keeps it', () => {
    const { store, find } = setup()
    store.submit(card('a'), { patch: folderPatch('/work') }, never)
    store.submit(card('a'), { assignee: null }, never)
    expect(find('a').folder).toBe('/work')
    store.submit(card('a'), { patch: folderPatch(null) }, never)
    expect('folder' in find('a')).toBe(false)
  })

  it('moves a card under a main task and out again at once, and a refusal puts it back', async () => {
    const { store, find } = setup(boardOf([card('a'), card('b'), card('s', { parentId: 'a', dependsOn: ['x'] })]))
    store.submit(card('b'), { patch: parentPatch('a') }, () => Promise.reject(new Error('gone')))
    expect(find('b').parentId).toBe('a')
    store.submit(card('s'), { patch: parentPatch(null) }, never)
    expect('parentId' in find('s') || 'dependsOn' in find('s')).toBe(false)
    await flush()
    expect('parentId' in find('b')).toBe(false)
    expect(store.get().failures).toMatchObject([{ id: 'b', reason: 'gone' }])
  })

  it('keeps the typed text of a refused edit until it is sent again or let go', async () => {
    const { store } = setup()
    const draft = { key: 'a', text: 'T', description: 'long notes' }
    const fail = () => Promise.reject(new Error('no'))
    store.submit(card('a'), { patch: detailsPatch('T', 'long notes') }, fail, draft)
    expect(store.get().drafts).toEqual({})
    await flush()
    expect(store.get().drafts).toEqual({ a: draft })
    store.submit(card('a'), { patch: detailsPatch('T', 'long notes') }, never, draft)
    expect(store.get().drafts).toEqual({})
    store.submit(card('b'), { patch: detailsPatch('T', '') }, fail, { ...draft, key: 'b' })
    await flush()
    store.dropDraft('b')
    expect(store.get().drafts).toEqual({})
  })

  it('keeps the first reason when a queued edit fails after it, and a new edit clears it', async () => {
    const { store } = setup()
    store.submit(card('b'), { assignee: 'coder' }, () => Promise.reject(new Error('Unknown agent')))
    store.submit(card('b'), { status: 'todo' }, () => Promise.reject(new Error('Assign it first.')))
    await flush()
    expect(store.get().failures.map((f) => f.reason)).toEqual(['Unknown agent'])
    store.submit(card('b'), { status: 'review' }, () => Promise.resolve())
    expect(store.get().failures).toEqual([])
  })
})
