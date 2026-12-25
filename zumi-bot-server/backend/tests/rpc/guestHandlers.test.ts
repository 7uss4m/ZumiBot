import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GUEST_CHATS_MAX, type Invite, type InviteCreate } from '@zumibot/shared/invite'
import { PLAN_TOOL } from '@zumibot/shared/plans'
import { QUESTION_TOOL } from '@zumibot/shared/questions'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { InviteService } from '../../src/core/invites/inviteService'
import { InviteStore } from '../../src/core/invites/inviteStore'
import { createItemsFeed } from '../../src/rpc/itemsFeed'
import { sendGuestText } from '../../src/rpc/handlers/chatsHandlers'
import { createGuestHandlers, type GuestHandlerDeps } from '../../src/rpc/handlers/guestHandlers'
import type { ConnHandlers } from '../../src/rpc/hub'

let dir: string
let store: InviteStore
let metas: Record<string, ChatMeta>
let items: Record<string, ChatItem[]>
let d: GuestHandlerDeps
let h: ConnHandlers

const meta = (id: string, over: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id, agentName: 'coder', title: `Title ${id}`, inFlight: false, updatedAt: 1, createdAt: 1, ...over }) as ChatMeta

const chatScope = (chatId = 'c1', over: Partial<InviteCreate> = {}): InviteCreate => ({
  scope: { kind: 'chat', chatId },
  guestName: 'Sam',
  ttl: '1d',
  spendCapUsd: null,
  allowPlans: false,
  ...over
})
const agentScope = (over: Partial<InviteCreate> = {}): InviteCreate => ({
  ...chatScope(),
  scope: { kind: 'agent', agent: 'coder' },
  ...over
})

async function invite(c: InviteCreate): Promise<Invite> {
  return (await store.create({ ...c, expiresAt: Date.now() + 86_400_000 })).invite
}
const conn = (inv: Invite) => ({ id: 'conn-1', sessionKey: inv.id })
const call = (inv: Invite, method: string, ...args: unknown[]) => h[method](conn(inv), ...args)

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-guesth-'))
  store = new InviteStore(dir)
  metas = {
    c1: meta('c1'),
    c2: meta('c2'),
    mine1: meta('mine1', { invite: 'x' }),
    mine2: meta('mine2', { invite: 'x' })
  }
  items = {}
  const invites = new InviteService({
    store,
    mode: 'vps',
    chatTitle: async (id) => metas[id]?.title ?? null,
    agentExists: (n) => n === 'coder',
    closeGuest: () => {},
    stopChat: async () => {},
    chatsOf: async () => [],
    chatMeta: async (id) => metas[id] ?? null
  })
  d = {
    invites,
    store,
    feed: createItemsFeed(),
    chat: vi.fn(async (id: string) => metas[id] ?? null),
    loadItems: vi.fn(async (id: string) => items[id] ?? []),
    listChats: vi.fn(async () => Object.values(metas)),
    createChat: vi.fn(async (agent: string, inviteId: string) => {
      const m = meta(`new-${Object.keys(metas).length}`, { agentName: agent, invite: inviteId })
      metas[m.id] = m
      return m
    }),
    sendGuestText: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    answerQuestions: vi.fn(async () => {}),
    answerPlan: vi.fn(async () => {})
  }
  h = createGuestHandlers(d)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('guest handlers: the allowlist', () => {
  it('exposes exactly the guest methods', () => {
    expect(Object.keys(h).sort()).toEqual([
      'guest:answerPlan',
      'guest:answerQuestions',
      'guest:chats',
      'guest:items',
      'guest:me',
      'guest:newChat',
      'guest:send',
      'guest:stop'
    ])
  })

  it('every method refuses a dead invite', async () => {
    const inv = await invite(chatScope())
    await store.revoke(inv.id)
    for (const [m, args] of [
      ['guest:me', []],
      ['guest:chats', []],
      ['guest:newChat', []],
      ['guest:items', ['c1']],
      ['guest:send', ['c1', 'hi']],
      ['guest:stop', ['c1']],
      ['guest:answerQuestions', ['c1', 'r1', null]],
      ['guest:answerPlan', ['c1', 'r1', true]]
    ] as const) {
      await expect(call(inv, m, ...args)).rejects.toThrow('This invite has ended')
    }
    expect(d.sendGuestText).not.toHaveBeenCalled()
  })

  it('an unknown invite id (a connection with no invite) is also ended', async () => {
    await expect(h['guest:me']({ id: 'c', sessionKey: 'nope' })).rejects.toThrow('This invite has ended')
  })

  it('every chat method answers Not found, the same text, for a chat outside the scope and for a missing one', async () => {
    const chatInv = await invite(chatScope('c1'))
    const agentInv = await invite(agentScope())
    for (const inv of [chatInv, agentInv]) {
      for (const id of ['c2', 'mine1', 'ghost']) {
        for (const [m, args] of [
          ['guest:items', [id]],
          ['guest:send', [id, 'hi']],
          ['guest:stop', [id]],
          ['guest:answerQuestions', [id, 'r1', null]],
          ['guest:answerPlan', [id, 'r1', true]]
        ] as const) {
          // A chat that belongs to another invite (mine1) or the owner (c2) is out of an agent invite's scope too.
          await expect(call(inv, m, ...args), `${inv.scope.kind} ${m} ${id}`).rejects.toThrow(/^Not found$/)
        }
      }
    }
    expect(d.sendGuestText).not.toHaveBeenCalled()
    expect(d.stop).not.toHaveBeenCalled()
    expect(d.answerQuestions).not.toHaveBeenCalled()
    expect(d.answerPlan).not.toHaveBeenCalled()
  })

  it('an agent invite reaches only the chats it started', async () => {
    const inv = await invite(agentScope())
    metas.own = meta('own', { invite: inv.id })
    await call(inv, 'guest:send', 'own', 'hi')
    expect(d.sendGuestText).toHaveBeenCalledWith('own', 'hi', { name: 'Sam', invite: inv.id })
    await expect(call(inv, 'guest:send', 'c1', 'hi')).rejects.toThrow('Not found')
  })
})

describe('guest:me and guest:chats', () => {
  it('me returns only the GuestMe fields', async () => {
    const inv = await invite(chatScope('c1', { allowPlans: true }))
    const me = (await call(inv, 'guest:me')) as Record<string, unknown>
    expect(Object.keys(me).sort()).toEqual(['allowPlans', 'expiresAt', 'guestName', 'scope', 'title'])
    expect(me).toEqual({ guestName: 'Sam', scope: 'chat', title: 'Title c1', expiresAt: inv.expiresAt, allowPlans: true })
  })

  it('me for an agent invite titles it with the agent', async () => {
    const inv = await invite(agentScope())
    expect(await call(inv, 'guest:me')).toMatchObject({ scope: 'agent', title: 'coder' })
  })

  it('chats of a chat invite is the one chat, with GuestChat fields only', async () => {
    metas.c1 = meta('c1', { inFlight: true, pause: 'paused', updatedAt: 7, cwd: '/home/owner/secret' } as Partial<ChatMeta>)
    const inv = await invite(chatScope('c1'))
    expect(await call(inv, 'guest:chats')).toEqual([{ id: 'c1', title: 'Title c1', running: true, paused: true, updatedAt: 7 }])
  })

  it('chats of an agent invite are the chats it started, newest first, and never the owner or other invites', async () => {
    const inv = await invite(agentScope())
    metas.a = meta('a', { invite: inv.id, updatedAt: 5 })
    metas.b = meta('b', { invite: inv.id, updatedAt: 9 })
    const out = (await call(inv, 'guest:chats')) as { id: string }[]
    expect(out.map((c) => c.id)).toEqual(['b', 'a'])
  })
})

describe('guest:newChat', () => {
  it('is not allowed on a chat invite', async () => {
    const inv = await invite(chatScope())
    await expect(call(inv, 'guest:newChat')).rejects.toThrow('Not allowed')
    expect(d.createChat).not.toHaveBeenCalled()
  })

  it('creates a chat with the invite agent and id, and returns a GuestChat', async () => {
    const inv = await invite(agentScope())
    const chat = (await call(inv, 'guest:newChat')) as Record<string, unknown>
    expect(d.createChat).toHaveBeenCalledWith('coder', inv.id)
    expect(Object.keys(chat).sort()).toEqual(['id', 'paused', 'running', 'title', 'updatedAt'])
  })

  it('refuses once the invite is over its spend cap, like a send', async () => {
    const inv = await invite(agentScope({ spendCapUsd: 1 }))
    await store.addSpend(inv.id, 1)
    await expect(call(inv, 'guest:newChat')).rejects.toThrow('This invite reached its spend cap')
    expect(d.createChat).not.toHaveBeenCalled()
  })

  it('refuses the 21st chat', async () => {
    const inv = await invite(agentScope())
    for (let i = 0; i < GUEST_CHATS_MAX; i++) metas[`g${i}`] = meta(`g${i}`, { invite: inv.id })
    await expect(call(inv, 'guest:newChat')).rejects.toThrow(`This invite can start at most ${GUEST_CHATS_MAX} chats`)
    expect(d.createChat).not.toHaveBeenCalled()
  })

  it('two at once cannot both take the last place', async () => {
    const inv = await invite(agentScope())
    for (let i = 0; i < GUEST_CHATS_MAX - 1; i++) metas[`g${i}`] = meta(`g${i}`, { invite: inv.id })
    const results = await Promise.allSettled([call(inv, 'guest:newChat'), call(inv, 'guest:newChat')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(d.createChat).toHaveBeenCalledTimes(1)
  })
})

describe('guest:send', () => {
  it('passes text unchanged and nothing else, a command or /todo included', async () => {
    const inv = await invite(chatScope())
    for (const text of ['/compact', '/todo buy milk', '  hi there  ']) {
      await call(inv, 'guest:send', 'c1', text)
      expect(d.sendGuestText).toHaveBeenLastCalledWith('c1', text, { name: 'Sam', invite: inv.id })
      expect(vi.mocked(d.sendGuestText).mock.lastCall).toHaveLength(3)
    }
  })

  it('ignores extra arguments a guest adds (attachments, steer, reply, picks)', async () => {
    const inv = await invite(chatScope())
    await call(inv, 'guest:send', 'c1', 'hi', ['att1'], 'reply-id', 'm1', { agent: 'x', name: 'y' }, true, ['pick'])
    expect(vi.mocked(d.sendGuestText).mock.lastCall).toEqual(['c1', 'hi', { name: 'Sam', invite: inv.id }])
  })

  it('refuses empty, whitespace-only, over-long and non-string text', async () => {
    const inv = await invite(chatScope())
    await expect(call(inv, 'guest:send', 'c1', '')).rejects.toThrow('text must not be empty')
    await expect(call(inv, 'guest:send', 'c1', '  \n ')).rejects.toThrow('text must not be empty')
    await expect(call(inv, 'guest:send', 'c1', 'x'.repeat(20_001))).rejects.toThrow('text is too long')
    await expect(call(inv, 'guest:send', 'c1', 5)).rejects.toThrow(TypeError)
    await call(inv, 'guest:send', 'c1', 'x'.repeat(20_000))
    expect(d.sendGuestText).toHaveBeenCalledTimes(1)
  })

  it('refuses once the invite is over its spend cap', async () => {
    const inv = await invite(chatScope('c1', { spendCapUsd: 1 }))
    await call(inv, 'guest:send', 'c1', 'hi')
    await store.addSpend(inv.id, 1)
    await expect(call(inv, 'guest:send', 'c1', 'hi')).rejects.toThrow('This invite reached its spend cap')
    expect(d.sendGuestText).toHaveBeenCalledTimes(1)
  })

  it('refuses while the owner has paused the chat, whatever the invite', async () => {
    const inv = await invite(chatScope('c1'))
    metas.c1 = meta('c1', { pause: 'paused' })
    await expect(call(inv, 'guest:send', 'c1', 'hi')).rejects.toThrow('The owner paused this chat')
    metas.c1 = meta('c1', { pause: 'pausing' })
    await expect(call(inv, 'guest:send', 'c1', 'hi')).rejects.toThrow('The owner paused this chat')
    expect(d.sendGuestText).not.toHaveBeenCalled()
    metas.c1 = meta('c1')
    await call(inv, 'guest:send', 'c1', 'hi')
    expect(d.sendGuestText).toHaveBeenCalledTimes(1)
  })

  it('a spend cap that cannot count for the chat agent refuses the send; an uncapped invite is not asked', async () => {
    const asked: string[] = []
    d.capRefusal = async (chat) => (asked.push(chat.agentName), 'coder runs on ACP, so a spend cap cannot hold for it.')
    h = createGuestHandlers(d)
    const capped = await invite(chatScope('c1', { spendCapUsd: 2 }))
    await expect(call(capped, 'guest:send', 'c1', 'hi')).rejects.toThrow('spend cap cannot hold')
    expect(d.sendGuestText).not.toHaveBeenCalled()
    const open = await invite(chatScope('c2'))
    await call(open, 'guest:send', 'c2', 'hi')
    expect(asked).toEqual(['coder'])
    const agentCapped = await invite(agentScope({ spendCapUsd: 2 }))
    await expect(call(agentCapped, 'guest:newChat')).rejects.toThrow('spend cap cannot hold')
  })

  it('refuses at send time while the agent runs tools without asking, and goes on once the owner switches modes', async () => {
    let turbo: string | null = 'This agent runs tools without asking, so guests cannot use it'
    d.turboRefusal = async () => turbo
    h = createGuestHandlers(d)
    const inv = await invite(chatScope('c1'))
    await expect(call(inv, 'guest:send', 'c1', 'hi')).rejects.toThrow('This agent runs tools without asking, so guests cannot use it')
    expect(d.sendGuestText).not.toHaveBeenCalled()
    turbo = null
    await call(inv, 'guest:send', 'c1', 'hi')
    expect(d.sendGuestText).toHaveBeenCalledTimes(1)
  })

  it('refuses a new chat with such an agent too', async () => {
    d.turboRefusal = async (chat) => (chat.agentName === 'coder' ? 'This agent runs tools without asking, so guests cannot use it' : null)
    h = createGuestHandlers(d)
    const inv = await invite(agentScope())
    await expect(call(inv, 'guest:newChat')).rejects.toThrow('guests cannot use it')
    expect(d.createChat).not.toHaveBeenCalled()
  })

  it('a chat covered by two invites is refused when either is over its cap', async () => {
    const a = await invite(chatScope('c1'))
    const b = await invite(chatScope('c1', { spendCapUsd: 1 }))
    await store.addSpend(b.id, 2)
    await expect(call(a, 'guest:send', 'c1', 'hi')).rejects.toThrow('This invite reached its spend cap')
    expect(d.sendGuestText).not.toHaveBeenCalled()
  })
})

describe('guest:stop', () => {
  it('stops the chat in scope', async () => {
    const inv = await invite(chatScope())
    await call(inv, 'guest:stop', 'c1')
    expect(d.stop).toHaveBeenCalledWith('c1')
  })
})

describe('guest:items', () => {
  const secret: ChatItem = {
    type: 'tool',
    id: 't1',
    name: 'Bash',
    input: { command: 'cat /etc/super-secret-input' },
    result: 'SUPER_SECRET_TOOL_OUTPUT',
    isError: false,
    blocked: false,
    ts: 3
  }
  const fixture = (): ChatItem[] => [
    { type: 'user', id: 'u1', text: 'hello', ts: 1, guest: { name: 'Sam', invite: 'inv-secret-id' } },
    { type: 'thinking', id: 'th1', text: 'private thoughts', ts: 2, agent: 'coder' } as ChatItem,
    secret,
    { type: 'user', id: 'u2', text: 'owner todo', ts: 4, todo: true },
    { type: 'assistant', id: 'a1', text: 'hi Sam', ts: 5 }
  ]

  it('returns only what forGuest lets through, with no tool input or result and no invite id', async () => {
    items.c1 = fixture()
    const inv = await invite(chatScope())
    const page = (await call(inv, 'guest:items', 'c1')) as { items: ChatItem[] }
    expect(page.items.map((i) => i.id)).toEqual(['u1', 't1', 'a1'])
    const json = JSON.stringify(page)
    for (const leak of ['super-secret-input', 'SUPER_SECRET_TOOL_OUTPUT', 'private thoughts', 'inv-secret-id', 'owner todo']) {
      expect(json).not.toContain(leak)
    }
    expect(page.items[0]).toMatchObject({ guest: { name: 'Sam' } })
  })

  it('pages through the guests own feed: before and until narrow it, and a later push builds on the same list', async () => {
    const many: ChatItem[] = Array.from({ length: 120 }, (_, i) => ({ type: 'assistant', id: `m${i}`, text: `t${i}`, ts: i }))
    items.c1 = many
    const inv = await invite(chatScope())
    const latest = (await call(inv, 'guest:items', 'c1')) as { items: ChatItem[]; start: number }
    expect(latest.items.at(-1)?.id).toBe('m119')
    expect(latest.start).toBeGreaterThan(0)
    const older = (await call(inv, 'guest:items', 'c1', latest.items[0].id)) as { items: ChatItem[] }
    expect(older.items.at(-1)?.id).toBe(`m${latest.start - 1}`)
    const jumped = (await call(inv, 'guest:items', 'c1', null, 'm0')) as { items: ChatItem[] }
    expect(jumped.items[0].id).toBe('m0')
  })

  it('loads the chat once per held list (the feed keeps it), through the filtered loader', async () => {
    items.c1 = fixture()
    const inv = await invite(chatScope())
    await call(inv, 'guest:items', 'c1')
    await call(inv, 'guest:items', 'c1')
    expect(d.loadItems).toHaveBeenCalledTimes(1)
    expect(d.feed.peek('c1')?.map((i) => i.id)).toEqual(['u1', 't1', 'a1'])
  })
})

describe('guest:answerQuestions and guest:answerPlan', () => {
  const card = (toolName: string, id: string, input: unknown, agent?: string): ChatItem => ({
    type: 'approval',
    id,
    toolUseId: 'tu1',
    toolName,
    input,
    description: null,
    reason: null,
    status: 'pending',
    ts: 1,
    ...(agent ? { agent } : {})
  })
  const question = (agent?: string) => card(QUESTION_TOOL, 'q1', { questions: [] }, agent)
  const plan = (agent?: string) => card(PLAN_TOOL, 'p1', { plan: 'do it' }, agent)
  const bash = () => card('Bash', 'b1', { command: 'rm -rf /' })

  it('answers a question card, passing the card agent so a room picks the right turn', async () => {
    items.c1 = [question('reviewer')]
    const inv = await invite(chatScope())
    await call(inv, 'guest:answerQuestions', 'c1', 'q1', { Which: 'A' })
    expect(d.answerQuestions).toHaveBeenCalledWith('c1', 'q1', { Which: 'A' }, 'reviewer')
  })

  it('answers only the pending card: an answered one, or a pending twin of another turn, is told apart', async () => {
    const answered = { ...(question('old') as ChatItem & { type: 'approval' }), status: 'answered' as const }
    items.c1 = [answered, question('reviewer')]
    const inv = await invite(chatScope())
    await call(inv, 'guest:answerQuestions', 'c1', 'q1', { Which: 'A' })
    expect(d.answerQuestions).toHaveBeenCalledWith('c1', 'q1', { Which: 'A' }, 'reviewer')
    items.c1 = [answered]
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'q1', {})).rejects.toThrow('Not found')
  })

  it('null skips the card; a single chat card has no agent', async () => {
    items.c1 = [question()]
    const inv = await invite(chatScope())
    await call(inv, 'guest:answerQuestions', 'c1', 'q1', null)
    expect(d.answerQuestions).toHaveBeenCalledWith('c1', 'q1', null, undefined)
  })

  it('refuses answers that are not an object or null, and cards that are not a question card of the chat', async () => {
    items.c1 = [question(), bash(), plan()]
    const inv = await invite(chatScope())
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'q1', 'yes')).rejects.toThrow(TypeError)
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'q1', ['a'])).rejects.toThrow(TypeError)
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'b1', {})).rejects.toThrow('Not found')
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'p1', {})).rejects.toThrow('Not found')
    await expect(call(inv, 'guest:answerQuestions', 'c1', 'missing', {})).rejects.toThrow('Not found')
    expect(d.answerQuestions).not.toHaveBeenCalled()
  })

  it('answerPlan with allowPlans false is refused, whatever the card', async () => {
    items.c1 = [plan()]
    const inv = await invite(chatScope('c1', { allowPlans: false }))
    await expect(call(inv, 'guest:answerPlan', 'c1', 'p1', true)).rejects.toThrow('The owner approves plans in this chat')
    expect(d.answerPlan).not.toHaveBeenCalled()
  })

  it('answerPlan with allowPlans true approves or sends back with feedback, passing the card agent', async () => {
    items.c1 = [plan('coder')]
    const inv = await invite(chatScope('c1', { allowPlans: true }))
    await call(inv, 'guest:answerPlan', 'c1', 'p1', true)
    expect(d.answerPlan).toHaveBeenLastCalledWith('c1', 'p1', true, undefined, 'coder')
    await call(inv, 'guest:answerPlan', 'c1', 'p1', false, 'smaller please')
    expect(d.answerPlan).toHaveBeenLastCalledWith('c1', 'p1', false, 'smaller please', 'coder')
    await expect(call(inv, 'guest:answerPlan', 'c1', 'p1', 'yes')).rejects.toThrow(TypeError)
  })

  it('answerPlan refuses a card that is not a plan card', async () => {
    items.c1 = [question(), bash()]
    const inv = await invite(chatScope('c1', { allowPlans: true }))
    await expect(call(inv, 'guest:answerPlan', 'c1', 'q1', true)).rejects.toThrow('Not found')
    await expect(call(inv, 'guest:answerPlan', 'c1', 'b1', true)).rejects.toThrow('Not found')
    expect(d.answerPlan).not.toHaveBeenCalled()
  })
})

describe('sendGuestText (the send path under guest:send)', () => {
  const guest = { name: 'Sam', invite: 'inv1' }
  const make = (m: Partial<ChatMeta> | null) => {
    const submit = vi.fn(async () => 'sent' as const)
    const deps = { chats: { get: async () => (m === null ? null : meta('c1', m)) }, tasks: { submit }, picks: {} }
    return { submit, run: (text = '/compact') => sendGuestText(deps as never, 'c1', text, guest) }
  }

  it('queues the raw text as the user, with the guest and nothing else', async () => {
    const { submit, run } = make({})
    await run('/todo buy milk')
    expect(submit).toHaveBeenCalledWith('c1', '/todo buy milk', [], undefined, undefined, undefined, undefined, 'user', undefined, {
      guest
    })
  })

  it('refuses a read-only chat, a council room and a missing chat, queuing nothing', async () => {
    for (const [m, msg] of [
      [{ asked: { fromTitle: 'x' } }, 'This chat is read-only'],
      [{ group: { mode: 'council', members: ['a', 'b'] } }, 'Guests cannot write in a council room'],
      [null, 'Not found']
    ] as const) {
      const { submit, run } = make(m as Partial<ChatMeta> | null)
      await expect(run()).rejects.toThrow(msg)
      expect(submit).not.toHaveBeenCalled()
    }
  })
})

it('private guest chats hide private text and keep ordinary chat titles', async () => {
  const inv = await invite(agentScope())
  metas.mine1.invite = inv.id
  metas.mine2.invite = inv.id
  metas.mine1.private = true
  metas.mine1.title = 'private-guest-secret'
  metas.mine2.title = 'ordinary-guest-title'
  const listed = await call(inv, 'guest:chats')
  expect(JSON.stringify(listed)).not.toContain('private-guest-secret')
  expect(JSON.stringify(listed)).toContain('ordinary-guest-title')
  await expect(call(inv, 'guest:items', 'mine1')).rejects.toThrow('Not found')
})
