import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InviteCreate } from '@zumibot/shared/invite'
import { InviteService, type InviteDeps } from '../../../src/core/invites/inviteService'
import { InviteStore } from '../../../src/core/invites/inviteStore'

let dir: string
let store: InviteStore
let closed: string[]
let stopped: string[]
let chatMetas: Record<string, { id: string; invite?: string }>
let invitedChats: Record<string, string[]>

const mk = (over: Partial<InviteDeps> = {}) =>
  new InviteService({
    store,
    mode: 'vps',
    chatTitle: async (id) => (id === 'c1' || id === 'c2' ? `Title ${id}` : null),
    agentExists: (n) => n === 'coder',
    closeGuest: (id) => void closed.push(id),
    stopChat: async (id) => void stopped.push(id),
    chatsOf: async (id) => invitedChats[id] ?? [],
    chatMeta: async (id) => chatMetas[id] ?? null,
    ...over
  })
const chatInvite = (chatId = 'c1', over: Partial<InviteCreate> = {}): InviteCreate => ({
  scope: { kind: 'chat', chatId },
  guestName: 'Sam',
  ttl: '1d',
  spendCapUsd: null,
  allowPlans: false,
  ...over
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-invsvc-'))
  store = new InviteStore(dir)
  closed = []
  stopped = []
  chatMetas = {}
  invitedChats = {}
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('InviteService.create', () => {
  it('refuses in local mode', async () => {
    await expect(mk({ mode: 'local' }).create(chatInvite())).rejects.toThrow('Invites need a server reachable from the internet (VPS mode)')
    expect(store.list()).toEqual([])
  })

  it('refuses a missing chat and a missing agent', async () => {
    const s = mk()
    await expect(s.create(chatInvite('nope'))).rejects.toThrow('This chat no longer exists')
    await expect(s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'ghost' } })).rejects.toThrow('No agent named ghost')
    expect(store.list()).toEqual([])
  })

  it('returns a view without the token hash, titled by chat or agent, and the token once', async () => {
    const s = mk()
    const a = await s.create(chatInvite())
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(a.invite.title).toBe('Title c1')
    expect(a.invite).not.toHaveProperty('tokenHash')
    expect(a.invite.guestName).toBe('Sam')
    expect(a.invite.expiresAt).toBeGreaterThan(Date.now())
    const b = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    expect(b.invite.title).toBe('coder')
  })

  it('validates its input and persists nothing for a bad one', async () => {
    const s = mk()
    await expect(s.create(chatInvite('c1', { guestName: '  ' }))).rejects.toThrow()
    await expect(s.create(chatInvite('c1', { guestName: 'a\nb' }))).rejects.toThrow()
    await expect(s.create(chatInvite('c1', { ttl: '5y' as never }))).rejects.toThrow()
    for (const cap of [0, -1, NaN, Infinity, '5' as never]) {
      await expect(s.create(chatInvite('c1', { spendCapUsd: cap }))).rejects.toThrow()
    }
    await expect(s.create(chatInvite('c1', { allowPlans: 'yes' as never }))).rejects.toThrow()
    expect(store.list()).toEqual([])
  })

  it('trims the guest name', async () => {
    expect((await mk().create(chatInvite('c1', { guestName: '  Sam  ' }))).invite.guestName).toBe('Sam')
  })
})

describe('InviteService.list', () => {
  it('lists views, optionally for one scope', async () => {
    const s = mk()
    await s.create(chatInvite('c1'))
    await s.create(chatInvite('c2'))
    await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    expect(await s.list()).toHaveLength(3)
    const one = await s.list({ kind: 'chat', chatId: 'c2' })
    expect(one.map((v) => v.title)).toEqual(['Title c2'])
    expect((await s.list({ kind: 'agent', agent: 'coder' })).map((v) => v.title)).toEqual(['coder'])
    expect(await s.list({ kind: 'agent', agent: 'other' })).toEqual([])
    for (const v of await s.list()) expect(v).not.toHaveProperty('tokenHash')
  })
})

describe('InviteService list titles', () => {
  it('falls back to the agent name when the agent is gone', async () => {
    let exists = true
    const s = mk({ agentExists: () => exists })
    await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    exists = false
    expect((await s.list()).map((v) => v.title)).toEqual(['coder'])
  })
})

describe('InviteService agentExists', () => {
  // AgentStore reads the folder, so the real check is async: a Promise<false> must not count as "exists".
  it('awaits an async check', async () => {
    const s = mk({ agentExists: async (n) => n === 'coder' })
    await expect(s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'ghost' } })).rejects.toThrow('No agent named ghost')
    const { invite } = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    expect(invite.title).toBe('coder')
  })
})

describe('InviteService revoke and removal', () => {
  it('revoke ends the invite and closes its guest sockets', async () => {
    const s = mk()
    const { invite, token } = await s.create(chatInvite())
    await s.revoke(invite.id)
    expect(closed).toEqual([invite.id])
    expect(store.byToken(token)).toBeNull()
  })

  it('revoke of an unknown id does nothing', async () => {
    await mk().revoke('nope')
    expect(closed).toEqual([])
  })

  it('revoke stops the chats a guest started, and still closes if one stop fails', async () => {
    const stopChat = vi.fn(async (id: string) => {
      if (id === 'g1') throw new Error('boom')
      stopped.push(id)
    })
    const s = mk({ stopChat })
    const { invite } = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    invitedChats[invite.id] = ['g1', 'g2']
    await s.revoke(invite.id)
    expect(closed).toEqual([invite.id])
    expect(stopped).toEqual(['g2'])
  })

  it('chatRemoved revokes only chat-scope invites for that chat', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1'))
    const b = await s.create(chatInvite('c2'))
    const c = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    await s.chatRemoved('c1')
    expect(closed).toEqual([a.invite.id])
    expect(store.get(b.invite.id)).not.toBeNull()
    expect(store.get(c.invite.id)).not.toBeNull()
  })

  it('agentGone revokes agent-scope invites for that agent only', async () => {
    const s = mk({ agentExists: () => true })
    const a = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    const b = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'other' } })
    const c = await s.create(chatInvite('c1'))
    await s.agentGone('coder')
    expect(closed).toEqual([a.invite.id])
    expect(store.get(b.invite.id)).not.toBeNull()
    expect(store.get(c.invite.id)).not.toBeNull()
  })
})

describe('InviteService cut-off robustness', () => {
  it('chatRemoved and agentGone stop the chats a guest started', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1'))
    const g = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    invitedChats[a.invite.id] = ['c1-guest']
    invitedChats[g.invite.id] = ['g1', 'g2']
    await s.chatRemoved('c1')
    expect(stopped).toEqual(['c1-guest'])
    await s.agentGone('coder')
    expect(stopped).toEqual(['c1-guest', 'g1', 'g2'])
    expect(closed).toEqual([a.invite.id, g.invite.id])
  })

  it('a failing chatsOf does not block closing the guests', async () => {
    const s = mk({
      chatsOf: async () => {
        throw new Error('boom')
      }
    })
    const { invite } = await s.create(chatInvite())
    await s.revoke(invite.id)
    expect(closed).toEqual([invite.id])
    expect(stopped).toEqual([])
  })

  it('still closes and stops when the store write fails, and the error reaches the caller', async () => {
    const s = mk()
    const { invite } = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    invitedChats[invite.id] = ['g1']
    vi.spyOn(store, 'revokeWhere').mockImplementation(async () => {
      throw new Error('disk full')
    })
    await expect(s.revoke(invite.id)).rejects.toThrow('disk full')
    expect(closed).toEqual([invite.id])
    expect(stopped).toEqual(['g1'])
    closed.length = 0
    await expect(s.agentGone('coder')).rejects.toThrow('disk full')
    expect(closed).toEqual([invite.id])
  })
})

describe('InviteService.overCap', () => {
  it('is false without a cap, true at or above it', async () => {
    const s = mk()
    const { invite } = await s.create(chatInvite('c1', { spendCapUsd: null }))
    expect(s.overCap({ ...store.get(invite.id)!, spentUsd: 1e6 })).toBe(false)
    const capped = (await s.create(chatInvite('c1', { spendCapUsd: 1 }))).invite
    const inv = store.get(capped.id)!
    expect(s.overCap({ ...inv, spentUsd: 0.99 })).toBe(false)
    expect(s.overCap({ ...inv, spentUsd: 1 })).toBe(true)
  })
})

describe('InviteService.owning', () => {
  it('finds the chat-scope invites for its chat, and the agent-scope one by chat.invite', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1'))
    const g = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' } })
    expect(s.owning({ id: 'c1' }).map((i) => i.id)).toEqual([a.invite.id])
    expect(s.owning({ id: 'c2' })).toEqual([])
    expect(s.owning({ id: 'x', invite: g.invite.id }).map((i) => i.id)).toEqual([g.invite.id])
    expect(s.owning({ id: 'x', invite: 'other' })).toEqual([])
    expect(s.owning({ id: 'x' })).toEqual([])
  })

  it('returns every live invite on a chat', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1'))
    const b = await s.create(chatInvite('c1'))
    expect(
      s
        .owning({ id: 'c1' })
        .map((i) => i.id)
        .sort()
    ).toEqual([a.invite.id, b.invite.id].sort())
  })

  it('ignores a revoked invite', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1'))
    await s.revoke(a.invite.id)
    expect(s.owning({ id: 'c1' })).toEqual([])
  })
})

describe('InviteService.turnCost', () => {
  const cost = (chatId: string, usd: number) => ({ chatId, agent: 'coder', usd, startedAt: 1 })

  it('adds the delta for an owned chat and stops it once at the cap, once', async () => {
    const s = mk()
    const { invite } = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 0.4), 0)
    expect(store.get(invite.id)?.spentUsd).toBeCloseTo(0.4)
    expect(stopped).toEqual([])
    await s.turnCost(cost('c1', 1.0), 0.4) // delta 0.6 -> 1.0, at the cap
    expect(store.get(invite.id)?.spentUsd).toBeCloseTo(1.0)
    expect(stopped).toEqual(['c1'])
    await s.turnCost(cost('c1', 1.2), 1.0)
    expect(stopped).toEqual(['c1'])
    expect(store.get(invite.id)?.spentUsd).toBeCloseTo(1.2)
  })

  it('counts a chat started by an agent-scope guest on that invite, and stops each such chat once', async () => {
    const s = mk()
    const { invite } = await s.create({ ...chatInvite(), scope: { kind: 'agent', agent: 'coder' }, spendCapUsd: 1 })
    chatMetas.g1 = { id: 'g1', invite: invite.id }
    chatMetas.g2 = { id: 'g2', invite: invite.id }
    await s.turnCost(cost('g1', 1.5), 0)
    expect(stopped).toEqual(['g1'])
    await s.turnCost(cost('g2', 0.1), 0) // still running after the cap: stopped too
    await s.turnCost(cost('g2', 0.2), 0.1)
    expect(stopped).toEqual(['g1', 'g2'])
    expect(store.get(invite.id)?.spentUsd).toBeCloseTo(1.7)
  })

  it('ignores chats no invite owns, unknown chats and non-positive deltas', async () => {
    const s = mk()
    const { invite } = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    chatMetas.c2 = { id: 'c2' }
    await s.turnCost(cost('c2', 5), 0)
    await s.turnCost(cost('nope', 5), 0)
    await s.turnCost(cost('c1', 0.5), 0.5)
    await s.turnCost(cost('c1', 0.2), 0.5)
    expect(store.get(invite.id)?.spentUsd).toBe(0)
    expect(stopped).toEqual([])
  })

  it('never stops a chat when there is no cap', async () => {
    const s = mk()
    const { invite } = await s.create(chatInvite('c1'))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 100), 0)
    expect(store.get(invite.id)?.spentUsd).toBe(100)
    expect(stopped).toEqual([])
  })

  it('tries the stop again on the next cost event when it failed', async () => {
    let fail = true
    const stopChat = vi.fn(async (id: string) => {
      if (fail) throw new Error('boom')
      stopped.push(id)
    })
    const s = mk({ stopChat })
    await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await expect(s.turnCost(cost('c1', 2), 0)).rejects.toThrow('boom')
    fail = false
    await s.turnCost(cost('c1', 2.1), 2)
    expect(stopped).toEqual(['c1'])
  })

  it('charges every invite on the chat, and the capped one stops it', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    const b = await s.create(chatInvite('c1', { spendCapUsd: null }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 0.5), 0)
    expect(stopped).toEqual([])
    await s.turnCost(cost('c1', 1.5), 0.5)
    expect(store.get(a.invite.id)?.spentUsd).toBeCloseTo(1.5)
    expect(store.get(b.invite.id)?.spentUsd).toBeCloseTo(1.5)
    expect(stopped).toEqual(['c1'])
    await s.turnCost(cost('c1', 2), 1.5)
    expect(stopped).toEqual(['c1'])
  })

  it('stops every over-cap turn on its first cost event: a queued turn that starts after the first is stopped too', async () => {
    const s = mk()
    await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    const turn = (usd: number, startedAt: number) => ({ chatId: 'c1', agent: 'coder', usd, startedAt })
    await s.turnCost(turn(1.5, 10), 0)
    await s.turnCost(turn(1.6, 10), 1.5) // same turn: once
    expect(stopped).toEqual(['c1'])
    await s.turnCost({ ...turn(1.6, 10), endedAt: 20 }, 1.6)
    await s.turnCost(turn(0.1, 30), 0) // the next turn of the same chat and agent
    expect(stopped).toEqual(['c1', 'c1'])
    await s.turnCost(turn(0.2, 30), 0.1)
    expect(stopped).toEqual(['c1', 'c1'])
  })

  it("a turn's end event adds its spend but stops nothing: the next turn may be the owner's", async () => {
    const s = mk()
    const { invite } = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost({ chatId: 'c1', agent: 'coder', usd: 2, startedAt: 10, endedAt: 20 }, 0)
    expect(store.get(invite.id)?.spentUsd).toBe(2)
    expect(stopped).toEqual([])
  })

  it('chatOverCap is true while any live invite on the chat has spent its cap', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    await s.create(chatInvite('c1', { spendCapUsd: null }))
    chatMetas.c1 = { id: 'c1' }
    expect(s.chatOverCap({ id: 'c1' })).toBe(false)
    await s.turnCost({ chatId: 'c1', agent: 'coder', usd: 1, startedAt: 1 }, 0)
    expect(s.chatOverCap({ id: 'c1' })).toBe(true)
    await s.revoke(a.invite.id)
    expect(s.chatOverCap({ id: 'c1' })).toBe(false)
  })

  it('a revoked chat invite takes its over-cap mark with it: the next invite on that chat stops its own turn', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 2), 0) // same chat, agent and startedAt on purpose
    expect(stopped).toEqual(['c1'])
    await s.revoke(a.invite.id)
    await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    await s.turnCost(cost('c1', 2), 0)
    expect(stopped).toEqual(['c1', 'c1'])
  })

  it('a deleted chat forgets its marks too', async () => {
    const s = mk()
    await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 2), 0)
    await s.chatRemoved('c1')
    await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    await s.turnCost(cost('c1', 2), 0)
    expect(stopped).toEqual(['c1', 'c1'])
  })

  it('charges nothing after the invite is revoked or expired', async () => {
    const s = mk()
    const a = await s.create(chatInvite('c1', { spendCapUsd: 1 }))
    chatMetas.c1 = { id: 'c1' }
    await s.turnCost(cost('c1', 0.3), 0)
    await s.revoke(a.invite.id)
    await s.turnCost(cost('c1', 5), 0.3)
    expect(stopped).toEqual([])

    let t = 1_000_000
    const timed = new InviteStore(dir, { now: () => t })
    const s2 = mk({ store: timed })
    const { invite } = await s2.create(chatInvite('c1', { spendCapUsd: 1 }))
    t = invite.expiresAt + 1
    await s2.turnCost(cost('c1', 5), 0)
    expect(stopped).toEqual([])
  })
})
