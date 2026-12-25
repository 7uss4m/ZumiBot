import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatTmp } from '../../src/core/chat/chatTmp'
import { ChatStore } from '../../src/core/store/chatStore'
import { cardLink, TodoService } from '../../src/core/todos/todoService'
import { NIGHT_SHIFT_NOTE } from '../../src/core/todos/taskPrompt'

let dir: string
let clock: number
let ids: number
let store: ChatStore
let changed: number[]
let svc: TodoService
let chatId: string

// The agent read the list as it is now (what a turn's note read gives markSeen).
const seeNow = async (agent: string, chat = chatId): Promise<void> => svc.markSeen(chat, agent, (await svc.list(null)).rev)
const noteText = async (agent: string, o: { force: boolean; asked: boolean }, chat = chatId): Promise<string | null> =>
  (await svc.note(chat, agent, o)).text

let added: [string, string[], string][]
const mkService = (s: Pick<ChatStore, 'get' | 'loadBoard' | 'updateBoard'> = store): TodoService =>
  new TodoService({
    store: s,
    now: () => ++clock,
    newId: () => `t${++ids}`,
    onChanged: (r) => changed.push(r),
    onAdded: (c, items, by) => added.push([c, items.map((i) => i.text), by])
  })

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-todos-'))
  clock = 1000
  ids = 0
  changed = []
  added = []
  store = new ChatStore(dir)
  chatId = (await store.create('alpha', '/a')).id
  svc = mkService()
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('TodoService', () => {
  it('reports a user add once, and nothing for a repeat', async () => {
    await svc.userAdd('Send the report', chatId)
    expect(added).toEqual([[chatId, ['Send the report'], 'user']])
    await svc.userAdd('Send the report', chatId)
    await svc.userAdd('   ', chatId)
    expect(added).toHaveLength(1)
  })

  it('reports an agent add once with the items that were new, by the agent', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'One' }, { text: 'Two', group: 'G' }])
    expect(added).toEqual([[chatId, ['One', 'Two'], 'alpha']])
    await svc.agentAdd(chatId, 'alpha', 'turn-2', 'Digest', [{ text: 'One' }])
    expect(added).toHaveLength(1)
  })

  it('any agent adds subtasks to any card, and reads which card they are under', async () => {
    await svc.userAdd('Main', chatId)
    const main = (await svc.list(null)).items[0]!.id
    const other = (await store.create('beta', '/b')).id
    const answer = await svc.agentAdd(other, 'beta', 'turn-1', 'Digest', [{ text: 'Step', parentId: main }])
    const step = (await svc.list(null)).items.find((i) => i.text === 'Step')!
    expect(step).toMatchObject({ parentId: main, addedBy: 'beta' })
    expect(answer).toContain('Added 1 to-do.')
    expect(answer).toContain(`subtask of [${main}]`)
    expect(await svc.agentList(chatId, 'alpha')).toContain(`subtask of [${main}]`)
  })

  it('an agent turns a task into a subtask and back, and a refused move changes nothing of that card', async () => {
    for (const t of ['Main', 'One', 'Two']) await svc.userAdd(t, chatId)
    const [main, one, two] = (await svc.list(null)).items.map((i) => i.id) as [string, string, string]
    const get = async (id: string) => (await svc.list(null)).items.find((i) => i.id === id)!
    const before = changed.length
    expect(await svc.agentEdit(chatId, 'beta', 'turn-1', [{ id: one, parentId: main }])).toContain('Edited 1 to-do.')
    expect((await get(one)).parentId).toBe(main)
    expect(changed.length).toBe(before + 1)
    const refused = await svc.agentEdit(chatId, 'beta', 'turn-1', [{ id: two, text: 'Renamed', parentId: one }])
    expect(refused).toContain(`Not edited: ${two} (A subtask cannot have subtasks of its own.)`)
    expect((await get(two)).text).toBe('Two')
    await svc.agentEdit(chatId, 'beta', 'turn-1', [{ id: one, text: 'Own', parentId: null }])
    expect((await get(one)).parentId).toBeUndefined()
    expect((await get(one)).text).toBe('Own')
  })

  it('a refused main task adds none of the call', async () => {
    await expect(svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'One' }, { text: 'Two', parentId: 'nope' }])).rejects.toThrow(
      'That main task was removed.'
    )
    expect((await svc.list(null)).items).toEqual([])
    expect(svc.touch('turn-1')).toBeNull()
  })

  it('a throwing onAdded does not fail the add', async () => {
    svc = new TodoService({
      store,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {},
      onAdded: () => {
        throw new Error('boom')
      }
    })
    await expect(svc.userAdd('x', chatId)).resolves.toEqual({ added: true })
    expect((await svc.list(chatId)).items).toHaveLength(1)
  })

  it('serializes a user tick and an agent add', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'Reply to Morjan' }])
    changed = []
    const tick = svc.userCheck(['t1'], true)
    const add = svc.agentAdd(chatId, 'alpha', 'turn-2', 'Digest', [{ text: 'Call Homam' }])
    await Promise.all([tick, add])
    const { rev, items } = await svc.list(chatId)
    expect(rev).toBe(3)
    expect(items.map((i) => [i.text, i.done?.by ?? null])).toEqual([
      ['Reply to Morjan', 'user'],
      ['Call Homam', null]
    ])
    expect(changed).toEqual([2, 3])
  })

  it("a deleted chat's panel can add nothing, but the tasks made in it stay on the board", async () => {
    await svc.agentAdd(chatId, 'alpha', 't', 'L', [{ text: 'a' }])
    await store.remove(chatId)
    await expect(svc.userAdd('x', chatId)).rejects.toThrow('Chat not found')
    expect((await svc.list(null)).items.map((i) => [i.text, i.from.chatId])).toEqual([['a', chatId]])
  })

  it('list hides removed items; user remove then restore round-trips', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }, { text: 'b' }])
    await svc.userRemove(['t1'])
    expect((await svc.list(chatId)).items.map((i) => i.text)).toEqual(['b'])
    await svc.userRestore(['t1'])
    expect((await svc.list(chatId)).items.map((i) => i.text)).toEqual(['a', 'b'])
  })

  it('a no-op change bumps no rev and tells no one', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }])
    changed = []
    await svc.userRestore(['t1'])
    await svc.userCheck(['nope'], true)
    expect(changed).toEqual([])
    expect((await svc.list(chatId)).rev).toBe(1)
  })

  it('touch collects added count and ticked/removed texts for one turn only', async () => {
    expect(svc.touch('turn-1')).toBeNull()
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }, { text: 'b' }, { text: 'c' }])
    await svc.agentCheck(chatId, 'alpha', 'turn-1', ['t1'], true)
    await svc.agentCheck(chatId, 'alpha', 'turn-1', ['t1'], false)
    await svc.agentCheck(chatId, 'alpha', 'turn-1', ['t2'], true)
    await svc.agentRemove(chatId, 'alpha', 'turn-1', ['t3'])
    expect(svc.touch('turn-1')).toEqual({ added: 3, ticked: ['a', 'b'], unticked: ['a'], removed: ['c'] })
    expect(svc.touch('turn-2')).toBeNull()
    await svc.userCheck(['t2'], false) // the user is no turn
    svc.endTurn('turn-1')
    expect(svc.touch('turn-1')).toBeNull()
  })

  it('a call that lands after its turn ended changes the list but keeps no record', async () => {
    svc.endTurn('turn-1')
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'late' }])
    await svc.agentCheck(chatId, 'alpha', 'turn-1', ['t1'], true)
    expect((await svc.list(chatId)).items.map((i) => [i.text, i.done !== null])).toEqual([['late', true]])
    expect(svc.touch('turn-1')).toBeNull()
    // Only the newest 200 ended turns are kept: an older key records again, as an unknown turn would.
    for (let i = 0; i < 200; i++) svc.endTurn(`later-${i}`)
    await svc.agentRemove(chatId, 'alpha', 'turn-1', ['t1'])
    expect(svc.touch('turn-1')).toEqual({ added: 0, ticked: [], unticked: [], removed: ['late'] })
    await svc.agentAdd(chatId, 'alpha', 'later-0', 'Digest', [{ text: 'still ended' }])
    expect(svc.touch('later-0')).toBeNull()
  })

  it('touch is null when the turn changed nothing', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }])
    await svc.agentAdd(chatId, 'alpha', 'turn-2', 'Digest', [{ text: 'a' }]) // already open
    await svc.agentCheck(chatId, 'alpha', 'turn-2', ['nope'], true)
    expect(svc.touch('turn-2')).toBeNull()
  })

  it('agent answers end with the open list in short form', async () => {
    const added = await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a', group: 'Invites' }, { text: 'b' }, { text: '' }])
    expect(added).toContain('- [t1] (Invites) a (by alpha; nobody assigned; New)\n- [t2] b (by alpha; nobody assigned; New)')
    const dup = await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }, { text: 'c' }])
    expect(dup).toMatch(/skipped[^\n]*a/i)
    expect(
      dup.endsWith(
        '- [t1] (Invites) a (by alpha; nobody assigned; New)\n- [t2] b (by alpha; nobody assigned; New)\n- [t3] c (by alpha; nobody assigned; New)'
      )
    ).toBe(true)
    const ticked = await svc.agentCheck(chatId, 'alpha', 'turn-1', ['t1', 'nope'], true)
    expect(ticked.endsWith('- [t2] b (by alpha; nobody assigned; New)\n- [t3] c (by alpha; nobody assigned; New)')).toBe(true)
    expect(ticked).not.toContain('- [t1]')
    const removed = await svc.agentRemove(chatId, 'alpha', 'turn-1', ['t2', 't3'])
    expect(removed).toMatch(/no open/i)
    expect(await svc.agentList(chatId, 'alpha')).toMatch(/no open/i)
  })

  it('agentList tells what others did since the agent last saw the list', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }, { text: 'b' }])
    await seeNow('alpha')
    await svc.userCheck(['t1'], true)
    const out = await svc.agentList(chatId, 'alpha')
    expect(out).toContain('- [t2] b (by alpha; nobody assigned; New)')
    expect(out).toContain('  Link: /todos/t2')
    expect(out).toContain('ticked by the user: a')
  })

  it('agentList uses cardUrl when configured (VPS origin)', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'Ship it' }])
    const vps = new TodoService({
      store,
      now: () => 1,
      newId: () => 'x',
      onChanged: () => {},
      cardUrl: (id) => cardLink({ mode: 'vps', origin: 'https://zumi.example.com' }, id)
    })
    const out = await vps.agentList(chatId, 'alpha')
    expect(out).toContain('  Link: https://zumi.example.com/todos/t1')
    expect(vps.cardUrl('t1')).toBe('https://zumi.example.com/todos/t1')
  })

  it('cardLink returns full origin URL in VPS mode and relative path in Local mode', () => {
    expect(cardLink({ mode: 'vps', origin: 'https://zumi.example.com' }, 'c1')).toBe('https://zumi.example.com/todos/c1')
    expect(cardLink({ mode: 'local', origin: 'http://127.0.0.1:4318' }, 'c1')).toBe('/todos/c1')
    expect(cardLink({ mode: 'vps', origin: '' }, 'c1')).toBe('/todos/c1')
  })

  it("note is null when nothing changed since seen, and lists the user's tick after it", async () => {
    expect(await noteText('alpha', { force: false, asked: false })).toBeNull()
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'Reply to Morjan', group: 'Invites' }, { text: 'Call Homam' }])
    await seeNow('alpha')
    expect(await noteText('alpha', { force: false, asked: false })).toBeNull()
    await svc.userCheck(['t1'], true)
    const note = await noteText('alpha', { force: false, asked: false })
    expect(note).toMatch(/^The user's task board \(ids are for the zumibot_todos tools only; call list for card links\):\n/)
    // Only what changed: the whole board is a list call away, so a busy board costs no turn its whole list.
    expect(note).not.toContain('- [t2]')
    expect(note).toContain('Since your last turn:')
    expect(note).toContain('ticked by the user: Reply to Morjan')
    expect(note!.endsWith('Call list to see the whole board.')).toBe(true)
    await seeNow('alpha')
    expect(await noteText('alpha', { force: false, asked: false })).toBeNull()
  })

  it("note names the agent that removed an item, and skips the agent's own changes", async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }, { text: 'b' }])
    await seeNow('alpha')
    await svc.agentRemove(chatId, 'planner', 't-p', ['t1'])
    await svc.agentCheck(chatId, 'alpha', 't-a2', ['t2'], true)
    const note = await noteText('alpha', { force: false, asked: false })
    expect(note).toContain('removed by planner: a')
    expect(note).not.toContain('ticked by alpha')
    expect(note).not.toContain('ticked by the user')
  })

  it('userAdd adds one item by the user under the Added by you source', async () => {
    const r = await svc.userAdd('  Buy   milk ', chatId)
    expect(r).toEqual({ added: true })
    const { items, rev } = await svc.list(chatId)
    expect(rev).toBe(1)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      text: 'Buy milk',
      group: null,
      addedBy: 'user',
      done: null,
      from: { chatId, turn: 'user', itemId: null, label: 'Added by you' },
      last: { action: 'added', by: 'user' }
    })
    expect(changed).toEqual([1])
    await svc.userAdd('Call Homam', chatId)
    expect((await svc.list(chatId)).items.map((i) => i.from.turn)).toEqual(['user', 'user'])
  })

  it('userAdd of an open duplicate or of blank text changes nothing and tells no one', async () => {
    await svc.userAdd('Buy milk', chatId)
    changed = []
    expect(await svc.userAdd('Buy   milk', chatId)).toEqual({ added: false })
    expect(await svc.userAdd('   ', chatId)).toEqual({ added: false })
    expect((await svc.list(chatId)).rev).toBe(1)
    expect(changed).toEqual([])
    await svc.userCheck(['t1'], true) // a ticked one is not open, so the same text may be added again
    expect(await svc.userAdd('Buy milk', chatId)).toEqual({ added: true })
  })

  it('userAdd at the open cap fails with the cap message and keeps the board', async () => {
    for (let k = 0; k < 10; k++)
      await svc.agentAdd(
        chatId,
        'alpha',
        `t-${k}`,
        'Digest',
        Array.from({ length: 50 }, (_, i) => ({ text: `b${k}-${i}` }))
      )
    await expect(svc.userAdd('one more', chatId)).rejects.toThrow('The board has 500 open to-dos')
    expect((await svc.list(chatId)).items).toHaveLength(500)
  })

  it('userAdd refuses a deleted chat', async () => {
    await store.remove(chatId)
    await expect(svc.userAdd('x', chatId)).rejects.toThrow(/Chat not found/)
  })

  it("the agent's next note lists what the user or another agent added, not its own adds", async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    await seeNow('alpha')
    await svc.userAdd('Buy milk', chatId)
    await svc.agentAdd(chatId, 'planner', 't-p', 'Plan', [{ text: 'Book room' }])
    await svc.agentAdd(chatId, 'alpha', 't-a2', 'Digest', [{ text: 'own add' }])
    const note = await noteText('alpha', { force: false, asked: false })
    expect(note).toContain('Since your last turn:')
    expect(note).toContain('added by the user: Buy milk')
    expect(note).toContain('added by planner: Book room')
    expect(note).not.toContain('added by alpha')
  })

  it('note with force lists open items even when seen is current', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    await seeNow('alpha')
    const forced = await noteText('alpha', { force: true, asked: false })
    expect(forced).toContain('- [t1] a')
    expect(forced).not.toContain('Since your last turn')
    expect(await noteText('alpha', { force: false, asked: true })).toContain('- [t1] a')
  })

  it('note for an empty list says so when forced or asked, but a list that never had an item adds nothing unasked', async () => {
    // Every first message of every chat is forced: it must read as it did before to-dos existed.
    expect(await noteText('alpha', { force: true, asked: false })).toBeNull()
    expect(await noteText('alpha', { force: true, asked: true })).toMatch(/no open/i)
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    await svc.userRemove(['t1'])
    expect(await noteText('alpha', { force: true, asked: false })).toMatch(/no open/i)
  })

  it("note puts what changed first, so a long open list cannot cut the user's ticks and removals", async () => {
    await svc.agentAdd(
      chatId,
      'alpha',
      't-a',
      'Digest',
      Array.from({ length: 50 }, (_, i) => ({ text: `${i} ${'x'.repeat(250)}` }))
    )
    await seeNow('alpha')
    await svc.userCheck(['t50'], true)
    await svc.userRemove(['t49'])
    // A new session (force) gets the open list too; what changed still comes first.
    const note = (await noteText('alpha', { force: true, asked: false }))!
    expect(note.length).toBeLessThanOrEqual(4000)
    expect(note).toContain('ticked by the user: 49 ')
    expect(note).toContain('removed by the user: 48 ')
    expect(note.indexOf('Since your last turn:')).toBeLessThan(note.indexOf('Open to-dos:'))
    expect(note).toContain('- [t1]')
    expect(note.endsWith('More items: call list.')).toBe(true)
  })

  it('note is cut past 4000 characters', async () => {
    await svc.agentAdd(
      chatId,
      'alpha',
      't-a',
      'Digest',
      Array.from({ length: 50 }, (_, i) => ({ text: `${i} ${'x'.repeat(250)}` }))
    )
    const note = (await noteText('alpha', { force: true, asked: false }))!
    expect(note.length).toBeLessThanOrEqual(4000)
    expect(note.endsWith('More items: call list.')).toBe(true)
    expect(note).toContain('- [t1]')
    expect(note).not.toContain('- [t50]')
    const list = await svc.agentList(chatId, 'alpha')
    expect(list).toContain('- [t50]')
    expect(list).not.toContain('More items')
  })

  it("settle sets itemId on that turn's items only", async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }])
    await svc.agentAdd(chatId, 'alpha', 'turn-2', 'Digest', [{ text: 'b' }])
    await svc.settle(chatId, 'turn-1', 'item-9')
    const { rev, items } = await svc.list(chatId)
    expect(items.map((i) => i.from.itemId)).toEqual(['item-9', null])
    expect(rev).toBe(2) // no one's view of the list changed
    await svc.settle(chatId, 'turn-1', null) // never clears an item already placed
    expect((await svc.list(chatId)).items[0].from.itemId).toBe('item-9')
  })

  it('markSeen records the current rev without bumping it', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Digest', [{ text: 'a' }])
    changed = []
    await svc.markSeen(chatId, 'alpha', 1)
    expect((await store.loadBoard()).seen).toEqual({ [`${chatId}/alpha`]: 1 })
    expect((await svc.list(chatId)).rev).toBe(1)
    expect(changed).toEqual([])
  })

  it('note gives the rev it read, also with no text, and markSeen keeps the larger rev', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }, { text: 'b' }])
    expect(await svc.note(chatId, 'alpha', { force: false, asked: false })).toEqual({ text: null, rev: 1 })
    await svc.markSeen(chatId, 'alpha', 1)
    await svc.userCheck(['t1'], true) // rev 2, after the read: still news
    await svc.markSeen(chatId, 'alpha', 1)
    expect((await store.loadBoard()).seen).toEqual({ [`${chatId}/alpha`]: 1 })
    expect(await noteText('alpha', { force: false, asked: false })).toContain('ticked by the user: a')
    await svc.markSeen(chatId, 'alpha', 2)
    await svc.markSeen(chatId, 'alpha', 1) // a stale read never moves seen back
    expect((await store.loadBoard()).seen).toEqual({ [`${chatId}/alpha`]: 2 })
    expect(await noteText('alpha', { force: false, asked: false })).toBeNull()
  })

  it('markSeen on an empty board writes no file', async () => {
    await svc.markSeen(chatId, 'alpha', 0)
    await expect(fs.access(join(dir, 'todos.json'))).rejects.toThrow()
    expect(changed).toEqual([])
  })
})

describe('TodoService: one board for every chat', () => {
  it('an item made on the board has no chat: no workflow event, and no chat panel lists it', async () => {
    expect(await svc.userAdd('Renew the passport')).toEqual({ added: true })
    expect(await svc.userAdd('Renew the passport')).toEqual({ added: false }) // a repeat of an open item
    const [item] = (await svc.list(null)).items
    expect(item).toMatchObject({
      text: 'Renew the passport',
      addedBy: 'user',
      from: { chatId: null, turn: 'user', itemId: null, label: 'Added by you' }
    })
    expect(added).toEqual([])
    expect((await svc.list(chatId)).items).toEqual([])
    if (process.platform !== 'win32') expect((await fs.stat(join(dir, 'todos.json'))).mode & 0o777).toBe(0o600)
  })

  it("an agent sees what another chat's agent changed, and each chat's session keeps its own seen", async () => {
    const other = (await store.create('beta', '/b')).id
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    await seeNow('alpha')
    await seeNow('alpha', other)
    await svc.agentAdd(other, 'beta', 't-b', 'Plan', [{ text: 'from beta' }])
    expect(await noteText('alpha', { force: false, asked: false })).toContain('added by beta: from beta')
    await seeNow('alpha')
    expect(await noteText('alpha', { force: false, asked: false })).toBeNull()
    // The same agent in another chat has a session of its own, which has not seen it yet.
    expect(await noteText('alpha', { force: false, asked: false }, other)).toContain('added by beta: from beta')
    expect((await svc.list(other)).items.map((i) => i.text)).toEqual(['from beta'])
    expect(await svc.agentList(chatId, 'alpha')).toContain('- [t2] from beta (by beta; nobody assigned; New)')
  })

  it('a session that never saw the board gets its open items once, like a new one', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    const other = (await store.create('beta', '/b')).id
    expect(await noteText('beta', { force: false, asked: false }, other)).toContain('- [t1] a (by alpha; nobody assigned; New)')
  })

  it('board answers every open item and the newest done; a status move ticks, unticks or restamps', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }, { text: 'b' }])
    await svc.userStatus('t1', 'done')
    let b = await svc.board()
    expect([b.open.map((i) => i.text), b.done.map((i) => i.text), b.doneTotal]).toEqual([['b'], ['a'], 1])
    changed = []
    await svc.userStatus('t1', 'review')
    b = await svc.board()
    expect(b.open.find((i) => i.id === 't1')).toMatchObject({ status: 'review', done: null })
    expect(changed).toHaveLength(1)
    await svc.userAssign('t1', 'user', null)
    expect((await svc.board()).open.find((i) => i.id === 't1')?.assignee).toBe('user')
    await expect(svc.userAssign('t1', 'alpha', null)).rejects.toThrow('Pick the folder')
    await svc.userAssign('t1', null, null)
    expect('assignee' in (await svc.board()).open.find((i) => i.id === 't1')!).toBe(false)
    await expect(svc.userStatus('nope', 'done')).rejects.toThrow('removed')
  })

  it('sets priority, night attempts and the shift mark, and drops a task, as restamps that tell tabs but not agents', async () => {
    await svc.agentAdd(chatId, 'alpha', 't-a', 'Digest', [{ text: 'a' }])
    const rev = (await svc.list(null)).rev
    changed = []
    expect((await svc.userSetPriority('t1', 'high')).priority).toBe('high')
    expect((await svc.userSetNightAttempts('t1', { agents: ['a', 'b'], folder: '/f' })).nightAttempts).toEqual({
      agents: ['a', 'b'],
      folder: '/f'
    })
    expect((await svc.userMarkShift('t1', { id: 's1', at: 9 })).shift).toEqual({ id: 's1', at: 9 })
    expect((await svc.list(null)).rev).toBe(rev) // restamps: agents are told nothing
    expect(changed).toHaveLength(3)
    await expect(svc.userSetNightAttempts('t1', { agents: ['a'], folder: '/f' })).rejects.toThrow('Pick 2 to 5 agents.')
    const cleared = [await svc.userSetPriority('t1', null), await svc.userSetNightAttempts('t1', null), await svc.userMarkShift('t1', null)]
    expect(cleared.at(-1)).not.toHaveProperty('priority')
    expect(cleared.at(-1)).not.toHaveProperty('nightAttempts')
    expect(cleared.at(-1)).not.toHaveProperty('shift')
    await svc.userAssign('t1', 'alpha', '/a')
    await svc.userStartTask('t1', { agent: 'alpha', chatId, at: 5 })
    const dropped = await svc.userDropTask('t1')
    expect(dropped).not.toHaveProperty('task')
    expect(dropped.status).toBe('new')
    await expect(svc.userSetPriority('nope', 'low')).rejects.toThrow('removed')
  })

  it("tells other agents about a comment with its text, and lists a card's comments", async () => {
    await svc.userAdd('Ship it', chatId)
    const id = (await svc.list(null)).items[0].id
    await seeNow('alpha')
    await svc.userComment(id, 'Use the staging bucket')
    expect(await noteText('alpha', { force: false, asked: false })).toContain('commented by the user: Ship it — "Use the staging bucket"')
    const answer = await svc.agentComment(chatId, 'alpha', 'turn-1', id, 'Done, uploaded')
    expect(answer).toContain('Commented on "Ship it".')
    expect(svc.touch('turn-1')).toMatchObject({ commented: ['Ship it'] })
    const list = await svc.agentList(chatId, 'beta')
    expect(list).toContain('  - the user: Use the staging bucket')
    expect(list).toContain('  - alpha: Done, uploaded')
    const mine = (await svc.list(null)).items[0].comments!.find((c) => c.by === 'user')!
    await expect(svc.userEditComment(id, (await svc.list(null)).items[0].comments![1].id, 'x')).rejects.toThrow('Only its author')
    await svc.userDeleteComment(id, mine.id)
    expect(await svc.agentList(chatId, 'beta')).not.toContain('staging bucket')
  })

  it('lets an agent edit titles and notes in place, naming the cards it could not change', async () => {
    await svc.userAdd('Ship it', chatId)
    await svc.userAdd('Test it', chatId)
    const [a, b] = (await svc.list(null)).items
    await svc.userRemove([b.id])
    const answer = await svc.agentEdit(chatId, 'alpha', 'turn-1', [
      { id: a.id, text: '[W5 FB] Ship it', description: 'Use the staging bucket' },
      { id: b.id, text: '[W5 FB] Test it' },
      { id: 'nope', text: 'x' }
    ])
    expect(answer).toContain('Edited 1 to-do.')
    expect(answer).toContain(`Not edited: ${b.id} (`)
    expect(answer).toContain('nope (')
    const item = (await svc.list(null)).items.find((i) => i.id === a.id)!
    expect(item).toMatchObject({ id: a.id, text: '[W5 FB] Ship it', description: 'Use the staging bucket' })
    expect(item.last).toMatchObject({ action: 'edited', by: 'alpha' })
    expect(svc.touch('turn-1')).toMatchObject({ edited: ['[W5 FB] Ship it'] })
    await expect(
      svc.agentEdit(
        chatId,
        'alpha',
        't',
        Array.from({ length: 51 }, () => ({ id: a.id, text: 'x' }))
      )
    ).rejects.toThrow('At most 50 items per edit')
  })
})

describe('TodoService: priority through the agent tools', () => {
  it('adds with a priority, shows it in list and the note, and edits or clears it in place', async () => {
    await svc.agentAdd(chatId, 'alpha', 'turn-1', 'Plan', [{ text: 'Fix login', priority: 'urgent' }, { text: 'Tidy docs' }])
    const [a, b] = (await svc.list(null)).items
    expect(a.priority).toBe('urgent')
    expect(b.priority).toBeUndefined()
    const listed = await svc.agentList(chatId, 'alpha')
    expect(listed).toContain(`- [${a.id}] Fix login (priority urgent; by alpha; nobody assigned; New)`)
    expect(listed).toContain(`- [${b.id}] Tidy docs (by alpha; nobody assigned; New)`)
    const answer = await svc.agentEdit(chatId, 'alpha', 'turn-2', [
      { id: a.id, priority: null },
      { id: b.id, priority: 'low' }
    ])
    expect(answer).toContain('Edited 2 to-dos.')
    const after = (await svc.list(null)).items
    expect(after.find((i) => i.id === a.id)!.priority).toBeUndefined()
    expect(after.find((i) => i.id === b.id)).toMatchObject({ priority: 'low', last: { action: 'edited', by: 'alpha' } })
    // The same priority again changes nothing.
    expect(await svc.agentEdit(chatId, 'alpha', 'turn-3', [{ id: b.id, priority: 'low' }])).toContain('Edited nothing.')
  })
})

describe('TodoService: the Night Shift paragraph in a task chat note', () => {
  it('is added only while shiftOpen says so', async () => {
    let open = false
    const seen: string[] = []
    const night = new TodoService({
      store,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {},
      shiftOpen: (i) => (seen.push(i.id), open)
    })
    await night.userAdd('Build it', chatId)
    const id = (await night.list(null)).items[0]!.id
    const taskChat = (await store.create('alpha', '/a', { task: { todoId: id } })).id
    const read = async (): Promise<string> => (await night.note(taskChat, 'alpha', { force: false, asked: false })).text ?? ''
    await night.userMarkShift(id, { id: 's1', at: 5 })
    expect(await read()).not.toContain(NIGHT_SHIFT_NOTE)
    open = true
    expect((await read()).endsWith(NIGHT_SHIFT_NOTE)).toBe(true)
    expect(seen).toContain(id)
    // a plain chat never gets it, whatever shiftOpen says (the night service, open, on a chat with no task link)
    const plain = (await store.create('alpha', '/a')).id
    expect((await night.note(plain, 'alpha', { force: true, asked: false })).text ?? '').not.toContain(NIGHT_SHIFT_NOTE)
  })
})

describe('TodoService: the checkbox takes the card over from Night Shift', () => {
  it('ticking Done clears the shift mark; unticking and an agent-free card keep nothing stale', async () => {
    await svc.userAdd('Ship it', chatId)
    await svc.userAdd('Other', chatId)
    const [a, b] = (await svc.list(null)).items.map((i) => i.id)
    await svc.userMarkShift(a!, { id: 's1', at: 5 })
    await svc.userMarkShift(b!, { id: 's1', at: 5 })
    await svc.userCheck([a!], true)
    const items = (await svc.list(null)).items
    expect(items.find((i) => i.id === a)!.done).not.toBeNull()
    expect(items.find((i) => i.id === a)!.shift).toBeUndefined()
    // another card is untouched
    expect(items.find((i) => i.id === b)!.shift).toEqual({ id: 's1', at: 5 })
    // ticking an already-done card again changes nothing
    await svc.userCheck([a!], true)
  })
})

describe('TodoService: agentList files and agentGetFiles', () => {
  // Minimal valid 1x1 PNG so AttachmentStore.describe sniffs it as an inline image.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')

  it('lists attached files in agentList and returns inline images + copied chat-tmp paths from agentGetFiles', async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const tmp = new ChatTmp(join(dir, 'claude-tmp'))
    const withFiles = new TodoService({
      store,
      files,
      tmp,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {}
    })
    await withFiles.userAdd('Draft Slack update', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    const s1 = await files.stageBytes('mockup.png', png)
    const s2 = await files.stageBytes('notes.txt', Buffer.from('hello world'))
    if (!s1.ok || !s2.ok) throw new Error('staging failed')
    await withFiles.userEdit(cardId, { addFiles: [s1.attachment.id, s2.attachment.id] })

    // agentList shows attached files with ids, names, types and sizes.
    const listed = await withFiles.agentList(chatId, 'alpha')
    expect(listed).toContain(`Files: [${s1.attachment.id}] mockup.png (image/png,`)
    expect(listed).toContain(`[${s2.attachment.id}] notes.txt (application/octet-stream,`)

    // agentGetFiles from any chat/room copies files into a fresh folder under that chat's temp folder and returns inline image data.
    const roomId = (await store.create('beta', '/r')).id
    const res = await withFiles.agentGetFiles(roomId, cardId)
    expect(res.text).toContain('Files on "Draft Slack update":')
    expect(res.text).toContain(`[${s1.attachment.id}] mockup.png`)
    expect(res.text).toContain('(image shown below)')
    expect(res.text).toContain(`[${s2.attachment.id}] notes.txt`)
    expect(res.images).toEqual([{ mimeType: 'image/png', data: png.toString('base64') }])
    const copiedPng = res.text.match(
      new RegExp(
        `${tmp.dirOf(roomId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[/\\\\]card-files[/\\\\]${cardId}-${s1.attachment.id}-[^/\\\\]+[/\\\\]mockup\\.png`
      )
    )?.[0]
    expect(copiedPng).toBeTruthy()
    expect(await fs.readFile(copiedPng!)).toEqual(png)
    const copiedTxt = res.text.match(
      new RegExp(
        `${tmp.dirOf(roomId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[/\\\\]card-files[/\\\\]${cardId}-${s2.attachment.id}-[^/\\\\]+[/\\\\]notes\\.txt`
      )
    )?.[0]
    expect(copiedTxt).toBeTruthy()
    expect(await fs.readFile(copiedTxt!, 'utf8')).toBe('hello world')

    // Repeated calls succeed cleanly (each gets its own fresh folder).
    const again = await withFiles.agentGetFiles(roomId, cardId, s1.attachment.id)
    expect(again.images).toHaveLength(1)
    expect(again.text).toContain('mockup.png')

    // Filtering by fileId returns only that file; unknown fileId throws.
    const one = await withFiles.agentGetFiles(roomId, cardId, s2.attachment.id)
    expect(one.text).toContain('notes.txt')
    expect(one.text).not.toContain('mockup.png')
    expect(one.images).toBeUndefined()
    await expect(withFiles.agentGetFiles(roomId, cardId, 'missing')).rejects.toThrow('File not found on this card.')

    // Works on done cards too; refuses removed cards.
    await withFiles.userCheck([cardId], true)
    const doneRes = await withFiles.agentGetFiles(roomId, cardId, s1.attachment.id)
    expect(doneRes.images).toHaveLength(1)
    await withFiles.userRemove([cardId])
    await expect(withFiles.agentGetFiles(roomId, cardId)).rejects.toThrow('This to-do was removed.')
  })

  it('refuses symlinked card-files directory without overwriting outside target, and handles tmp failures per call', async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const tmp = new ChatTmp(join(dir, 'claude-tmp'))
    const withFiles = new TodoService({
      store,
      files,
      tmp,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {}
    })
    await withFiles.userAdd('Symlink card', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    const s1 = await files.stageBytes('victim.png', png)
    if (!s1.ok) throw new Error('staging failed')
    await withFiles.userEdit(cardId, { addFiles: [s1.attachment.id] })

    // Plant a symlink at <tmpDir>/card-files pointing to an outside directory.
    const outside = join(dir, 'outside')
    await fs.mkdir(outside, { recursive: true })
    const victimFile = join(outside, 'sentinel.txt')
    await fs.writeFile(victimFile, 'untouched')
    const tmpDir = await tmp.ensure(chatId)
    await fs.symlink(outside, join(tmpDir, 'card-files'))

    const res = await withFiles.agentGetFiles(chatId, cardId)
    // Copy is refused safely, outside directory has no new entries, and inline image still succeeds.
    expect(res.text).toContain('could not copy')
    expect(res.text).not.toContain(outside)
    expect(res.images).toEqual([{ mimeType: 'image/png', data: png.toString('base64') }])
    expect(await fs.readdir(outside)).toEqual(['sentinel.txt'])
    expect(await fs.readFile(victimFile, 'utf8')).toBe('untouched')
  })

  it('defers images past the 5 MiB base64 budget to file_id calls and never exposes attachments/todos when tmp is absent', async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const withFiles = new TodoService({
      store,
      files,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {}
    })
    await withFiles.userAdd('Big images', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    // Two ~2.5 MiB PNGs: each is under INLINE_IMAGE_MAX_BYTES (3.75 MiB), but together > 5 MiB base64.
    const bigPng = Buffer.concat([png, Buffer.alloc(2_500_000, 0)])
    const s1 = await files.stageBytes('one.png', bigPng)
    const s2 = await files.stageBytes('two.png', bigPng)
    if (!s1.ok || !s2.ok) throw new Error('staging failed')
    await withFiles.userEdit(cardId, { addFiles: [s1.attachment.id, s2.attachment.id] })

    const res = await withFiles.agentGetFiles(chatId, cardId)
    expect(res.images).toHaveLength(1)
    expect(res.text).toContain('(image shown below)')
    expect(res.text).toContain(`not shown inline due to size limit; call get_files with file_id "${s2.attachment.id}" to view it`)
    // Without tmp, internal attachments/todos path is never leaked.
    expect(res.text).not.toContain(join(dir, 'attachments'))

    // Fetching the second image explicitly by file_id returns it inline.
    const second = await withFiles.agentGetFiles(chatId, cardId, s2.attachment.id)
    expect(second.images).toHaveLength(1)
  })

  it("moves a comment's staged images onto the card, lists them for agents, and deletes them with the comment", async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const withFiles = new TodoService({ store, files, now: () => ++clock, newId: () => `t${++ids}`, onChanged: () => {} })
    await withFiles.userAdd('Fix the header', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    const s1 = await files.stageBytes('header.png', png)
    if (!s1.ok) throw new Error('staging failed')
    const { comment } = await withFiles.userComment(cardId, '', { addFiles: [s1.attachment.id] })
    expect(comment.text).toBe('')
    expect(comment.files).toHaveLength(1)
    const a = comment.files![0]!
    expect(await fs.readFile(files.pathOf('todos', a))).toEqual(png)
    expect(await withFiles.agentList(chatId, 'alpha')).toContain(`[image: header.png (file ID: ${a.id})]`)
    const got = await withFiles.agentGetFiles(chatId, cardId, a.id)
    expect(got.images).toEqual([{ mimeType: 'image/png', data: png.toString('base64') }])
    await withFiles.userDeleteComment(cardId, comment.id)
    await expect(fs.stat(files.pathOf('todos', a))).rejects.toThrow()
    expect(await withFiles.agentGetFiles(chatId, cardId)).toEqual({ text: 'Card "Fix the header" has no attached files.' })
  })

  it("takes back a comment's moved images when the comment is refused", async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const withFiles = new TodoService({ store, files, now: () => ++clock, newId: () => `t${++ids}`, onChanged: () => {} })
    await withFiles.userAdd('Gone soon', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    await withFiles.userRemove([cardId])
    const s1 = await files.stageBytes('x.png', png)
    if (!s1.ok) throw new Error('staging failed')
    await expect(withFiles.userComment(cardId, 'look', { addFiles: [s1.attachment.id] })).rejects.toThrow('This to-do was removed.')
    await expect(fs.readdir(join(dir, 'attachments', 'todos', s1.attachment.id))).rejects.toThrow()
  })

  it('reports when a card has no attached files or a file is missing on disk', async () => {
    let fid = 0
    const files = new AttachmentStore(join(dir, 'attachments'), () => `f${++fid}`)
    const withFiles = new TodoService({
      store,
      files,
      now: () => ++clock,
      newId: () => `t${++ids}`,
      onChanged: () => {}
    })
    await withFiles.userAdd('Empty card', chatId)
    const cardId = (await withFiles.list(null)).items[0]!.id
    expect(await withFiles.agentGetFiles(chatId, cardId)).toEqual({ text: 'Card "Empty card" has no attached files.' })

    const s1 = await files.stageBytes('gone.png', png)
    if (!s1.ok) throw new Error('staging failed')
    await withFiles.userEdit(cardId, { addFiles: [s1.attachment.id] })
    await fs.rm(files.pathOf('todos', s1.attachment))
    const missing = await withFiles.agentGetFiles(chatId, cardId)
    expect(missing.text).toContain('(file missing on disk)')
    expect(missing.images).toBeUndefined()
  })
})

it('persists proof restamps, broadcasts changes, and reads proofs on removed cards', async () => {
  await svc.userAdd('Film this', null)
  const { rev, items } = await svc.list(null)
  const id = items[0]!.id
  await svc.userSetRecordProof(id, true)
  const proof = { id: 'proof', state: 'none' } as import('@zumibot/shared/proof').TodoProof
  await svc.setProof(id, proof)
  expect((await svc.list(null)).rev).toBe(rev)
  expect(changed.slice(-2)).toEqual([rev, rev])
  expect((await svc.withProof())[0]).toMatchObject({ recordProof: true, proof })
  await svc.userRemove([id])
  expect(await svc.withProof()).toHaveLength(1)
})
