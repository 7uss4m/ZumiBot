import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { InviteService } from '../../src/core/invites/inviteService'
import { InviteStore } from '../../src/core/invites/inviteStore'
import { mergeHandlerAreas, type Handlers } from '../../src/rpc/handlers'
import { createInvitesHandlers } from '../../src/rpc/handlers/invitesHandlers'

const ORIGIN = 'https://zumi.example.com'
const GOOD = {
  scope: { kind: 'chat', chatId: 'c1' },
  guestName: 'Sam',
  ttl: '1d',
  spendCapUsd: null,
  allowPlans: false
}

let dir: string
let store: InviteStore
let closed: string[]
let h: Handlers

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-invh-'))
  store = new InviteStore(dir)
  closed = []
  const invites = new InviteService({
    store,
    mode: 'vps',
    chatTitle: async (id) => (id === 'c1' ? 'Chat one' : null),
    agentExists: async (n) => n === 'coder',
    closeGuest: (id) => void closed.push(id),
    stopChat: async () => undefined,
    chatsOf: async () => [],
    chatMeta: async () => null
  })
  // mergeHandlerAreas turns a synchronous throw into a rejection, as the hub sees it.
  h = mergeHandlerAreas([createInvitesHandlers({ invites, inviteOrigin: () => ORIGIN })])
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const create = (over: Record<string, unknown> = {}) => h['invites:create']({ ...GOOD, ...over })

describe('invites:create arguments', () => {
  it('refuses what is not an object', async () => {
    await expect(h['invites:create'](null)).rejects.toThrow(new TypeError('options must be an object'))
    await expect(h['invites:create']([])).rejects.toThrow(new TypeError('options must be an object'))
  })

  it('checks the guest name', async () => {
    await expect(create({ guestName: '' })).rejects.toThrow(new TypeError('guestName must be 1-40 characters'))
    await expect(create({ guestName: 5 })).rejects.toThrow(new TypeError('guestName must be 1-40 characters'))
  })

  it('checks the ttl', async () => {
    await expect(create({ ttl: '2d' })).rejects.toThrow(new TypeError('ttl must be 1h, 1d, 7d or 30d'))
  })

  it('checks the cap: null or above 0 and at most the spend-cap limit', async () => {
    const text = 'spendCapUsd must be null or an amount above 0 and at most 10000'
    for (const bad of [0, -1, 10_001, Number.NaN, '5', undefined]) {
      await expect(create({ spendCapUsd: bad })).rejects.toThrow(new TypeError(text))
    }
    await expect(create({ spendCapUsd: 10_000 })).resolves.toBeDefined()
    await expect(create({ spendCapUsd: 0.5 })).resolves.toBeDefined()
  })

  it('checks allowPlans', async () => {
    await expect(create({ allowPlans: 'yes' })).rejects.toThrow(new TypeError('allowPlans must be a boolean'))
  })

  it('checks the scope shape', async () => {
    const text = 'scope must be a chat or an agent'
    await expect(create({ scope: null })).rejects.toThrow(new TypeError(text))
    await expect(create({ scope: { kind: 'folder' } })).rejects.toThrow(new TypeError(text))
    await expect(create({ scope: { kind: 'chat', chatId: '' } })).rejects.toThrow(new TypeError(text))
    await expect(create({ scope: { kind: 'agent', agent: 7 } })).rejects.toThrow(new TypeError(text))
    expect(store.list()).toEqual([])
  })

  it('passes only the known fields on', async () => {
    const r = (await create({ guestName: '  Sam  ', extra: 1 })) as { invite: Record<string, unknown> }
    expect(r.invite['guestName']).toBe('Sam')
    expect(r.invite).not.toHaveProperty('extra')
  })
})

describe('invites:create result', () => {
  it('returns a url made of the configured origin and the token, and never the token hash', async () => {
    const r = (await create()) as { invite: { id: string; title: string }; url: string }
    expect(r.url.startsWith(`${ORIGIN}/invite/`)).toBe(true)
    const token = r.url.slice(`${ORIGIN}/invite/`.length)
    expect(store.byToken(token)?.id).toBe(r.invite.id)
    expect(r.invite.title).toBe('Chat one')
    expect(r.invite).not.toHaveProperty('tokenHash')
    expect(r.invite).not.toHaveProperty('token')
  })

  it('refuses a chat that is gone and an unknown agent', async () => {
    await expect(create({ scope: { kind: 'chat', chatId: 'zz' } })).rejects.toThrow('This chat no longer exists')
    await expect(create({ scope: { kind: 'agent', agent: 'ghost' } })).rejects.toThrow('No agent named ghost')
  })
})

describe('invites:list and invites:revoke', () => {
  it('lists without the token hash, and filters by scope', async () => {
    await create()
    await create({ scope: { kind: 'agent', agent: 'coder' } })
    const all = (await h['invites:list']()) as Record<string, unknown>[]
    expect(all).toHaveLength(2)
    for (const v of all) expect(v).not.toHaveProperty('tokenHash')
    const one = (await h['invites:list']({ kind: 'agent', agent: 'coder' })) as { title: string }[]
    expect(one.map((v) => v.title)).toEqual(['coder'])
    expect(await h['invites:list'](null)).toHaveLength(2)
  })

  it('refuses a scope filter of the wrong shape', async () => {
    await expect(h['invites:list']({ kind: 'chat' })).rejects.toThrow(new TypeError('scope must be a chat or an agent'))
  })

  it('revoke ends the invite and closes its guest sockets; a non-string id is refused', async () => {
    const r = (await create()) as { invite: { id: string } }
    await h['invites:revoke'](r.invite.id)
    expect(closed).toEqual([r.invite.id])
    expect(await h['invites:list']()).toEqual([])
    await expect(h['invites:revoke'](5)).rejects.toThrow(new TypeError('id must be a string'))
  })
})
