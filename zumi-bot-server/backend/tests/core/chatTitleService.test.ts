import { beforeEach, expect, test, vi } from 'vitest'
import type { ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { ChatTitleInput } from '../../src/core/chat/chatTitle'
import { ChatTitles, type ChatTitlesDeps } from '../../src/core/chat/chatTitleService'

let meta: ChatMeta
let items: ChatItem[]
let pushes: ChatPush[]
let on: boolean
let name: ReturnType<typeof vi.fn<(chatId: string, input: ChatTitleInput, signal: AbortSignal) => Promise<string | null>>>

beforeEach(() => {
  meta = {
    id: 'c1',
    agentName: 'helper',
    sessionId: null,
    cwd: '/w',
    title: 'can you look at why the login page keeps sending me back to…',
    titlePending: true,
    createdAt: 0,
    updatedAt: 5,
    inFlight: false
  }
  items = [
    { type: 'user', id: 'u1', text: 'can you look at why the login page keeps sending me back to the start', ts: 0 },
    { type: 'assistant', id: 'a1', text: 'The redirect checks a stale cookie.', ts: 0 }
  ]
  pushes = []
  on = true
  name = vi.fn(async () => 'Login redirect loop')
})

function service(): ChatTitles {
  const store: ChatTitlesDeps['store'] = {
    get: async (id) => (id === meta.id ? meta : null),
    loadItems: async () => items,
    // As ChatStore's: the patch is read against the meta as it is when the write runs.
    patchInPlace: async (id, fn) => {
      if (id !== meta.id) return null
      const patch = fn(meta)
      if (!patch) return null
      meta = { ...meta, ...patch }
      return meta
    }
  }
  return new ChatTitles({ store, push: (p) => pushes.push(p), enabled: async () => on, name })
}

test('names a chat on its first-message title once it has a reply, and pushes the meta', async () => {
  const s = service()
  await s.idle('c1')
  expect(name.mock.calls[0][1]).toEqual({
    messages: ['can you look at why the login page keeps sending me back to the start'],
    reply: 'The redirect checks a stale cookie.'
  })
  expect(meta.title).toBe('Login redirect loop')
  expect(meta.titlePending).toBeUndefined()
  expect(meta.updatedAt).toBe(5)
  expect(pushes).toEqual([{ chatId: 'c1', kind: 'meta', meta }])
  await s.idle('c1')
  expect(name).toHaveBeenCalledTimes(1)
})

test('leaves older chats, renamed chats and chats with no reply alone', async () => {
  meta.titlePending = undefined
  await service().idle('c1')
  meta.titlePending = true
  items = items.slice(0, 1)
  await service().idle('c1')
  expect(name).not.toHaveBeenCalled()
})

test('the Settings switch off stops the automatic title but not Rename with AI', async () => {
  on = false
  const s = service()
  await s.idle('c1')
  expect(name).not.toHaveBeenCalled()
  expect(meta.titlePending).toBe(true)
  expect((await s.rename('c1'))!.title).toBe('Login redirect loop')
})

test('skips chats answered away from the composer', async () => {
  meta.voice = true
  await service().idle('c1')
  expect(name).not.toHaveBeenCalled()
})

test('a failure keeps the placeholder and tries no more', async () => {
  name.mockResolvedValue(null)
  const s = service()
  await s.idle('c1')
  expect(meta.title).toMatch(/^can you look/)
  expect(meta.titlePending).toBeUndefined()
  await s.idle('c1')
  expect(name).toHaveBeenCalledTimes(1)
})

test('a rename by hand while the call is out wins', async () => {
  name.mockImplementation(async () => {
    meta = { ...meta, title: 'Mine', titlePending: undefined }
    return 'Login redirect loop'
  })
  await service().idle('c1')
  expect(meta.title).toBe('Mine')
  expect(pushes).toEqual([])
})

test('a second idle while the call is out makes no second call', async () => {
  let release!: (t: string) => void
  name.mockImplementation(() => new Promise((r) => (release = r)))
  const s = service()
  const first = s.idle('c1')
  await vi.waitFor(() => expect(name).toHaveBeenCalledTimes(1))
  await s.idle('c1')
  release('Login redirect loop')
  await first
  expect(name).toHaveBeenCalledTimes(1)
  expect(meta.title).toBe('Login redirect loop')
})

test('Rename with AI names any chat, even one renamed by hand, and aborts an automatic call', async () => {
  let autoSignal!: AbortSignal
  name.mockImplementationOnce((_id, _in, signal) => {
    autoSignal = signal
    return new Promise(() => {})
  })
  const s = service()
  void s.idle('c1')
  await vi.waitFor(() => expect(name).toHaveBeenCalledTimes(1))
  name.mockResolvedValueOnce('Stale cookie redirect')
  const saved = await s.rename('c1')
  expect(autoSignal.aborted).toBe(true)
  expect(saved!.title).toBe('Stale cookie redirect')
  expect(saved!.titlePending).toBeUndefined()
  expect(pushes.at(-1)).toEqual({ chatId: 'c1', kind: 'meta', meta: saved })
})

test('Rename with AI refuses an empty chat, a failed call and a stopped server', async () => {
  items = []
  await expect(service().rename('c1')).rejects.toThrow('Nothing to name yet')
  items = [{ type: 'user', id: 'u1', text: 'hi', ts: 0 }]
  name.mockResolvedValue(null)
  await expect(service().rename('c1')).rejects.toThrow('Could not name the chat')
  const s = service()
  s.close()
  await expect(s.rename('c1')).rejects.toThrow('stopping')
  await expect(service().rename('nope')).rejects.toThrow('Chat not found')
})

test('close aborts a call out and stores nothing', async () => {
  let signal!: AbortSignal
  name.mockImplementation((_id, _in, s) => {
    signal = s
    return new Promise((r) => s.addEventListener('abort', () => r(null)))
  })
  const s = service()
  const p = s.idle('c1')
  await vi.waitFor(() => expect(name).toHaveBeenCalledTimes(1))
  s.close()
  await p
  expect(signal.aborted).toBe(true)
  expect(meta.titlePending).toBe(true)
  expect(pushes).toEqual([])
})

test('private titles never send text while ordinary titles still do', async () => {
  meta.private = true
  items[0] = { type: 'user', id: 'u', text: 'private-unique-title', ts: 0 }
  const s = service()
  await s.idle('c1')
  expect(meta.title).toBe('private-unique-title')
  expect(meta.titlePending).toBeUndefined()
  expect(await s.rename('c1')).toBeNull()
  expect(JSON.stringify(name.mock.calls)).not.toContain('private-unique-title')
  meta.private = undefined
  meta.titlePending = true
  items[0] = { type: 'user', id: 'u', text: 'ordinary-unique-title', ts: 0 }
  await s.idle('c1')
  expect(JSON.stringify(name.mock.calls)).toContain('ordinary-unique-title')
})
