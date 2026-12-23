import { describe, expect, it } from 'vitest'
import {
  SUBTASK_ERRORS,
  addTaskWithSubtasks,
  familyLine,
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
