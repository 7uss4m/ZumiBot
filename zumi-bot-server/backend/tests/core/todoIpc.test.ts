import { afterEach, expect, it, vi } from 'vitest'
import { connect } from 'node:net'
import { once } from 'node:events'
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { serveTodoIpc, TodoIpcClient } from '../../src/core/todos/todoIpc'
import { parseTodoCall, parseTodoWire, todoTools } from '../../src/core/todos/todoTools'
import { TODO_ADD_MAX, TODO_GROUP_MAX, TODO_TEXT_MAX } from '@zumibot/shared/todos'

const runtime = { node: '/usr/bin/node', todoBridgeEntry: '/opt/cb/todoBridge.mjs', electronNode: true }
// Counts the disk probes of a server started without a runtime.
const resolved = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../../src/core/browser/browserRuntime', () => ({
  resolveBrowserRuntime: () => {
    resolved.calls++
    return { node: '/usr/bin/node', todoBridgeEntry: '/opt/cb/todoBridge.mjs', electronNode: false }
  }
}))
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

interface Seen {
  fn: string
  args: unknown[]
}
function fakeService(seen: Seen[] = [], fail?: Error) {
  const answer =
    (fn: string) =>
    async (...args: unknown[]) => {
      seen.push({ fn, args })
      if (fail) throw fail
      return `ok ${fn}`
    }
  return {
    agentList: answer('list'),
    agentAdd: answer('add'),
    agentCheck: answer('check'),
    agentRemove: answer('remove'),
    agentEdit: answer('edit'),
    agentAskUser: answer('ask'),
    agentReview: answer('review'),
    agentComment: answer('comment'),
    agentGetFiles: async (...args: unknown[]) => {
      seen.push({ fn: 'get_files', args })
      if (fail) throw fail
      return { text: 'ok get_files' }
    },
    noteReminder: (...args: unknown[]) => seen.push({ fn: 'note_reminder', args })
  } as never
}
function fakeWatches(seen: Seen[] = []) {
  const answer =
    (fn: string) =>
    async (...args: unknown[]) => {
      seen.push({ fn, args })
      return `ok ${fn}`
    }
  return { create: answer('watch'), list: answer('list_watches'), stop: answer('stop_watch') } as never
}
function fakeReminders(seen: Seen[] = [], fail?: Error) {
  return {
    add: async (...args: unknown[]) => {
      seen.push({ fn: 'remind', args })
      if (fail) throw fail
      return { text: 'Call Ali', at: 1_000, answer: 'Reminder set for today at 17:00 (UTC): Call Ali.' }
    }
  }
}
async function fixture(service = fakeService(), watches = fakeWatches(), reminders = fakeReminders()) {
  const ipc = await serveTodoIpc({ service, watches, reminders, runtime })
  cleanups.push(() => ipc.close())
  return ipc
}
const owner = (agent = 'ann') => ({ chatId: 'c1', agent: () => agent, turn: 't1', label: '/my-day' })

it('uses a private socket and rejects a wrong token', async () => {
  const ipc = await fixture()
  if (process.platform !== 'win32') expect((await stat(ipc.socketPath)).mode & 0o777).toBe(0o600)
  if (process.platform !== 'win32') expect((await stat(dirname(ipc.socketPath))).mode & 0o777).toBe(0o700)
  await expect(TodoIpcClient.connect(ipc.socketPath, 'unknown')).rejects.toThrow('To-do list unavailable')
})

it('rejects a line over the limit before parsing', async () => {
  const ipc = await fixture()
  const turn = ipc.createTodoTurn(owner())
  const socket = connect(ipc.socketPath)
  cleanups.push(() => {
    socket.destroy()
  })
  await once(socket, 'connect')
  // The server cuts the line while it is still being written, which can reset the write on this side: wait for the
  // close alone, since once() would reject on that error.
  socket.on('error', () => {})
  const closed = new Promise((resolve) => socket.once('close', resolve))
  // Not JSON on purpose: the byte limit must cut it before any parse.
  socket.write('x'.repeat(1_100_000))
  await closed
  turn.dispose()
})

it("a revoked turn's socket is closed", async () => {
  const ipc = await fixture()
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  expect(await client.run({ op: 'list' })).toBe('ok list')
  turn.dispose()
  await expect(client.run({ op: 'list' })).rejects.toThrow('To-do list unavailable')
  await expect(TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)).rejects.toThrow('To-do list unavailable')
})

it("a call runs as the turn's chat and agent and cannot name another chat", async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  let speaker = 'ann'
  const turn = ipc.createTodoTurn({ chatId: 'c1', agent: () => speaker, turn: 't1', label: '/my-day' })
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  await client.run({ op: 'add', items: [{ text: 'Reply to Morjan', group: 'Slack' }] })
  speaker = 'bob' // a room's speaker is read at call time
  await client.run({ op: 'check', ids: ['a'], done: true })
  await client.run({ op: 'remove', ids: ['a'] })
  expect(seen).toEqual([
    { fn: 'add', args: ['c1', 'ann', 't1', '/my-day', [{ text: 'Reply to Morjan', group: 'Slack' }]] },
    { fn: 'check', args: ['c1', 'bob', 't1', ['a'], true] },
    { fn: 'remove', args: ['c1', 'bob', 't1', ['a']] }
  ])
  // A chatId (or any foreign key) is refused and never reaches the service.
  await expect(client.run({ op: 'list', chatId: 'other' } as never)).rejects.toThrow()
  await expect(client.run({ op: 'add', items: [], chatId: 'other' } as never)).rejects.toThrow()
  expect(seen).toHaveLength(3)
  // At the message level too: the socket is cut.
  const raw = connect(ipc.socketPath)
  cleanups.push(() => {
    raw.destroy()
  })
  const lines: string[] = []
  raw.on('data', (b) => lines.push(...String(b).split('\n').filter(Boolean)))
  raw.write(JSON.stringify({ type: 'auth', token: turn.env.ZUMIBOT_TODOS_CAPABILITY }) + '\n')
  await expect.poll(() => lines.length).toBe(1)
  const closed = once(raw, 'close')
  raw.write(JSON.stringify({ type: 'run', id: 1, chatId: 'other', call: { op: 'list' } }) + '\n')
  await closed
  expect(seen).toHaveLength(3)
})

it('the service error text reaches the caller, nothing else', async () => {
  const ipc = await fixture(fakeService([], new Error('At most 50 items per add')))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  await expect(client.run({ op: 'add', items: [{ text: 'x' }] })).rejects.toThrow('At most 50 items per add')
  // An error that looks like an I/O failure (it names a path) is not passed on.
  const leaky = await fixture(
    fakeService(
      [],
      Object.assign(new Error("EACCES: permission denied, open '/home/u/.local/share/zumibot/chats/c1.todos.json'"), { code: 'EACCES' })
    )
  )
  const t2 = leaky.createTodoTurn(owner())
  const c2 = await TodoIpcClient.connect(leaky.socketPath, t2.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => c2.close())
  const err = await c2.run({ op: 'list' }).catch((e: Error) => e)
  expect((err as Error).message).toBe('To-do list unavailable')
})

it('puts the capability in env only and builds its own mcp-config from placeholders', async () => {
  const ipc = await fixture()
  const turn = ipc.createTodoTurn(owner())
  expect(turn.args[0]).toBe('--mcp-config')
  expect(turn.args).toHaveLength(2)
  const config = JSON.parse(turn.args[1]).mcpServers.zumibot_todos
  expect(config).toEqual({
    type: 'stdio',
    command: '/usr/bin/node',
    args: ['/opt/cb/todoBridge.mjs'],
    alwaysLoad: true,
    env: {
      ZUMIBOT_TODOS_CAPABILITY: '${ZUMIBOT_TODOS_CAPABILITY}',
      ZUMIBOT_TODOS_IPC: '${ZUMIBOT_TODOS_IPC}',
      ELECTRON_RUN_AS_NODE: '1'
    }
  })
  expect(turn.args.join(' ')).not.toContain(turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  expect(turn.env.ZUMIBOT_TODOS_IPC).toBe(ipc.socketPath)
  expect(turn.env.ZUMIBOT_TODOS_CAPABILITY).toMatch(/^[0-9a-f]{64}$/)
  expect(ipc.createTodoTurn(owner()).env.ZUMIBOT_TODOS_CAPABILITY).not.toBe(turn.env.ZUMIBOT_TODOS_CAPABILITY)
})

it('close revokes every turn, cuts the sockets and removes its directory', async () => {
  const ipc = await serveTodoIpc({ service: fakeService(), watches: fakeWatches(), reminders: fakeReminders(), runtime })
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  await ipc.close()
  await expect(client.run({ op: 'list' })).rejects.toThrow('To-do list unavailable')
  await expect(stat(dirname(ipc.socketPath))).rejects.toThrow()
  expect(() => ipc.createTodoTurn(owner())).toThrow('To-do list unavailable')
})

it('parseTodoCall accepts the four tools and throws on bad input', () => {
  expect(parseTodoCall('list', {})).toEqual({ op: 'list' })
  expect(parseTodoCall('add', { items: [{ text: 'a', group: 'G' }, { text: 'b' }] })).toEqual({
    op: 'add',
    items: [{ text: 'a', group: 'G' }, { text: 'b' }]
  })
  expect(parseTodoCall('check', { ids: ['x'], done: false })).toEqual({ op: 'check', ids: ['x'], done: false })
  expect(parseTodoCall('remove', { ids: ['x'] })).toEqual({ op: 'remove', ids: ['x'] })
  for (const [name, args] of [
    ['nope', {}],
    ['list', { chatId: 'c' }],
    ['list', null],
    ['add', {}],
    ['add', { items: 'a' }],
    ['add', { items: [{ text: 1 }] }],
    ['add', { items: [{ text: 'a', extra: 1 }] }],
    ['add', { items: [{ text: 'a', parent_id: '' }] }],
    ['add', { items: [{ text: 'a', parent_id: 1 }] }],
    ['check', { ids: ['x'] }],
    ['check', { ids: [], done: true }],
    ['check', { ids: [1], done: true }],
    ['remove', { ids: ['x'], done: true }]
  ] as const) {
    expect(() => parseTodoCall(name, args), JSON.stringify([name, args])).toThrow()
  }
})

it('parseTodoCall cuts an over-long text and group to the caps the service keeps', () => {
  const call = parseTodoCall('add', {
    items: [
      { text: `  ${'a'.repeat(400)}  `, group: `${'g'.repeat(100)}` },
      { text: 'b', group: null }
    ]
  })
  expect(call).toEqual({
    op: 'add',
    items: [
      { text: 'a'.repeat(TODO_TEXT_MAX), group: 'g'.repeat(TODO_GROUP_MAX) },
      { text: 'b', group: null }
    ]
  })
  expect((todoTools.find((t) => t.name === 'add')!.inputSchema.properties as Record<string, unknown>).items).toMatchObject({
    items: {
      properties: {
        text: { maxLength: TODO_TEXT_MAX },
        group: { maxLength: TODO_GROUP_MAX }
      }
    }
  })
})

it('an add names its main task, through the bridge and the socket', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const call = parseTodoCall('add', { items: [{ text: 'Step', parent_id: 't1' }, { text: 'Own card' }] })
  expect(call).toEqual({ op: 'add', items: [{ text: 'Step', parentId: 't1' }, { text: 'Own card' }] })
  await client.run(call)
  expect(seen[0].args[4]).toEqual([{ text: 'Step', parentId: 't1' }, { text: 'Own card' }])
})

it('an edit moves a card under a main task or out of it, through the socket', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const call = parseTodoCall('edit', {
    items: [
      { id: 'a', parent_id: 'm' },
      { id: 'b', text: 'B', parent_id: null }
    ]
  })
  const items = [
    { id: 'a', parentId: 'm' },
    { id: 'b', text: 'B', parentId: null }
  ]
  expect(call).toEqual({ op: 'edit', items })
  await client.run(call)
  expect(seen[0].args[3]).toEqual(items)
  for (const bad of [{ id: 'a' }, { id: 'a', parent_id: '' }, { id: 'a', parent_id: 1 }])
    expect(() => parseTodoCall('edit', { items: [bad] })).toThrow()
})

it('a full add of long items fits the IPC request limit', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  // Two-byte characters, longer than the caps: what an agent may send before the bridge cuts it.
  const items = Array.from({ length: TODO_ADD_MAX }, () => ({ text: 'ع'.repeat(2000), group: 'ج'.repeat(200) }))
  expect(await client.run(parseTodoCall('add', { items }))).toBe('ok add')
  const sent = seen[0].args[4] as { text: string; group: string }[]
  expect(sent).toHaveLength(TODO_ADD_MAX)
  expect(sent.every((i) => i.text.length === TODO_TEXT_MAX && i.group.length === TODO_GROUP_MAX)).toBe(true)
})

it('resolves the bridge runtime once, at start, when none is given', async () => {
  const before = resolved.calls
  const ipc = await serveTodoIpc({ service: fakeService(), watches: fakeWatches(), reminders: fakeReminders() })
  cleanups.push(() => ipc.close())
  const turns = [ipc.createTodoTurn(owner()), ipc.createTodoTurn(owner())]
  expect(resolved.calls - before).toBe(1)
  expect(JSON.parse(turns[0].args[1]).mcpServers.zumibot_todos).toMatchObject({
    command: '/usr/bin/node',
    args: ['/opt/cb/todoBridge.mjs']
  })
  for (const t of turns) t.dispose()
})

it('carries ask_user, ready_for_review and comment over the socket as the bridge parsed them', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  // The bridge sends what parseTodoCall made; the server parses that same shape again.
  expect(await client.run(parseTodoCall('ask_user', { questions: [{ question: 'Which DB?', options: ['Postgres'] }] }))).toBe('ok ask')
  expect(await client.run(parseTodoCall('ready_for_review', { summary: 'Done.' }))).toBe('ok review')
  expect(await client.run(parseTodoCall('comment', { id: 'card1', text: 'Halfway there.' }))).toBe('ok comment')
  // From a chat not opened on the card, the agent names it.
  expect(await client.run(parseTodoCall('ask_user', { id: 'card1', questions: [{ question: 'Q?' }] }))).toBe('ok ask')
  expect(await client.run(parseTodoCall('ready_for_review', { id: 'card1', summary: 'Ok.' }))).toBe('ok review')
  expect(await client.run(parseTodoCall('edit', { items: [{ id: 'card1', text: '[W5]  Ship it' }] }))).toBe('ok edit')
  expect(seen).toEqual([
    { fn: 'ask', args: ['c1', 'ann', 't1', [{ text: 'Which DB?', options: ['Postgres'] }], undefined] },
    { fn: 'review', args: ['c1', 'ann', 't1', 'Done.', undefined] },
    { fn: 'comment', args: ['c1', 'ann', 't1', 'card1', 'Halfway there.'] },
    { fn: 'ask', args: ['c1', 'ann', 't1', [{ text: 'Q?', options: [] }], 'card1'] },
    { fn: 'review', args: ['c1', 'ann', 't1', 'Ok.', 'card1'] },
    { fn: 'edit', args: ['c1', 'ann', 't1', [{ id: 'card1', text: '[W5] Ship it' }]] }
  ])
  turn.dispose()
})

it('takes an optional card id on ask_user and ready_for_review, and refuses a bad one', () => {
  expect(parseTodoCall('ready_for_review', { summary: 's', id: 'x' })).toEqual({ op: 'ready_for_review', summary: 's', id: 'x' })
  expect(parseTodoCall('ready_for_review', { summary: 's' })).toEqual({ op: 'ready_for_review', summary: 's' })
  expect(() => parseTodoCall('ready_for_review', { summary: 's', id: '' })).toThrow('optional id')
  expect(() => parseTodoCall('ask_user', { questions: [{ question: 'q' }], id: 5 })).toThrow()
})

it('parses an edit: each item names an id and at least one field', () => {
  expect(parseTodoCall('edit', { items: [{ id: 'a', description: '' }] })).toEqual({ op: 'edit', items: [{ id: 'a', description: '' }] })
  expect(() => parseTodoCall('edit', { items: [{ id: 'a' }] })).toThrow('with at least one of them')
  expect(() => parseTodoCall('edit', { items: [] })).toThrow('items must be')
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', text: 'x', chatId: 'c' }] })).toThrow()
})

it('parses priority on add and edit: a board level, null clearing it on edit, nothing else', () => {
  expect(parseTodoCall('add', { items: [{ text: 'a', priority: 'urgent' }] })).toEqual({
    op: 'add',
    items: [{ text: 'a', priority: 'urgent' }]
  })
  expect(() => parseTodoCall('add', { items: [{ text: 'a', priority: 'P1' }] })).toThrow(
    'priority must be one of urgent, high, medium, low'
  )
  expect(() => parseTodoCall('add', { items: [{ text: 'a', priority: null }] })).toThrow('priority must be one of')
  expect(parseTodoCall('edit', { items: [{ id: 'a', priority: 'low' }] })).toEqual({ op: 'edit', items: [{ id: 'a', priority: 'low' }] })
  expect(parseTodoCall('edit', { items: [{ id: 'a', priority: null }] })).toEqual({ op: 'edit', items: [{ id: 'a', priority: null }] })
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', priority: 'High' }] })).toThrow('priority must be one of')
  // The hub parses the bridge's call again: priority survives the wire form.
  expect(parseTodoWire({ op: 'edit', items: [{ id: 'a', priority: 'high' }] })).toEqual({
    op: 'edit',
    items: [{ id: 'a', priority: 'high' }]
  })
  const tool = (n: string) =>
    todoTools.find((t) => t.name === n)!.inputSchema as unknown as {
      properties: { items: { items: { properties: Record<string, { enum?: unknown[] }> } } }
    }
  expect(tool('add').properties.items.items.properties.priority.enum).toEqual(['urgent', 'high', 'medium', 'low'])
  expect(tool('edit').properties.items.items.properties.priority.enum).toEqual(['urgent', 'high', 'medium', 'low', null])
})

it('parses assignee, folder and status: Done stays with check, a folder needs an assignee', () => {
  expect(parseTodoCall('add', { items: [{ text: 'a', assignee: ' coder@laptop ', folder: '/w' }] })).toEqual({
    op: 'add',
    items: [{ text: 'a', assignee: 'coder@laptop', folder: '/w' }]
  })
  expect(parseTodoCall('edit', { items: [{ id: 'a', assignee: null, status: 'todo' }] })).toEqual({
    op: 'edit',
    items: [{ id: 'a', assignee: null, status: 'todo' }]
  })
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', status: 'done' }] })).toThrow('mark a card done with check')
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', status: 'To do' }] })).toThrow(
    'status must be one of new, todo, blocked, progress, review'
  )
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', folder: '/w' }] })).toThrow()
  expect(() => parseTodoCall('edit', { items: [{ id: 'a', assignee: 'two words' }] })).toThrow('assignee must be')
  expect(parseTodoWire({ op: 'edit', items: [{ id: 'a', assignee: 'x', folder: '/w', status: 'review' }] })).toEqual({
    op: 'edit',
    items: [{ id: 'a', assignee: 'x', folder: '/w', status: 'review' }]
  })
})

it('a side owner (a scheduled check) refuses every op and never reaches the service', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(seen))
  const turn = ipc.createTodoTurn({ ...owner(), side: true })
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const refusal = 'Not available in a scheduled check'
  await expect(client.run({ op: 'add', items: [{ text: 'x' }] })).rejects.toThrow(refusal)
  await expect(client.run({ op: 'check', ids: ['a'], done: true })).rejects.toThrow(refusal)
  await expect(client.run({ op: 'list' })).rejects.toThrow(refusal)
  expect(seen).toEqual([])
  // The refusal is the owner's, so a call the bridge could not parse is refused the same way.
  await expect(client.run({ op: 'watch' } as never)).rejects.toThrow(refusal)
  expect(seen).toEqual([])
})

it('parses a watch: name, prompt and HH:MM time, optional days and end, and refuses the rest', () => {
  expect(parseTodoCall('watch', { name: ' Release ', prompt: 'Check it', time: '09:30' })).toEqual({
    op: 'watch',
    name: 'Release',
    prompt: 'Check it',
    time: '09:30'
  })
  expect(parseTodoCall('watch', { name: 'a', prompt: 'b', time: '23:59', days: [1, 3], ends_in_days: 90 })).toEqual({
    op: 'watch',
    name: 'a',
    prompt: 'b',
    time: '23:59',
    days: [1, 3],
    endsInDays: 90
  })
  const ok = { name: 'a', prompt: 'b', time: '09:30' }
  for (const bad of [
    { ...ok, time: '25:00' },
    { ...ok, time: '9:30' },
    { ...ok, ends_in_days: 91 },
    { ...ok, ends_in_days: 0 },
    { ...ok, ends_in_days: 1.5 },
    { ...ok, days: [] },
    { ...ok, days: [7] },
    { ...ok, days: [1, 1] },
    { ...ok, days: [0, 1, 2, 3, 4, 5, 6, 0] },
    { ...ok, prompt: 'x'.repeat(4001) },
    { ...ok, prompt: '  ' },
    { ...ok, name: 'n'.repeat(101) },
    { ...ok, name: '' },
    { ...ok, chatId: 'other' },
    { name: 'a', prompt: 'b' }
  ])
    expect(() => parseTodoCall('watch', bad), JSON.stringify(bad)).toThrow()
  expect(parseTodoCall('watch', { ...ok, prompt: 'x'.repeat(4000) })).toMatchObject({ op: 'watch' })
  expect(parseTodoCall('list_watches', {})).toEqual({ op: 'list_watches' })
  expect(() => parseTodoCall('list_watches', { id: 'a' })).toThrow()
  expect(parseTodoCall('stop_watch', { id: 'w1' })).toEqual({ op: 'stop_watch', id: 'w1' })
  expect(() => parseTodoCall('stop_watch', {})).toThrow()
  expect(() => parseTodoCall('stop_watch', { id: 'w1', chatId: 'c' })).toThrow()
  expect(todoTools.map((t) => t.name)).toEqual(expect.arrayContaining(['watch', 'list_watches', 'stop_watch']))
})

it("the watch ops run as the turn's chat and agent, never one from the args, and the parsed call survives the wire", async () => {
  const seen: Seen[] = [],
    todoSeen: Seen[] = []
  const ipc = await fixture(fakeService(todoSeen), fakeWatches(seen))
  let speaker = 'ann'
  const turn = ipc.createTodoTurn({ chatId: 'c1', agent: () => speaker, turn: 't1', label: 'l' })
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const args = { name: 'Release', prompt: 'Check it', time: '09:30', days: [1], ends_in_days: 7 }
  expect(await client.run(parseTodoCall('watch', args))).toBe('ok watch')
  speaker = 'bob'
  expect(await client.run({ op: 'list_watches' })).toBe('ok list_watches')
  expect(await client.run({ op: 'stop_watch', id: 'w9' })).toBe('ok stop_watch')
  expect(seen).toEqual([
    {
      fn: 'watch',
      args: ['c1', 'ann', { op: 'watch', name: 'Release', prompt: 'Check it', time: '09:30', days: [1], endsInDays: 7 }]
    },
    { fn: 'list_watches', args: ['c1'] },
    { fn: 'stop_watch', args: ['c1', 'w9'] }
  ])
  // A chat or agent in the call is refused before the service.
  await expect(client.run({ op: 'watch', name: 'a', prompt: 'b', time: '09:30', chatId: 'other' } as never)).rejects.toThrow()
  await expect(client.run({ op: 'stop_watch', id: 'w1', agent: 'eve' } as never)).rejects.toThrow()
  expect(seen).toHaveLength(3)
  expect(todoSeen).toEqual([])
})

it('a side owner is refused the watch ops too', async () => {
  const seen: Seen[] = []
  const ipc = await fixture(fakeService(), fakeWatches(seen))
  const turn = ipc.createTodoTurn({ ...owner(), side: true })
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const refusal = 'Not available in a scheduled check'
  await expect(client.run({ op: 'watch', name: 'a', prompt: 'b', time: '09:30' })).rejects.toThrow(refusal)
  await expect(client.run({ op: 'list_watches' })).rejects.toThrow(refusal)
  await expect(client.run({ op: 'stop_watch', id: 'x' })).rejects.toThrow(refusal)
  await expect(client.run({ op: 'get_files', id: 'c1' })).rejects.toThrow(refusal)
  expect(seen).toEqual([])
})

it('parses get_files and returns inline images over IPC (including payloads past 1 MiB)', async () => {
  expect(parseTodoCall('get_files', { id: 'card-1' })).toEqual({ op: 'get_files', id: 'card-1' })
  expect(parseTodoCall('get_files', { id: 'card-1', file_id: 'f1' })).toEqual({ op: 'get_files', id: 'card-1', fileId: 'f1' })
  for (const bad of [{}, { id: '' }, { id: 'card-1', file_id: '' }, { id: 'card-1', chatId: 'other' }]) {
    expect(() => parseTodoCall('get_files', bad)).toThrow()
  }
  expect(todoTools.map((t) => t.name)).toContain('get_files')

  const big = 'A'.repeat(1_500_000)
  const seen: Seen[] = []
  const service = {
    ...(fakeService(seen) as Record<string, unknown>),
    agentGetFiles: async (...args: unknown[]) => {
      seen.push({ fn: 'get_files', args })
      return { text: 'Files on "Card":\n- [f1] shot.png', images: [{ mimeType: 'image/png', data: big }] }
    }
  } as never
  const ipc = await fixture(service)
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  const res = await client.runRich(parseTodoCall('get_files', { id: 'card-1', file_id: 'f1' }))
  expect(res).toEqual({
    text: 'Files on "Card":\n- [f1] shot.png',
    images: [{ mimeType: 'image/png', data: big }]
  })
  expect(seen).toEqual([{ fn: 'get_files', args: ['c1', 'card-1', 'f1'] }])
})

it('parses a remind: text and when, an optional card_id, and refuses the rest', () => {
  expect(parseTodoCall('remind', { text: ' Call Ali ', when: ' in   10m ' })).toEqual({ op: 'remind', text: 'Call Ali', when: 'in 10m' })
  expect(parseTodoCall('remind', { text: 'a', when: '5pm', card_id: 'k1' })).toEqual({ op: 'remind', text: 'a', when: '5pm', cardId: 'k1' })
  for (const bad of [
    {},
    { text: 'a' },
    { when: '5pm' },
    { text: ' ', when: '5pm' },
    { text: 'a', when: ' ' },
    { text: 'x'.repeat(301), when: '5pm' },
    { text: 'a', when: 'x'.repeat(101) },
    { text: 'a', when: '5pm', card_id: '' },
    { text: 'a', when: '5pm', chatId: 'c' }
  ])
    expect(() => parseTodoCall('remind', bad), JSON.stringify(bad)).toThrow()
  expect(todoTools.map((t) => t.name)).toContain('remind')
})

it("a remind runs as the turn's chat and agent, records the touch on the turn, and answers the set time", async () => {
  const seen: Seen[] = [],
    todoSeen: Seen[] = []
  const ipc = await fixture(fakeService(todoSeen), fakeWatches(), fakeReminders(seen))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  expect(await client.run(parseTodoCall('remind', { text: 'Call Ali', when: '5pm', card_id: 'k1' }))).toBe(
    'Reminder set for today at 17:00 (UTC): Call Ali.'
  )
  expect(seen).toEqual([{ fn: 'remind', args: ['c1', 'ann', { text: 'Call Ali', when: '5pm', cardId: 'k1' }] }])
  expect(todoSeen).toEqual([{ fn: 'note_reminder', args: ['t1', { text: 'Call Ali', at: 1_000 }] }])
  await expect(client.run({ op: 'remind', text: 'a', when: '5pm', chatId: 'other' } as never)).rejects.toThrow()
  expect(seen).toHaveLength(1)
})

it("a remind's parse error reaches the agent and records no touch", async () => {
  const todoSeen: Seen[] = []
  const ipc = await fixture(fakeService(todoSeen), fakeWatches(), fakeReminders([], new Error('That time has already passed')))
  const turn = ipc.createTodoTurn(owner())
  const client = await TodoIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_TODOS_CAPABILITY!)
  cleanups.push(() => client.close())
  await expect(client.run({ op: 'remind', text: 'a', when: '9am' })).rejects.toThrow('That time has already passed')
  expect(todoSeen).toEqual([])
})
