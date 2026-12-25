import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Config } from '../../src/config'
import { createUndo } from '../../src/wiring/undo'
import { capRefusalOf, turboRefusalOf, TURBO_REFUSAL, wireInvites } from '../../src/wiring/invites'

let dir: string
let told: RpcEvent[]
let stopped: string[]

const meta = (id: string): ChatMeta => ({ id, agentName: 'coder', cwd: '/x', title: `T ${id}`, inFlight: false, updatedAt: 1 }) as ChatMeta

const wire = async (opts: { agents?: unknown[]; mode?: 'manual' | 'auto'; private?: true } = {}) => {
  const undo = createUndo()
  const w = await wireInvites(
    { config: { mode: 'vps' } as Config, dataDir: dir, home: dir, broadcast: (e) => void told.push(e), undo },
    {
      chats: {
        get: async (id) => (id === 'c1' ? { ...meta('c1'), private: opts.private } : null),
        list: async () => [meta('c1')],
        create: async () => meta('c2'),
        update: async () => meta('c2'),
        loadItems: async () => []
      },
      agents: { list: async () => (opts.agents ?? [{ name: 'coder', error: null }]) as never },
      feed: { peek: () => null },
      stopChat: async (id) => void stopped.push(id),
      sendGuestText: async () => undefined,
      answerQuestions: async () => undefined,
      answerPlan: async () => undefined,
      push: () => undefined,
      serverMode: () => opts.mode ?? 'manual'
    }
  )
  return { ...w, undo }
}

const cost = (usd: number, over: Record<string, unknown> = {}) => ({ chatId: 'c1', agent: 'coder', usd, startedAt: 10, ...over })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-wireinv-'))
  told = []
  stopped = []
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

describe('wireInvites', () => {
  it('create and revoke tell the owner tabs', async () => {
    const w = await wire()
    const { invite } = await w.invites.create({
      scope: { kind: 'chat', chatId: 'c1' },
      guestName: 'Sam',
      ttl: '1d',
      spendCapUsd: null,
      allowPlans: false
    })
    expect(told).toEqual([{ event: 'invites:changed', payload: null }])
    await w.invites.revoke(invite.id)
    expect(told).toHaveLength(2)
    await w.undo.unwind()
  })

  it('turnCost adds the step since the turn last reported, and a new turn starts from zero', async () => {
    const w = await wire()
    await w.invites.create({ scope: { kind: 'chat', chatId: 'c1' }, guestName: 'Sam', ttl: '1d', spendCapUsd: null, allowPlans: false })
    const spent = (): number => w.inviteStore.list()[0].spentUsd
    const settle = () => new Promise((r) => setTimeout(r, 30))
    w.turnCost(cost(0.1) as never)
    await settle()
    w.turnCost(cost(0.25) as never)
    await settle()
    expect(spent()).toBeCloseTo(0.25)
    w.turnCost(cost(0.4, { endedAt: 99 }) as never)
    await settle()
    expect(spent()).toBeCloseTo(0.4)
    // The same agent's next turn: its running total starts again, so 0.1 is new spend, not a step back.
    w.turnCost(cost(0.1, { startedAt: 200 }) as never)
    await settle()
    expect(spent()).toBeCloseTo(0.5)
    await w.undo.unwind()
  })

  it('a chat over its cap is stopped, and a failing stop is only logged', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const w = await wire()
    await w.invites.create({ scope: { kind: 'chat', chatId: 'c1' }, guestName: 'Sam', ttl: '1d', spendCapUsd: 0.2, allowPlans: false })
    w.turnCost(cost(0.3) as never)
    await new Promise((r) => setTimeout(r, 30))
    expect(stopped).toEqual(['c1'])
    err.mockRestore()
    await w.undo.unwind()
  })

  it('tells the owner about spend at most once a second, and the last change still goes out', async () => {
    const w = await wire()
    await w.invites.create({ scope: { kind: 'chat', chatId: 'c1' }, guestName: 'Sam', ttl: '1d', spendCapUsd: null, allowPlans: false })
    told = []
    for (const usd of [0.1, 0.2, 0.3, 0.4]) {
      w.turnCost(cost(usd) as never)
      await new Promise((r) => setTimeout(r, 40))
    }
    expect(told).toHaveLength(1) // the first, at once; the rest wait for the second's end
    await new Promise((r) => setTimeout(r, 1100))
    expect(told).toHaveLength(2) // the trailing one, so the list ends on the final figure
    await w.undo.unwind()
  })

  it('runs with no invites when invites.json cannot be read (a folder in its place), and logs it', async () => {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'invites.json'))
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const w = await wire()
    expect(w.inviteStore.list()).toEqual([])
    expect(err).toHaveBeenCalledWith('invites: file was not readable, every invite is off')
    err.mockRestore()
    await w.undo.unwind()
  })

  it('agents() names the agents of live agent invites', async () => {
    const w = await wire()
    expect(w.agents()).toEqual([])
    await w.invites.create({ scope: { kind: 'agent', agent: 'coder' }, guestName: 'Sam', ttl: '1d', spendCapUsd: null, allowPlans: false })
    expect(w.agents()).toEqual(['coder'])
    await w.agentGone('coder')
    expect(w.agents()).toEqual([])
    await w.undo.unwind()
  })
})

describe('capRefusalOf', () => {
  const agents = [
    { name: 'coder' },
    { name: 'gem', provider: 'agy' },
    { name: 'remote', provider: 'ag-ui' },
    { name: 'cx', provider: 'codex' }
  ] as never
  it('refuses a cap for an agent on an engine with no USD cost, and for a room with such a member', () => {
    expect(capRefusalOf(agents, { agentName: 'coder' })).toBeNull()
    expect(capRefusalOf(agents, { agentName: 'cx' })).toBeNull()
    expect(capRefusalOf(agents, { agentName: 'gem' })).toContain('Antigravity')
    expect(capRefusalOf(agents, { agentName: 'remote' })).toContain('remote server')
    const room = { agentName: '', group: { members: ['coder', 'gem'] } } as never
    expect(capRefusalOf(agents, room)).toContain('gem')
  })
})

it('makes no invite for a Local agent: a guest would write to a private chat', async () => {
  const w = await wire({ agents: [{ name: 'loc', provider: 'local', error: null }] })
  await expect(
    w.invites.create({ scope: { kind: 'agent', agent: 'loc' }, guestName: 'Sam', ttl: '1d', spendCapUsd: null, allowPlans: false })
  ).rejects.toThrow()
  await w.undo.unwind()
})

describe('guestRefusal (the queue re-reads it when a waiting guest message starts)', () => {
  const agents = [
    { name: 'coder', error: null },
    { name: 'gem', provider: 'agy', error: null }
  ]
  const chat = (agentName: string) => ({ ...meta('c1'), agentName }) as ChatMeta

  it('refuses Turbo as guest:send does, and nothing for a plain agent', async () => {
    const w = await wire({ agents, mode: 'auto' })
    expect(await w.guestRefusal(chat('gem'))).toBe(TURBO_REFUSAL)
    expect(await w.guestRefusal(chat('coder'))).toBeNull()
    await w.undo.unwind()
  })

  it('refuses a cap the agent cannot count, only while a live invite on the chat has a cap', async () => {
    const w = await wire({ agents, mode: 'manual' })
    expect(await w.guestRefusal(chat('gem'))).toBeNull() // no cap, nothing to count
    await w.invites.create({ scope: { kind: 'chat', chatId: 'c1' }, guestName: 'Sam', ttl: '1d', spendCapUsd: 1, allowPlans: false })
    expect(await w.guestRefusal(chat('gem'))).toContain('Antigravity')
    expect(await w.guestRefusal(chat('coder'))).toBeNull()
    await w.undo.unwind()
  })
})

describe('turboRefusalOf', () => {
  const agents = [{ name: 'coder' }, { name: 'gem', provider: 'agy' }, { name: 'cx', provider: 'codex' }] as never
  it('refuses native Antigravity running in auto, when the chat has no mode of its own and the server runs auto, and a room with such a member', () => {
    expect(turboRefusalOf(agents, { agentName: 'gem' }, 'auto')).toBe(TURBO_REFUSAL)
    expect(turboRefusalOf(agents, { agentName: 'gem' }, 'manual')).toBeNull()
    expect(turboRefusalOf(agents, { agentName: 'gem', permissionMode: 'manual' }, 'auto')).toBeNull()
    expect(turboRefusalOf(agents, { agentName: 'gem', permissionMode: 'acceptEdits' }, 'auto')).toBeNull()
    expect(turboRefusalOf(agents, { agentName: 'coder' }, 'auto')).toBeNull()
    expect(turboRefusalOf(agents, { agentName: 'cx' }, 'auto')).toBeNull()
    const room = { agentName: '', group: { members: ['coder', 'gem'] } } as never
    expect(turboRefusalOf(agents, room, 'auto')).toBe(TURBO_REFUSAL)
    expect(turboRefusalOf(agents, room, 'manual')).toBeNull()
  })
})

it('private invites refuse sharing while ordinary invites retain their title', async () => {
  const w = await wire({ private: true })
  const input = {
    scope: { kind: 'chat' as const, chatId: 'c1' },
    guestName: 'Sam',
    ttl: '1d' as const,
    spendCapUsd: null,
    allowPlans: false
  }
  await expect(w.invites.create(input)).rejects.toThrow("Private chats can't be shared")
  await w.undo.unwind()
  const ordinary = await wire()
  expect(JSON.stringify(await ordinary.invites.create(input))).toContain('T c1')
  await ordinary.undo.unwind()
})
