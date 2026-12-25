import { createPreviewsHandlers, type PreviewsHandlerDeps } from '../../src/rpc/handlers/previewsHandlers'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'
import { createNotifyHandlers, type NotifyHandlerDeps } from '../../src/rpc/handlers/notifyHandlers'
import { createTerminalConnHandlers, type TerminalConnDeps } from '../../src/rpc/handlers/terminalHandlers'
import {
  CHAT_ARG,
  EMBED_ALLOWED,
  EMBED_REFUSED,
  NO_CHAT_AREAS,
  NO_CHAT_METHODS,
  UNGUARDED_CHAT_REFS,
  guardEmbedChats,
  guardEmbedConn,
  type ChatArg
} from '../../src/rpc/embedGuard'

const EMBED = 'chat-embed'
const PLAIN = 'chat-plain'
const isEmbed = async (id: string): Promise<boolean> => id === EMBED

const handlerKeys = Object.keys(createHandlers({} as unknown as HandlerDeps))
const connKeys = [
  ...Object.keys(createPreviewsHandlers({} as unknown as PreviewsHandlerDeps)),
  ...Object.keys(createNotifyHandlers({} as unknown as NotifyHandlerDeps)),
  ...Object.keys(createTerminalConnHandlers({} as unknown as TerminalConnDeps))
]
const allKeys = [...handlerKeys, ...connKeys].sort()
const areaOf = (m: string): string => m.slice(0, m.indexOf(':'))

describe('the real methods all have an embed decision', () => {
  // A website visitor's chat is an ordinary stored chat tagged `meta.embed`. Every method that takes a chat id must either refuse
  // it or be on EMBED_ALLOWED; this fails the moment someone adds a method the guard has not been told about.
  it('puts every method in a no-chat area, CHAT_ARG, NO_CHAT_METHODS or UNGUARDED_CHAT_REFS', () => {
    const undecided = allKeys.filter(
      (m) => !NO_CHAT_AREAS.has(areaOf(m)) && !(m in CHAT_ARG) && !NO_CHAT_METHODS.has(m) && !(m in UNGUARDED_CHAT_REFS)
    )
    expect(undecided, 'decide each in src/rpc/embedGuard.ts: guard it (CHAT_ARG) or say it takes no chat').toEqual([])
  })

  it('names only real methods, in one list each', () => {
    const real = new Set(allKeys)
    const named = [...Object.keys(CHAT_ARG), ...NO_CHAT_METHODS, ...Object.keys(UNGUARDED_CHAT_REFS)]
    expect(named.filter((m) => !real.has(m))).toEqual([])
    expect(new Set(named).size).toBe(named.length)
    expect([...EMBED_ALLOWED].filter((m) => !(m in CHAT_ARG))).toEqual([])
    expect([...NO_CHAT_AREAS].filter((a) => !allKeys.some((m) => areaOf(m) === a))).toEqual([])
    // An area cannot be both: its methods would be decided twice.
    expect(Object.keys(CHAT_ARG).filter((m) => NO_CHAT_AREAS.has(areaOf(m)))).toEqual([])
  })

  // The same names found another way: the handler sources. A method whose code mentions a chat id (`chatId`, a room's or group's id)
  // must have been looked at. A chat id kept under another name (`id`) is not seen here; the areas list above is the net for those.
  it('has looked at every handler whose source reads a chat id', () => {
    const dir = join(__dirname, '../../src/rpc/handlers')
    const mentioning: string[] = []
    // guestHandlers.ts is the guest hub's own table (an invite's holder, never the owner's hub this guard wraps).
    for (const f of readdirSync(dir).filter((x) => /Handlers\.ts$/.test(x) && x !== 'guestHandlers.ts')) {
      const src = readFileSync(join(dir, f), 'utf8')
      const starts = [...src.matchAll(/^\s*'([a-zA-Z]+:[a-zA-Z]+)':/gm)]
      starts.forEach((m, i) => {
        const body = src.slice(m.index, starts[i + 1]?.index ?? src.length)
        if (/\b(chatId|roomId|groupId|chatKey)\b/.test(body)) mentioning.push(m[1])
      })
    }
    const unseen = mentioning.filter((m) => !(m in CHAT_ARG) && !NO_CHAT_METHODS.has(m) && !(m in UNGUARDED_CHAT_REFS))
    expect(unseen).toEqual([])
    // And the scan did find the methods it should: a regex that quietly matched nothing would pass the check above.
    expect(mentioning.length).toBeGreaterThan(40)
    expect(mentioning).toContain('chats:send')
  })
})

describe('the allow list', () => {
  it('is exactly what the owner may do in a visitor chat', () => {
    expect([...EMBED_ALLOWED].sort()).toEqual([
      'chats:archive',
      'chats:handBack',
      'chats:items',
      'chats:markUnread',
      'chats:remove',
      'chats:rename',
      'chats:setMuted',
      'chats:stop',
      'notify:presence'
    ])
  })

  it('leaves chats:send off it: on a website chat it is the owner reply, never the agent send', () => {
    expect(EMBED_ALLOWED.has('chats:send')).toBe(false)
  })
})

/** Args that put `id` where the method keeps its chat id. */
function argsFor(at: ChatArg, id: string): unknown[] {
  const args: unknown[] = ['x', 'x', 'x']
  args[at.arg] =
    at.prop === undefined
      ? id
      : at.prop === 'scope.chatId'
        ? { scope: { kind: 'chat', chatId: id } }
        : { [at.prop]: id, text: 't', title: 't' }
  return args
}

describe('guardEmbedChats', () => {
  const methods = Object.keys(CHAT_ARG).filter((m) => handlerKeys.includes(m))
  const spies = Object.fromEntries(methods.map((m) => [m, vi.fn(async () => `ran ${m}`)]))
  const guarded = guardEmbedChats(spies, isEmbed)

  it.each(methods.filter((m) => !EMBED_ALLOWED.has(m)))('%s refuses a website chat and never runs', async (m) => {
    spies[m].mockClear()
    await expect(guarded[m](...argsFor(CHAT_ARG[m], EMBED))).rejects.toThrow(EMBED_REFUSED)
    expect(spies[m]).not.toHaveBeenCalled()
  })

  it.each(methods)('%s passes a plain chat through unchanged', async (m) => {
    spies[m].mockClear()
    const args = argsFor(CHAT_ARG[m], PLAIN)
    await expect(guarded[m](...args)).resolves.toBe(`ran ${m}`)
    expect(spies[m]).toHaveBeenCalledWith(...args)
  })

  it.each(methods.filter((m) => EMBED_ALLOWED.has(m)))('%s is allowed on a website chat', async (m) => {
    spies[m].mockClear()
    await expect(guarded[m](...argsFor(CHAT_ARG[m], EMBED))).resolves.toBe(`ran ${m}`)
  })

  it('lets an unknown chat id through, so the handler errors as it does today', async () => {
    const send = vi.fn(async () => 'ran')
    const g = guardEmbedChats({ 'chats:send': send }, isEmbed)
    await expect(g['chats:send']('nope', 'hi')).resolves.toBe('ran')
    expect(send).toHaveBeenCalledWith('nope', 'hi')
  })

  it('lets a malformed chat id through for the handler to refuse', async () => {
    const send = vi.fn(async () => 'ran')
    const g = guardEmbedChats({ 'chats:send': send, 'miniapps:pin': send }, isEmbed)
    await expect(g['chats:send'](42)).resolves.toBe('ran')
    await expect(g['chats:send']()).resolves.toBe('ran')
    await expect(g['miniapps:pin'](null)).resolves.toBe('ran')
    await expect(g['miniapps:pin']({ chatId: 7 })).resolves.toBe('ran')
  })

  it('refuses when the store cannot say, rather than let the call through', async () => {
    const send = vi.fn(async () => 'ran')
    const g = guardEmbedChats({ 'chats:send': send }, async () => {
      throw new Error('store down')
    })
    await expect(g['chats:send']('c')).rejects.toThrow('store down')
    expect(send).not.toHaveBeenCalled()
  })

  it('leaves a method with no chat id untouched', () => {
    const list = vi.fn(async () => [])
    expect(guardEmbedChats({ 'chats:list': list }, isEmbed)['chats:list']).toBe(list)
  })

  it('finds the chat id where each shape keeps it', async () => {
    const run = vi.fn(async () => 'ran')
    const g = guardEmbedChats({ 'todos:add': run, 'miniapps:readFile': run, 'miniapps:update': run }, isEmbed)
    await expect(g['todos:add']('text', EMBED)).rejects.toThrow(EMBED_REFUSED) // second argument
    await expect(g['todos:add']('text', null)).resolves.toBe('ran') // no source chat
    await expect(g['miniapps:readFile']({ chatId: EMBED, path: 'a' })).rejects.toThrow(EMBED_REFUSED) // inside an object
    await expect(g['miniapps:readFile']({ appId: 'a', path: 'a' })).resolves.toBe('ran')
    await expect(g['miniapps:update']('app', { chatId: EMBED })).rejects.toThrow(EMBED_REFUSED) // inside the second argument
  })
})

describe('chats:send on a website chat with the owner jump-in', () => {
  const agentSend = vi.fn(async () => 'agent send')
  const ownerSend = vi.fn(async () => undefined)
  const g = guardEmbedChats({ 'chats:send': agentSend }, isEmbed, { ownerSend })

  it('becomes the owner reply: plain text goes to ownerSend, the agent send never runs', async () => {
    await expect(g['chats:send'](EMBED, 'hello from a person')).resolves.toBe('sent')
    expect(ownerSend).toHaveBeenCalledWith(EMBED, 'hello from a person')
    // The composer's usual extra arguments, all empty.
    await expect(g['chats:send'](EMBED, 'again', [], undefined, 'mid', undefined, undefined, undefined)).resolves.toBe('sent')
    await expect(g['chats:send'](EMBED, 'null forms', null, null, null, null, true, null)).resolves.toBe('sent')
    expect(agentSend).not.toHaveBeenCalled()
  })

  it.each([
    ['an attachment', ['hello', ['file-1']]],
    ['a quoted reply', ['hello', [], 'item-1']],
    ['a command', ['hello', [], undefined, 'mid', { agent: 'helper', name: 'x' }]],
    ['a picked element', ['hello', [], undefined, 'mid', undefined, undefined, [{ id: 'p', role: 'target' }]]]
  ])('refuses %s, so nothing is dropped quietly', async (_what, args) => {
    ownerSend.mockClear()
    await expect(g['chats:send'](EMBED, ...(args as unknown[]))).rejects.toThrow(EMBED_REFUSED)
    expect(ownerSend).not.toHaveBeenCalled()
  })

  it('rejects a send with no text', async () => {
    await expect(g['chats:send'](EMBED)).rejects.toThrow(/text/)
  })

  it('still sends to the agent in a plain chat, and refuses every other method of a website chat', async () => {
    await expect(g['chats:send'](PLAIN, 'hi')).resolves.toBe('agent send')
    const other = guardEmbedChats({ 'chats:edit': agentSend }, isEmbed, { ownerSend })
    await expect(other['chats:edit'](EMBED, 'i', 't')).rejects.toThrow(EMBED_REFUSED)
  })

  it('lets a failure of the owner reply (too long, empty) reach the owner', async () => {
    ownerSend.mockRejectedValueOnce(new Error('Keep it to 2000 characters or fewer'))
    await expect(g['chats:send'](EMBED, 'x')).rejects.toThrow('2000')
  })
})

describe('guardEmbedConn', () => {
  const conn = { id: 'c1', sessionKey: 'k' }

  it('refuses the shells of a website chat and passes a plain chat', async () => {
    const open = vi.fn(async () => 'ran')
    const g = guardEmbedConn({ 'terminal:open': open, 'terminal:run': open, 'terminal:counts': open }, isEmbed)
    await expect(g['terminal:open'](conn, EMBED, 80, 24)).rejects.toThrow(EMBED_REFUSED)
    await expect(g['terminal:run'](conn, EMBED, 'm', 'ls', 80, 24)).rejects.toThrow(EMBED_REFUSED)
    expect(open).not.toHaveBeenCalled()
    await expect(g['terminal:open'](conn, PLAIN, 80, 24)).resolves.toBe('ran')
    expect(open).toHaveBeenCalledWith(conn, PLAIN, 80, 24)
  })

  it('lets the owner open a website chat (presence: reading it)', async () => {
    const presence = vi.fn(async () => 'ran')
    const g = guardEmbedConn({ 'notify:presence': presence }, isEmbed)
    await expect(g['notify:presence'](conn, 'device', EMBED, true, 0, 0, false)).resolves.toBe('ran')
  })

  it('guards every connection method CHAT_ARG names', () => {
    const named = Object.keys(CHAT_ARG).filter((m) => connKeys.includes(m))
    expect(named.sort()).toEqual(['notify:presence', 'terminal:open', 'terminal:run'])
  })
})
