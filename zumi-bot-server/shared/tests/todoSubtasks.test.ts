import { describe, expect, it } from 'vitest'
import {
  SUBTASK_ERRORS,
  addTaskWithSubtasks,
  familyLine,
  moveTodo,
  addTodos,
  checkTodos,
  emptyTodos,
  parseTodoFile,
  removeTodos,
  restoreTodos,
  setDependsOn,
  setParent,
  subtaskProgress,
  subtasksOf,
  type TodoFile
} from '../src/todos'

const src = { chatId: null, turn: 'user', itemId: null, label: 'Added by you', at: 0 }

function board(...titles: string[]): { f: TodoFile; ids: string[] } {
  let n = 0
  const { file } = addTodos(
    emptyTodos(),
    titles.map((text) => ({ text })),
    'user',
    src,
    1,
    () => `t${++n}`
  )
  return { f: file, ids: file.items.map((i) => i.id) }
}

describe('main tasks and subtasks', () => {
  it('links subtasks to a main task and lists them in board order', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids
    let f = setParent(f0, two, main, 2).file
    f = setParent(f, one, main, 3).file
    expect(subtasksOf(f.items, main).map((i) => i.text)).toEqual(['One', 'Two'])
    expect(f.items.find((i) => i.id === one)!.parentId).toBe(main)
  })
  it('counts done subtasks, leaving removed ones out', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two', 'Three')
    const [main, one, two, three] = ids
    let f = f0
    for (const id of [one, two, three]) f = setParent(f, id, main, 2).file
    f = checkTodos(f, [one], true, 'user', 3).file
    f = removeTodos(f, [three], 'user', 4).file
    expect(subtaskProgress(f.items, main)).toEqual({ done: 1, total: 2 })
  })
  it('unlinks with null and drops dependencies on siblings with it', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids
    let f = setParent(setParent(f0, one, main, 2).file, two, main, 2).file
    f = setDependsOn(f, two, [one], 3).file
    f = setParent(f, two, null, 4).file
    const t = f.items.find((i) => i.id === two)!
    expect(t.parentId).toBeUndefined()
    expect(t.dependsOn).toBeUndefined()
  })
  it('keeps one level only and refuses itself or an unknown card', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids
    const f = setParent(f0, one, main, 2).file
    expect(() => setParent(f, two, one, 3)).toThrow(SUBTASK_ERRORS.nested)
    expect(() => setParent(f, main, two, 3)).toThrow(SUBTASK_ERRORS.hasSubtasks)
    expect(() => setParent(f, one, one, 3)).toThrow(SUBTASK_ERRORS.self)
    expect(() => setParent(f, one, 'nope', 3)).toThrow(SUBTASK_ERRORS.noParent)
  })
  it('takes dependencies only on siblings, and never a cycle', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two', 'Other')
    const [main, one, two, other] = ids
    let f = setParent(setParent(f0, one, main, 2).file, two, main, 2).file
    f = setDependsOn(f, two, [one, one], 3).file
    expect(f.items.find((i) => i.id === two)!.dependsOn).toEqual([one])
    expect(() => setDependsOn(f, one, [two], 4)).toThrow(SUBTASK_ERRORS.cycle)
    expect(() => setDependsOn(f, two, [other], 4)).toThrow(SUBTASK_ERRORS.notSibling)
    expect(() => setDependsOn(f, two, [two], 4)).toThrow(SUBTASK_ERRORS.cycle)
    f = setDependsOn(f, two, [], 5).file
    expect(f.items.find((i) => i.id === two)!.dependsOn).toBeUndefined()
  })
  it('survives a save and load', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids
    let f = setParent(setParent(f0, one, main, 2).file, two, main, 2).file
    f = setDependsOn(f, two, [one], 3).file
    const back = parseTodoFile(JSON.stringify(f))!
    expect(back.items.find((i) => i.id === two)).toMatchObject({ parentId: main, dependsOn: [one] })
  })
})

describe('addTaskWithSubtasks', () => {
  const from = { chatId: 'c1', turn: 'user', itemId: null, label: 'Autopilot', at: 0 }
  it('adds a main task and its subtasks in one rev, in New, with the folder and dependencies', () => {
    let n = 0
    const { file, mainId, ids } = addTaskWithSubtasks(
      emptyTodos(),
      { text: 'CSV export', description: 'Spec: docs/s.md' },
      [
        { text: 'Backend', after: [] },
        { text: 'UI', description: 'Button', after: [0] }
      ],
      { by: 'user', from, folder: '/repo', group: 'Autopilot', now: 5, newId: () => `t${++n}` }
    )
    expect(file.rev).toBe(1)
    expect(mainId).toBe('t1')
    expect(ids).toEqual(['t2', 't3'])
    expect(file.items.map((i) => [i.text, i.status, i.folder, i.parentId, i.dependsOn, i.assignee])).toEqual([
      ['CSV export', 'new', '/repo', undefined, undefined, undefined],
      ['Backend', 'new', '/repo', 't1', undefined, undefined],
      ['UI', 'new', '/repo', 't1', ['t2'], undefined]
    ])
    expect(subtaskProgress(file.items, 't1')).toEqual({ done: 0, total: 2 })
  })
  it('keeps a title that is already open, and refuses a forward dependency', () => {
    const { f } = board('Backend')
    const r = addTaskWithSubtasks(f, { text: 'Main' }, [{ text: 'Backend', after: [] }], {
      by: 'user',
      from,
      folder: '/r',
      now: 1,
      newId: () => 'x' + Math.random()
    })
    expect(r.file.items.filter((i) => i.text === 'Backend')).toHaveLength(2)
    expect(() =>
      addTaskWithSubtasks(f, { text: 'M' }, [{ text: 'A', after: [0] }], { by: 'user', from, folder: '/r', now: 1, newId: () => 'y' })
    ).toThrow(/before it/)
  })
})

describe('familyLine', () => {
  it('names the main task on a subtask and counts on the main task', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two', 'Alone')
    const [main, one, two, alone] = ids
    let f = setParent(setParent(f0, one, main, 2).file, two, main, 2).file
    f = checkTodos(f, [two], true, 'user', 3).file
    const at = (id: string) => f.items.find((i) => i.id === id)!
    expect(familyLine(at(one), f.items)).toBe('Subtask of Main')
    expect(familyLine(at(main), f.items)).toBe('1/2 subtasks done')
    expect(familyLine(at(alone), f.items)).toBeNull()
  })

  it('takes subtasks along when a main task is removed, and brings back only those on undo', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids
    let f = setParent(setParent(f0, one, main, 2).file, two, main, 2).file
    f = removeTodos(f, [two], 'user', 3).file // removed earlier, on its own
    f = removeTodos(f, [main], 'user', 4).file
    expect(f.items.every((i) => i.removed !== null)).toBe(true)
    f = restoreTodos(f, [main], 'user', 5).file
    const live = (id: string) => f.items.find((i) => i.id === id)!.removed === null
    expect(live(main)).toBe(true)
    expect(live(one)).toBe(true)
    expect(live(two)).toBe(false)
  })
})

describe('addTodos with a main task', () => {
  const add = (f: TodoFile, items: Parameters<typeof addTodos>[1]) => {
    let n = 0
    return addTodos(f, items, 'alpha', src, 5, () => `s${++n}`)
  }
  it('adds subtasks in one change, next to cards of their own', () => {
    const { f, ids } = board('Main')
    const r = add(f, [{ text: 'Step', parentId: ids[0] }, { text: 'Other' }])
    expect(r.file.rev).toBe(f.rev + 1)
    expect(r.added.map((i) => [i.text, i.parentId, i.addedBy])).toEqual([
      ['Step', ids[0], 'alpha'],
      ['Other', undefined, 'alpha']
    ])
    expect('parentId' in r.added[1]!).toBe(false)
  })
  it('skips a repeat only among the open subtasks of the same main task', () => {
    const { f, ids } = board('A', 'B', 'Write tests')
    const one = add(f, [
      { text: 'Write tests', parentId: ids[0] },
      { text: 'Write tests', parentId: ids[1] },
      { text: 'Write tests', parentId: ids[0] }
    ])
    expect(one.added.map((i) => i.parentId)).toEqual([ids[0], ids[1]])
    expect(one.skipped).toEqual(['Write tests'])
    expect(add(one.file, [{ text: 'Write tests', parentId: ids[0] }]).added).toEqual([])
  })
  it('refuses a removed or unknown main task and a subtask as one', () => {
    const { f, ids } = board('Main', 'Gone')
    const gone = removeTodos(f, [ids[1]!], 'user', 2).file
    expect(() => add(gone, [{ text: 'x', parentId: ids[1] }])).toThrow(SUBTASK_ERRORS.noParent)
    expect(() => add(f, [{ text: 'x', parentId: 'nope' }])).toThrow(SUBTASK_ERRORS.noParent)
    const sub = add(f, [{ text: 'Step', parentId: ids[0] }])
    expect(() => add(sub.file, [{ text: 'x', parentId: sub.added[0]!.id }])).toThrow(SUBTASK_ERRORS.nested)
  })
})

describe('moveTodo', () => {
  it('turns a card into a subtask and back, as an edit others hear of', () => {
    const { f, ids } = board('Main', 'One')
    const [main, one] = ids as [string, string]
    const under = moveTodo(f, one, main, 'alpha', 5)
    expect(under.changed[0]).toMatchObject({ id: one, parentId: main, last: { action: 'edited', by: 'alpha' } })
    expect(under.file.rev).toBe(f.rev + 1)
    const own = moveTodo(under.file, one, null, 'alpha', 6)
    expect('parentId' in own.changed[0]!).toBe(false)
    expect(own.file.rev).toBe(f.rev + 2)
  })
  it('changes nothing for a card already there', () => {
    const { f, ids } = board('Main', 'One')
    expect(moveTodo(f, ids[1]!, null, 'alpha', 5)).toEqual({ file: f, changed: [] })
    const under = moveTodo(f, ids[1]!, ids[0]!, 'alpha', 5).file
    expect(moveTodo(under, ids[1]!, ids[0]!, 'alpha', 6)).toEqual({ file: under, changed: [] })
  })
  it('leaves no old sibling waiting on the card that left', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two', 'Three')
    const [main, one, two, three] = ids as [string, string, string, string]
    let f = f0
    for (const id of [one, two, three]) f = setParent(f, id, main, 2).file
    f = setDependsOn(f, two, [one], 3).file
    f = setDependsOn(f, three, [one, two], 3).file
    f = moveTodo(f, one, null, 'alpha', 5).file
    expect(f.items.find((i) => i.id === two)!.dependsOn).toBeUndefined()
    expect(f.items.find((i) => i.id === three)!.dependsOn).toEqual([two])
  })
  it('refuses a card with subtasks, itself, and a subtask as the main task', () => {
    const { f: f0, ids } = board('Main', 'One', 'Two')
    const [main, one, two] = ids as [string, string, string]
    const f = setParent(f0, one, main, 2).file
    expect(() => moveTodo(f, main, two, 'alpha', 3)).toThrow(SUBTASK_ERRORS.hasSubtasks)
    expect(() => moveTodo(f, two, two, 'alpha', 3)).toThrow(SUBTASK_ERRORS.self)
    expect(() => moveTodo(f, two, one, 'alpha', 3)).toThrow(SUBTASK_ERRORS.nested)
  })
})
