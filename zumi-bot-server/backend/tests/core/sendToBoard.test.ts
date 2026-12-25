import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { queuedCards } from '@zumibot/shared/nightShift'
import { statusOf } from '@zumibot/shared/todos'
import type { AgentSummary } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ChatStore } from '../../src/core/store/chatStore'
import { TaskCards } from '../../src/core/todos/taskCards'
import { TodoService } from '../../src/core/todos/todoService'
import { createTodosHandlers } from '../../src/rpc/handlers/todosHandlers'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  name,
  description: '',
  color: 'blue',
  icon: null,
  builtIn: false,
  filePath: `/agents/${name}.md`,
  error: null,
  ...extra
})

describe('Send to Board / Night Shift (todos:create)', () => {
  let dir = ''
  let workDir = ''
  let store: ChatStore
  let todos: TodoService
  let cards: TaskCards
  let remembered: [string, string][] = []
  let addedEvents: { chatId: string; ids: string[] }[] = []

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-send-board-'))
    workDir = join(dir, 'repo')
    await fs.mkdir(workDir)
    store = new ChatStore(dir)
    remembered = []
    addedEvents = []
    let seq = 0
    todos = new TodoService({
      store,
      now: () => 1_000,
      newId: () => `card-${++seq}`,
      onChanged: () => {},
      onAdded: (chatId, items) => addedEvents.push({ chatId, ids: items.map((i) => i.id) })
    })
    cards = new TaskCards({
      store,
      todos,
      files: {
        pathOf: () => '',
        stagePath: async () => ({ ok: true, attachment: { id: 'f1', name: 'a', mime: 'text/plain', size: 1, kind: 'file' } })
      },
      submit: async () => {},
      running: () => false,
      stop: () => {},
      agents: async () => [
        agent('Builder'),
        agent(ZUMI_BOT_NAME),
        agent('Broken', { error: 'bad frontmatter' }),
        agent('Remote', { provider: 'ag-ui' })
      ],
      isFolder: async (p) => p === workDir,
      isolatedTop: async () => null,
      place: async (_a, cwd) => ({ cwd }),
      rememberFolder: async (a, cwd) => {
        remembered.push([a, cwd])
      },
      push: () => {},
      now: () => 1_000
    })
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('creates a card linked to chatId and itemId, ready for Night Shift when priority + agent + folder are set', async () => {
    const chat = await store.create('Builder', workDir)
    const item = await cards.create({
      text: 'Refactor auth middleware',
      description: 'Split token parsing from session lookup.',
      chatId: chat.id,
      itemId: 'msg-42',
      assignee: 'Builder',
      folder: workDir,
      priority: 'high'
    })

    expect(item.id).toBe('card-1')
    expect(statusOf(item)).toBe('new')
    expect(item.text).toBe('Refactor auth middleware')
    expect(item.description).toBe('Split token parsing from session lookup.')
    expect(item.assignee).toBe('Builder')
    expect(item.folder).toBe(workDir)
    expect(item.priority).toBe('high')
    expect(item.from.chatId).toBe(chat.id)
    expect(item.from.itemId).toBe('msg-42')
    expect(remembered).toEqual([['Builder', workDir]])
    expect(addedEvents).toEqual([{ chatId: chat.id, ids: ['card-1'] }])

    const board = await todos.board()
    const queue = queuedCards(board.open, { inShift: new Set(), tripped: new Set(), givable: new Set(['Builder']) })
    expect(queue.map((c) => c.id)).toEqual(['card-1'])
  })

  it('validates agent, bridges capability, folder, and chat existence', async () => {
    const chat = await store.create('Builder', workDir)
    await expect(cards.create({ text: 'Task', assignee: 'Ghost', folder: workDir })).rejects.toThrow('No agent named Ghost')
    await expect(cards.create({ text: 'Task', assignee: ZUMI_BOT_NAME, folder: workDir })).rejects.toThrow('Zumi Bot cannot take')
    await expect(cards.create({ text: 'Task', assignee: 'Broken', folder: workDir })).rejects.toThrow('cannot load')
    await expect(cards.create({ text: 'Task', assignee: 'Remote', folder: workDir })).rejects.toThrow()
    await expect(cards.create({ text: 'Task', assignee: 'Builder', folder: null })).rejects.toThrow('Pick the folder')
    await expect(cards.create({ text: 'Task', assignee: 'Builder', folder: '/nope' })).rejects.toThrow('Folder not found')
    await expect(cards.create({ text: 'Task', chatId: 'missing-chat' })).rejects.toThrow('Chat not found')

    // An unassigned card keeps its folder for whoever takes it later, and links back to the chat.
    const plain = await cards.create({ text: 'Idea for later', chatId: chat.id, itemId: 'msg-7', assignee: null, folder: workDir })
    expect(plain.assignee).toBeUndefined()
    expect(plain.folder).toBe(workDir)
    await expect(cards.create({ text: 'Task', folder: '/nope' })).rejects.toThrow('Folder not found')
    expect(plain.from.itemId).toBe('msg-7')
  })

  it('RPC handler validates input shape and rejects unknown keys or invalid priority', async () => {
    const handlers = createTodosHandlers({ todos }, { taskCards: cards, commentAsks: { ask: vi.fn() } as never, attemptSets: {} as never })
    const call = handlers['todos:create']!
    expect(() => call('not-an-object')).toThrow('input must be an object')
    expect(() => call({ text: 'Ok', extra: 1 })).toThrow('unknown key')
    expect(() => call({ text: 'Ok', priority: 'bogus' })).toThrow('Unknown priority')
    const created = await call({ text: 'Via RPC', description: 'Notes', assignee: 'user', priority: 'low' })
    expect(created).toMatchObject({ text: 'Via RPC', description: 'Notes', assignee: 'user', priority: 'low' })
  })
})
