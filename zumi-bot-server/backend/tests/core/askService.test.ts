import { PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { describe, expect, it, vi } from 'vitest'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { SIDE_LIMIT_TEXT, SIDE_TIMEOUT_TEXT, type SideQuestion } from '@zumibot/shared/btw'
import type { AgentSummary, ChatMeta, ChatPush } from '@zumibot/shared/types'
import { AgentAsks, AskRefusal, type AgentAsksDeps, type AskedOutcome } from '../../src/core/asks/askService'
import { LOCAL_REFUSALS, CODEX_REFUSALS, engineCaps, type Engine, type EngineCaps } from '@zumibot/shared/engine'
import { REFUSAL } from '../../src/core/asks/askPrompt'
import type { AskOwner } from '../../src/core/asks/askIpc'
import type { InboundPeer } from '../../src/core/peers/peerStore'
import type { PeerAskBody, PeerPoll, PeerSideBody } from '@zumibot/shared/peers'
import type { OutboundPeer } from '../../src/core/peers/peerStore'
import type { PeerFinal } from '../../src/core/peers/peerAsks'
import type { HeldAnswer } from '../../src/core/peers/peerReplies'
import type { PeerCallEnd } from '../../src/core/peers/peerClient'
import { createHash } from 'node:crypto'

const agent = (name: string, error: string | null = null): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error,
  builtIn: false
})

function setup(
  opts: {
    agents?: AgentSummary[]
    sourceTitle?: string
    noSource?: boolean
    caps?: (e: Engine) => EngineCaps
    peerOwner?: AgentAsksDeps['peerOwner']
    peers?: AgentAsksDeps['peers']
    remotePending?: AgentAsksDeps['remotePending']
    holdReply?: AgentAsksDeps['holdReply']
  } = {}
) {
  const agents = opts.agents ?? [agent('a'), agent('b'), agent('c'), agent(ZUMI_BOT_NAME)]
  const store = new Map<string, ChatMeta>()
  if (!opts.noSource)
    store.set('src', {
      id: 'src',
      agentName: 'a',
      sessionId: null,
      cwd: '/work/dir',
      title: opts.sourceTitle ?? 'Login bug',
      createdAt: 0,
      updatedAt: 0,
      inFlight: true
    })
  let n = 0
  const chats = {
    list: async () => [...store.values()],
    get: async (id: string) => store.get(id) ?? null,
    create: async (agentName: string, cwd: string) => {
      const m: ChatMeta = { id: `ask${++n}`, agentName, sessionId: null, cwd, title: '', createdAt: 0, updatedAt: 0, inFlight: false }
      store.set(m.id, m)
      return m
    },
    update: async (id: string, patch: Partial<ChatMeta>) => {
      const m = { ...store.get(id)!, ...patch }
      store.set(id, m)
      return m
    }
  }
  const pushes: ChatPush[] = []
  const runs: {
    chatId: string
    o: {
      from: string
      message: string
      chain: string[]
      parent?: string
      auto?: true
      peer?: { id: string; label: string; mine: boolean }
      onPending?: (n: number) => void
    }
  }[] = []
  let outcome: AskedOutcome | (() => Promise<AskedOutcome>) = { kind: 'ok', reply: 'done' }
  let currentAgents = agents
  const sides: {
    chatId: string
    o: { question: string; from: string; link: { chatId: string; entryId: string } | null; signal: AbortSignal }
  }[] = []
  let sideResult: SideQuestion | Error | (() => Promise<SideQuestion>) = {
    id: 'e1',
    question: 'q',
    agent: 'b',
    askedAt: 0,
    after: null,
    state: 'done',
    answer: 'side answer'
  }
  const asks = new AgentAsks({
    agents: async () => currentAgents,
    chats,
    side: async (chatId, o) => {
      sides.push({ chatId, o })
      if (sideResult instanceof Error) throw sideResult
      return typeof sideResult === 'function' ? await sideResult() : sideResult
    },
    run: async (chatId, o) => {
      runs.push({ chatId, o })
      return typeof outcome === 'function' ? await outcome() : outcome
    },
    push: (p) => pushes.push(p),
    ...(opts.caps ? { caps: opts.caps } : {}),
    ...(opts.peerOwner ? { peerOwner: opts.peerOwner } : {}),
    ...(opts.peers ? { peers: opts.peers } : {}),
    ...(opts.remotePending ? { remotePending: opts.remotePending } : {}),
    ...(opts.holdReply ? { holdReply: opts.holdReply } : {})
  })
  // The A to B chat a side question needs: made by an earlier ask.
  const addAsked = (agentName = 'b', from = 'src') => {
    store.set(`ab-${agentName}`, {
      id: `ab-${agentName}`,
      agentName,
      sessionId: null,
      cwd: '/work/dir',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      asked: { by: 'a', from, fromTitle: 'Login bug', chain: [] }
    })
  }
  return {
    asks,
    store,
    runs,
    pushes,
    sides,
    addAsked,
    setSide: (r: typeof sideResult) => {
      sideResult = r
    },
    setOutcome: (o: typeof outcome) => {
      outcome = o
    },
    setAgents: (a: AgentSummary[]) => {
      currentAgents = a
    }
  }
}
const owner = (over: Partial<AskOwner> = {}): AskOwner => ({ chatId: 'src', agent: () => 'a', chain: [], turn: 't1', ...over })
const sig = () => new AbortController().signal
const reason = async (p: Promise<string>) => {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(AskRefusal)
    return (e as Error).message
  }
  throw new Error('did not reject')
}

describe('AgentAsks.ask: the A to B chat', () => {
  it('creates one chat under B, reuses it, and runs with the chain', async () => {
    const t = setup()
    expect(await t.asks.ask(owner(), { agent: '@B', message: 'hi' }, sig())).toBe('done')
    const made = [...t.store.values()].filter((c) => c.asked)
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({
      agentName: 'b',
      cwd: '/work/dir',
      title: '@a · Login bug',
      asked: { by: 'a', from: 'src', fromTitle: 'Login bug', chain: [] }
    })
    expect(t.pushes.some((p) => p.kind === 'meta' && p.chatId === made[0].id)).toBe(true)
    await t.asks.ask(owner(), { agent: 'b', message: 'again' }, sig())
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(1)
    expect(t.runs).toHaveLength(2)
    expect(t.runs[1]).toMatchObject({ chatId: made[0].id, o: { from: 'a', message: 'again', chain: ['a'], parent: 'src' } })
  })
  it("passes the owner's unattended flag to the asked turn, and no auto key without it", async () => {
    const t = setup()
    await t.asks.ask(owner({ auto: true }), { agent: 'b', message: 'x' }, sig())
    expect(t.runs[0].o.auto).toBe(true)
    await t.asks.ask(owner({ turn: 't2' }), { agent: 'b', message: 'y' }, sig())
    expect(t.runs[1].o).not.toHaveProperty('auto')
  })
  it('an ask from a worktree chat copies the worktree', async () => {
    const t = setup()
    const wt = { root: '/work/dir-wt', branch: 'zumibot/a-1', source: '/work', folder: '/work/dir', links: [] }
    t.store.set('src', { ...t.store.get('src')!, cwd: '/work/dir-wt/dir', worktree: wt })
    await t.asks.ask(owner(), { agent: 'b', message: 'hi' }, sig())
    const made = [...t.store.values()].find((c) => c.asked)!
    expect(made).toMatchObject({ cwd: '/work/dir-wt/dir', worktree: wt })
    // A plain source leaves the field off.
    const t2 = setup()
    await t2.asks.ask(owner(), { agent: 'b', message: 'hi' }, sig())
    expect([...t2.store.values()].find((c) => c.asked)).not.toHaveProperty('worktree')
  })
  it('keeps one chat per source chat and agent', async () => {
    const t = setup()
    await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    await t.asks.ask(owner(), { agent: 'c', message: 'x' }, sig())
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(2)
  })
  it('makes one chat for two asks that start together', async () => {
    const t = setup()
    await Promise.all([t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()), t.asks.ask(owner(), { agent: 'b', message: 'y' }, sig())])
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(1)
  })
  it('makes a new chat when the old one is deleted', async () => {
    const t = setup()
    await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    t.store.delete('ask1')
    await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(1)
  })
  it('refuses as private when the source chat is gone', async () => {
    const t = setup({ noSource: true })
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(PRIVATE_REFUSAL)
  })
  it('titles a source chat without a title as New chat', async () => {
    const t = setup({ sourceTitle: '' })
    await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    expect([...t.store.values()].find((c) => c.asked)?.title).toBe('@a · New chat')
  })
})

describe('AgentAsks.ask: refusals', () => {
  it('lists the other agents for an unknown one', async () => {
    const t = setup()
    const m = await reason(t.asks.ask(owner(), { agent: 'zz', message: 'x' }, sig()))
    expect(m).toBe(REFUSAL.unknown(['b', 'c']))
    expect(m).toContain('@b, @c')
    expect(t.runs).toHaveLength(0)
  })
  it('leaves broken agents out of the list, and names one as broken', async () => {
    const t = setup({ agents: [agent('a'), agent('b'), agent('c', 'bad frontmatter'), agent('d')] })
    expect(await reason(t.asks.ask(owner(), { agent: 'zz', message: 'x' }, sig()))).toBe(REFUSAL.unknown(['b', 'd']))
    expect(await reason(t.asks.ask(owner(), { agent: 'c', message: 'x' }, sig()))).toBe(REFUSAL.broken('c'))
  })
  it('refuses a remote agent for ask and side_question, and leaves it out of the list it offers', async () => {
    const remote: AgentSummary = { ...agent('r'), provider: 'ag-ui', remoteHost: 'agents.example.com' }
    const t = setup({ agents: [agent('a'), agent('b'), remote] })
    expect(await reason(t.asks.ask(owner(), { agent: 'r', message: 'x' }, sig()))).toBe(REFUSAL.remote('r'))
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'r', question: 'x' }, sig()))).toBe(REFUSAL.remote('r'))
    expect(await reason(t.asks.ask(owner(), { agent: 'zz', message: 'x' }, sig()))).toBe(REFUSAL.unknown(['b']))
    expect(t.runs).toHaveLength(0)
    expect(t.sides).toHaveLength(0)
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(0)
  })
  it('refuses a Local agent for ask, side_question and a paired server, and leaves it out of the list', async () => {
    const local: AgentSummary = { ...agent('loc'), provider: 'local' }
    const t = setup({ peerOwner: owner0(), agents: [agent('a'), agent('b'), local] })
    expect(await reason(t.asks.ask(owner(), { agent: 'loc', message: 'x' }, sig()))).toBe(LOCAL_REFUSALS.userOnly('loc'))
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'loc', question: 'x' }, sig()))).toBe(LOCAL_REFUSALS.userOnly('loc'))
    expect(await reason(t.asks.ask(owner(), { agent: 'zz', message: 'x' }, sig()))).toBe(REFUSAL.unknown(['b']))
    expect(await t.asks.runForPeer(peerOf({ agents: ['loc'] }), bodyOf({ agent: 'loc' }), sig(), () => {})).toEqual({
      refusal: 'notExposed'
    })
    expect(t.runs).toHaveLength(0)
    expect(t.sides).toHaveLength(0)
  })
  it('refuses Zumi Bot, itself, an agent in the chain and a chain too long', async () => {
    const t = setup()
    expect(await reason(t.asks.ask(owner(), { agent: ZUMI_BOT_NAME, message: 'x' }, sig()))).toBe(REFUSAL.zumiBot)
    expect(await reason(t.asks.ask(owner(), { agent: 'a', message: 'x' }, sig()))).toBe(REFUSAL.self)
    expect(await reason(t.asks.ask(owner({ chain: ['b'] }), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.inChain('b'))
    expect(await reason(t.asks.ask(owner({ chain: ['x', 'y', 'z'] }), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.tooDeep)
    expect(t.runs).toHaveLength(0)
  })
  it('refuses the 11th ask of a turn, until the turn ends', async () => {
    const t = setup()
    for (let i = 0; i < 10; i++) await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.perTurn)
    expect(await t.asks.ask(owner({ turn: 't2' }), { agent: 'b', message: 'x' }, sig())).toBe('done')
    t.asks.endTurn('t1')
    expect(await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())).toBe('done')
  })
  it('refuses the 4th of four parallel asks', async () => {
    const t = setup({ agents: [agent('a'), agent('b'), agent('c'), agent('d'), agent('e')] })
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    t.setOutcome(async () => {
      await gate
      return { kind: 'ok', reply: 'r' }
    })
    const three = ['b', 'c', 'd'].map((n) => t.asks.ask(owner(), { agent: n, message: 'x' }, sig()))
    await new Promise((r) => setTimeout(r, 20))
    expect(await reason(t.asks.ask(owner(), { agent: 'e', message: 'x' }, sig()))).toBe(REFUSAL.parallel)
    release()
    expect(await Promise.all(three)).toEqual(['r', 'r', 'r'])
    t.setOutcome({ kind: 'ok', reply: 'r' })
    expect(await t.asks.ask(owner(), { agent: 'e', message: 'x' }, sig())).toBe('r')
  })
  it('refuses with stopping after close', async () => {
    const t = setup()
    t.asks.close()
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.stopping)
  })
})

describe('AgentAsks.ask: outcomes', () => {
  it('cuts a long reply and says so', async () => {
    const t = setup()
    t.setOutcome({ kind: 'ok', reply: 'x'.repeat(200_000) })
    const r = await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    expect(r.startsWith('x'.repeat(ASK_REPLY_MAX))).toBe(true)
    expect(r).toBe('x'.repeat(ASK_REPLY_MAX) + REFUSAL.cut)
  })
  it('does not cut a reply at the limit', async () => {
    const t = setup()
    t.setOutcome({ kind: 'ok', reply: 'x'.repeat(ASK_REPLY_MAX) })
    expect(await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())).toBe('x'.repeat(ASK_REPLY_MAX))
  })
  it('answers a reply with no text', async () => {
    const t = setup()
    t.setOutcome({ kind: 'ok', reply: null })
    expect(await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())).toBe('@b finished without writing a reply.')
  })
  it.each([
    [{ kind: 'busy' } as AskedOutcome, REFUSAL.busy('b')],
    [{ kind: 'stopped' } as AskedOutcome, REFUSAL.stopped('b')],
    [{ kind: 'limited', resetsAt: Date.UTC(2026, 10, 5, 14, 5) } as AskedOutcome, REFUSAL.limited('b', Date.UTC(2026, 10, 5, 14, 5))],
    [{ kind: 'limited', resetsAt: null } as AskedOutcome, REFUSAL.limited('b', null)],
    [{ kind: 'error' } as AskedOutcome, REFUSAL.failed('b')]
  ])('maps %j to its sentence, never the message text', async (outcome, sentence) => {
    const t = setup()
    t.setOutcome(outcome)
    const m = await reason(t.asks.ask(owner(), { agent: 'b', message: 'SECRET-TEXT' }, sig()))
    expect(m).toBe(sentence)
    expect(m).not.toContain('SECRET-TEXT')
  })
  it('says broken when the agent file went missing while it ran', async () => {
    const t = setup()
    t.setOutcome(async () => {
      t.setAgents([agent('a'), agent('c')])
      throw new Error('Agent not found')
    })
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.broken('b'))
  })
  it('says failed when the run throws for another reason', async () => {
    const t = setup()
    t.setOutcome(async () => {
      throw new Error('/secret/path boom')
    })
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.failed('b'))
  })
  it('says stopped when the signal aborted and the run threw', async () => {
    const t = setup()
    const c = new AbortController()
    t.setOutcome(async () => {
      c.abort()
      throw new Error('aborted')
    })
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, c.signal))).toBe(REFUSAL.stopped('b'))
  })
})

describe('AgentAsks.sideAsk', () => {
  const call = (agent = 'b') => ({ agent, question: 'quick one' })
  const entry = (over: Partial<SideQuestion>): SideQuestion => ({
    id: 'e1',
    question: 'q',
    agent: 'b',
    askedAt: 0,
    after: null,
    state: 'done',
    answer: 'x',
    ...over
  })

  it('refuses unknown, Zumi Bot, itself and a broken agent as ask does', async () => {
    const t = setup({ agents: [agent('a'), agent('b'), agent('c', 'bad'), agent(ZUMI_BOT_NAME)] })
    t.addAsked('b')
    expect(await reason(t.asks.sideAsk(owner(), call('zz'), sig()))).toBe(REFUSAL.unknown(['b']))
    expect(await reason(t.asks.sideAsk(owner(), call(ZUMI_BOT_NAME), sig()))).toBe(REFUSAL.zumiBot)
    expect(await reason(t.asks.sideAsk(owner(), call('a'), sig()))).toBe(REFUSAL.self)
    expect(await reason(t.asks.sideAsk(owner(), call('c'), sig()))).toBe(REFUSAL.broken('c'))
    expect(t.sides).toHaveLength(0)
  })
  it("a Codex agent answers a side question too: the asker gets B's answer", async () => {
    const t = setup({ agents: [agent('a'), { ...agent('b'), provider: 'codex' }] })
    t.addAsked('b')
    expect(await t.asks.sideAsk(owner(), call('b'), sig())).toBe('side answer')
    expect(t.sides).toHaveLength(1)
    expect(t.sides[0]).toMatchObject({ chatId: 'ab-b', o: { question: 'quick one', from: 'a' } })
  })
  it("with btw off for Codex (a later probe failed), a side question to a Codex agent is refused with Phase 1's sentence and never asked", async () => {
    const t = setup({
      agents: [agent('a'), { ...agent('b'), provider: 'codex' }, agent('c')],
      caps: (e) => ({ ...engineCaps(e), ...(e === 'codex' ? { btw: false } : {}) })
    })
    t.addAsked('b')
    t.addAsked('c')
    expect(await reason(t.asks.sideAsk(owner(), call('b'), sig()))).toBe(CODEX_REFUSALS.btw)
    expect(t.sides).toHaveLength(0)
    // A Claude agent still answers.
    expect(await t.asks.sideAsk(owner(), call('c'), sig())).toBe('side answer')
  })
  it('refuses with no conversation and never makes a chat', async () => {
    const t = setup()
    t.addAsked('c')
    t.addAsked('b', 'other')
    const before = t.store.size
    expect(await reason(t.asks.sideAsk(owner(), call('b'), sig()))).toBe(REFUSAL.noConversation('b'))
    expect(t.store.size).toBe(before)
    expect(t.sides).toHaveLength(0)
  })
  it('asks the A to B chat with the asker, the question, the link and the signal', async () => {
    const t = setup()
    t.addAsked('b')
    const signal = sig()
    expect(await t.asks.sideAsk(owner(), call('@B'), signal)).toBe('side answer')
    expect(t.sides).toHaveLength(1)
    expect(t.sides[0].chatId).toBe('ab-b')
    expect(t.sides[0].o).toEqual({ question: 'quick one', from: 'a', link: null, signal })
    await t.asks.sideAsk(owner({ side: { chatId: 'src', entryId: 'se1' } }), call(), sig())
    expect(t.sides[1].o.link).toEqual({ chatId: 'src', entryId: 'se1' })
  })
  it('refuses a call whose signal is already aborted, before side is reached', async () => {
    const t = setup()
    t.addAsked('b')
    const c = new AbortController()
    c.abort()
    expect(await reason(t.asks.sideAsk(owner(), call(), c.signal))).toBe(REFUSAL.sideStopped('b'))
    expect(t.sides).toHaveLength(0)
    // It also did not use up the turn's count.
    for (let i = 0; i < 10; i++) await t.asks.sideAsk(owner(), call(), sig())
  })
  it('counts with ask: the 11th call of a turn gives perTurn', async () => {
    const t = setup()
    t.addAsked('b')
    for (let i = 0; i < 5; i++) await t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig())
    for (let i = 0; i < 5; i++) await t.asks.sideAsk(owner(), call(), sig())
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.perTurn)
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'x' }, sig()))).toBe(REFUSAL.perTurn)
  })
  it('refuses the 4th call at once, ask calls counted together', async () => {
    const t = setup({ agents: [agent('a'), agent('b'), agent('c'), agent('d'), agent('e')] })
    t.addAsked('b')
    t.addAsked('c')
    t.addAsked('d')
    t.addAsked('e')
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    t.setSide(async () => {
      await gate
      return entry({ answer: 'r' })
    })
    t.setOutcome(async () => {
      await gate
      return { kind: 'ok', reply: 'r' }
    })
    const three = [
      t.asks.sideAsk(owner(), call('b'), sig()),
      t.asks.sideAsk(owner(), call('c'), sig()),
      t.asks.ask(owner(), { agent: 'd', message: 'x' }, sig())
    ]
    await new Promise((r) => setTimeout(r, 20))
    expect(await reason(t.asks.sideAsk(owner(), call('e'), sig()))).toBe(REFUSAL.parallel)
    release()
    expect(await Promise.all(three)).toEqual(['r', 'r', 'r'])
    expect(await t.asks.sideAsk(owner(), call('e'), sig())).toBe('r')
  })
  it('returns no-answer as a normal result, not a refusal, for empty or blank text', async () => {
    const t = setup()
    t.addAsked('b')
    t.setSide(entry({ answer: '' }))
    expect(await t.asks.sideAsk(owner(), call(), sig())).toBe(REFUSAL.sideNoText('b'))
    t.setSide(entry({ answer: '  \n ' }))
    expect(await t.asks.sideAsk(owner(), call(), sig())).toBe(REFUSAL.sideNoText('b'))
  })
  it('cuts a long answer and says so', async () => {
    const t = setup()
    t.addAsked('b')
    t.setSide(entry({ answer: 'y'.repeat(ASK_REPLY_MAX + 10) }))
    expect(await t.asks.sideAsk(owner(), call(), sig())).toBe('y'.repeat(ASK_REPLY_MAX) + REFUSAL.cut)
  })
  it('maps a stopped entry, a timeout and any other error', async () => {
    const t = setup()
    t.addAsked('b')
    t.setSide(entry({ state: 'stopped' }))
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.sideStopped('b'))
    t.setSide(entry({ state: 'error', error: SIDE_TIMEOUT_TEXT }))
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.sideTimeout('b'))
    t.setSide(entry({ state: 'error', error: 'Could not read /home/x/.claude' }))
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.sideFailed('b'))
  })
  it('maps a thrown limit, and hides any other thrown text', async () => {
    const t = setup()
    t.addAsked('b')
    t.setSide(new Error(SIDE_LIMIT_TEXT))
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.sideLimit('b'))
    t.setSide(new Error('Chat not found: /x/y'))
    const m = await reason(t.asks.sideAsk(owner(), call(), sig()))
    expect(m).toBe(REFUSAL.sideFailed('b'))
    expect(m).not.toContain('/')
    t.setSide(new Error('Side question stopped'))
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.sideFailed('b'))
  })
  it('says stopped when the signal is aborted while side rejects', async () => {
    const t = setup()
    t.addAsked('b')
    const c = new AbortController()
    t.setSide(async () => {
      c.abort()
      throw new Error('Side question stopped')
    })
    expect(await reason(t.asks.sideAsk(owner(), call(), c.signal))).toBe(REFUSAL.sideStopped('b'))
  })
  it('lets ask refuse a side owner', async () => {
    const t = setup()
    expect(await reason(t.asks.ask(owner({ side: { chatId: 'src', entryId: 'se1' } }), { agent: 'b', message: 'x' }, sig()))).toBe(
      REFUSAL.sideRunAsk
    )
    expect(t.runs).toHaveLength(0)
  })
  it('refuses with stopping after close', async () => {
    const t = setup()
    t.addAsked('b')
    t.asks.close()
    expect(await reason(t.asks.sideAsk(owner(), call(), sig()))).toBe(REFUSAL.stopping)
    expect(t.sides).toHaveLength(0)
  })
})

const peerOf = (over: Partial<InboundPeer> = {}): InboundPeer => ({
  id: 'p1',
  label: 'bob',
  mine: false,
  teleport: false,
  agents: ['b'],
  auto: true,
  // Most tests are not about the hold: the held ones say `sendWithoutOk: false`.
  sendWithoutOk: true,
  dailyCap: 20,
  addedAt: 0,
  lastUsedAt: null,
  asks: null,
  ...over
})
const KEY = 'a'.repeat(32)
const bodyOf = (over: Partial<PeerAskBody> = {}): PeerAskBody => ({
  v: 1,
  askId: 'ask1',
  agent: 'b',
  message: 'please   check\nthe login page and report back to me about everything you find there',
  from: { agent: 'ann', chatKey: KEY },
  chain: [],
  ...over
})
const sideBodyOf = (over: Partial<PeerSideBody> = {}): PeerSideBody => ({
  v: 1,
  sideId: 's1',
  agent: 'b',
  question: 'what padding?',
  from: { agent: 'ann', chatKey: KEY },
  ...over
})
const owner0 = (over: Partial<NonNullable<AgentAsksDeps['peerOwner']>> = {}) => ({
  countAsk: async () => true,
  serverId: async () => 'own1',
  freshFolder: async () => '/scratch/one',
  ...over
})

describe('AgentAsks.runForPeer: refusals', () => {
  const run = (t: ReturnType<typeof setup>, over: Partial<PeerAskBody> = {}, peer = peerOf()) =>
    t.asks.runForPeer(peer, bodyOf(over), sig(), () => {})

  it('an agent the peer may not ask, and Zumi Bot, are notExposed', async () => {
    const t = setup({ peerOwner: owner0() })
    expect(await run(t, { agent: 'c' })).toEqual({ refusal: 'notExposed' })
    expect(await run(t, { agent: ZUMI_BOT_NAME }, peerOf({ agents: [ZUMI_BOT_NAME] }))).toEqual({ refusal: 'notExposed' })
    expect(t.runs).toHaveLength(0)
  })
  it('two agents that differ only in case: the exposed one runs, the other never does, whatever case the peer sends', async () => {
    const t = setup({ peerOwner: owner0(), agents: [agent('Reviewer'), agent('reviewer'), agent('a')] })
    const ran = (id: string) => [...t.store.values()].filter((c) => c.asked?.peer?.id === id).map((c) => c.agentName)
    const lower = peerOf({ agents: ['reviewer'] })
    for (const spelled of ['Reviewer', 'REVIEWER', 'reviewer']) {
      expect(
        await t.asks.runForPeer(
          lower,
          bodyOf({ agent: spelled, askId: `k-${spelled}`, from: { agent: 'ann', chatKey: spelled.padEnd(32, 'x') } }),
          sig(),
          () => {}
        )
      ).toMatchObject({ state: 'done' })
    }
    expect(new Set(ran('p1'))).toEqual(new Set(['reviewer']))
    // The other way round: only the upper-case file is exposed.
    const upper = peerOf({ id: 'p2', agents: ['Reviewer'] })
    expect(await t.asks.runForPeer(upper, bodyOf({ agent: 'reviewer', askId: 'k-u' }), sig(), () => {})).toMatchObject({ state: 'done' })
    expect(ran('p2')).toEqual(['Reviewer'])
  })
  it('side asks resolve the target from the exposed set too', async () => {
    const t = setup({ peerOwner: owner0(), agents: [agent('Reviewer'), agent('reviewer'), agent('a')] })
    const chat = (agentName: string, peerId: string) =>
      t.store.set(`pc-${agentName}`, {
        id: `pc-${agentName}`,
        agentName,
        sessionId: null,
        cwd: '/s',
        title: '',
        createdAt: 0,
        updatedAt: 0,
        inFlight: false,
        asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: peerId, label: 'bob', mine: false }, chatKey: KEY }
      })
    chat('Reviewer', 'p1')
    chat('reviewer', 'p1')
    const p = peerOf({ agents: ['reviewer'] })
    expect(await t.asks.sideForPeer(p, sideBodyOf({ agent: 'Reviewer' }), sig())).toEqual({ state: 'done', reply: 'side answer' })
    expect(t.sides.map((s) => s.chatId)).toEqual(['pc-reviewer'])
  })
  it('a remote (AG-UI) agent is notExposed even when exposed', async () => {
    const remote: AgentSummary = { ...agent('r'), provider: 'ag-ui', remoteHost: 'agents.example.com' }
    const t = setup({ peerOwner: owner0(), agents: [agent('a'), remote] })
    expect(await t.asks.runForPeer(peerOf({ agents: ['r'] }), bodyOf({ agent: 'r' }), sig(), () => {})).toEqual({ refusal: 'notExposed' })
    expect(t.runs).toHaveLength(0)
  })
  it('an exposed agent that is gone is unknown, a broken one is broken', async () => {
    const t = setup({ peerOwner: owner0(), agents: [agent('b', 'bad frontmatter')] })
    expect(await run(t)).toEqual({ refusal: 'broken' })
    expect(await run(t, { agent: 'gone' }, peerOf({ agents: ['gone'] }))).toEqual({ refusal: 'unknown' })
  })
  it('an agent already in the chain (qualified by this server) is inChain, and a chain over the hop cap is tooDeep', async () => {
    const t = setup({ peerOwner: owner0() })
    expect(await run(t, { chain: ['x@r1', 'b@own1'] })).toEqual({ refusal: 'inChain' })
    // The same name on another server is another agent.
    expect((await run(t, { chain: ['b@r1'] })).hasOwnProperty('refusal')).toBe(false)
    // The chain holds the asker, so a full one (3) still runs; only a longer one (never valid on the wire) is refused.
    expect(await run(t, { chain: ['x@r1', 'y@r1', 'z@r1'] })).toMatchObject({ state: 'done' })
    expect(await run(t, { chain: ['w@r1', 'x@r1', 'y@r1', 'z@r1'] })).toEqual({ refusal: 'tooDeep' })
  })
  it('auto in the body is unattended while the peer does not take it', async () => {
    const t = setup({ peerOwner: owner0() })
    expect(await run(t, { auto: true }, peerOf({ auto: false }))).toEqual({ refusal: 'unattended' })
    expect(t.runs).toHaveLength(0)
  })
  it('the ask past the daily cap is cap, and counts only asks that got that far', async () => {
    let n = 0
    const t = setup({ peerOwner: owner0({ countAsk: async () => ++n <= 20 }) })
    for (let i = 0; i < 20; i++) expect(await run(t)).toMatchObject({ state: 'done' })
    expect(await run(t)).toEqual({ refusal: 'cap' })
    // A refused ask before the count never used one.
    const before = n
    await run(t, { agent: 'c' })
    expect(n).toBe(before)
  })
  it('refuses more than ASK_PARALLEL running asks of one peer as busy, not another peer', async () => {
    const t = setup({ peerOwner: owner0() })
    const gate: { open: () => void } = { open: () => {} }
    const wait = new Promise<void>((r) => (gate.open = r))
    t.setOutcome(async () => {
      await wait
      return { kind: 'ok', reply: 'done' }
    })
    const started = [1, 2, 3].map((i) => run(t, { askId: `k${i}`, from: { agent: 'ann', chatKey: String(i).repeat(32) } }))
    await vi.waitFor(() => expect(t.runs).toHaveLength(3))
    expect(await run(t, { from: { agent: 'ann', chatKey: '4'.repeat(32) } })).toEqual({ state: 'busy' })
    const other = run(t, {}, peerOf({ id: 'p2' }))
    await vi.waitFor(() => expect(t.runs).toHaveLength(4))
    gate.open()
    await Promise.all([...started, other])
    // Freed again.
    expect(await run(t)).toMatchObject({ state: 'done' })
  })
})

describe('AgentAsks.runForPeer: the chat and the run', () => {
  it('a not-mine peer gets a chat with no source, a title from the message, a scratch folder, auto and the qualified chain', async () => {
    const t = setup({ peerOwner: owner0() })
    const states: unknown[] = []
    expect(await t.asks.runForPeer(peerOf(), bodyOf({ chain: ['x@r1'] }), sig(), (s) => states.push(s))).toEqual({
      state: 'done',
      reply: 'done'
    })
    const made = [...t.store.values()].filter((c) => c.asked)
    expect(made).toHaveLength(1)
    expect(made[0]).toMatchObject({
      agentName: 'b',
      cwd: '/scratch/one',
      title: '@ann@bob · please check the login page and report b',
      asked: { by: 'ann', from: '', fromTitle: '', chain: ['x@r1'], peer: { id: 'p1', label: 'bob', mine: false }, chatKey: KEY }
    })
    expect(t.pushes.some((p) => p.kind === 'meta' && p.chatId === made[0].id)).toBe(true)
    expect(t.runs[0].o).toMatchObject({ from: 'ann', chain: ['x@r1'], auto: true, peer: { id: 'p1', label: 'bob', mine: false } })
    expect(t.runs[0].o.parent).toBeUndefined()
    expect(states[0]).toEqual({ state: 'working', pending: 0, chatId: made[0].id })
  })
  it('a mine peer keeps the remote chat id and title, and is titled by it; auto only when the body says so', async () => {
    const t = setup({ peerOwner: owner0() })
    const peer = peerOf({ mine: true, auto: true })
    await t.asks.runForPeer(
      peer,
      bodyOf({ from: { agent: 'ann', chatKey: KEY, chatId: 'remote-1', chatTitle: 'Login bug' } }),
      sig(),
      () => {}
    )
    const made = [...t.store.values()].find((c) => c.asked)!
    expect(made.title).toBe('@ann@bob · Login bug')
    expect(made.asked).toMatchObject({ from: 'remote-1', fromTitle: 'Login bug', peer: { mine: true } })
    expect(t.runs[0].o.auto).toBeUndefined()
    await t.asks.runForPeer(peer, bodyOf({ askId: 'ask2', auto: true }), sig(), () => {})
    expect(t.runs[1].o.auto).toBe(true)
  })
  it('a mine peer with no title in the body is titled from the message', async () => {
    const t = setup({ peerOwner: owner0() })
    await t.asks.runForPeer(peerOf({ mine: true }), bodyOf(), sig(), () => {})
    expect([...t.store.values()].find((c) => c.asked)!.title).toBe('@ann@bob · please check the login page and report b')
  })
  it('two asks with one chatKey make one chat; another chatKey, peer or agent makes another', async () => {
    const t = setup({ peerOwner: owner0(), agents: [agent('a'), agent('b'), agent('c')] })
    const both = [peerOf({ agents: ['b', 'c'] })]
    await Promise.all([
      t.asks.runForPeer(both[0], bodyOf({ askId: 'k1' }), sig(), () => {}),
      t.asks.runForPeer(both[0], bodyOf({ askId: 'k2' }), sig(), () => {})
    ])
    const chats = () => [...t.store.values()].filter((c) => c.asked)
    expect(chats()).toHaveLength(1)
    await t.asks.runForPeer(both[0], bodyOf({ askId: 'k3' }), sig(), () => {})
    expect(chats()).toHaveLength(1)
    await t.asks.runForPeer(both[0], bodyOf({ askId: 'k4', from: { agent: 'ann', chatKey: 'b'.repeat(32) } }), sig(), () => {})
    await t.asks.runForPeer(both[0], bodyOf({ askId: 'k5', agent: 'c' }), sig(), () => {})
    await t.asks.runForPeer(peerOf({ id: 'p2', agents: ['b'] }), bodyOf({ askId: 'k6' }), sig(), () => {})
    expect(chats()).toHaveLength(4)
  })
  it('a local ask never finds a peer chat, even with the same ids', async () => {
    const t = setup({ peerOwner: owner0() })
    await t.asks.runForPeer(peerOf({ mine: true }), bodyOf({ from: { agent: 'a', chatKey: KEY, chatId: 'src' } }), sig(), () => {})
    await t.asks.ask(owner(), { agent: 'b', message: 'hi' }, sig())
    expect([...t.store.values()].filter((c) => c.asked)).toHaveLength(2)
  })
  it('reports waiting while cards wait and working again at 0, from the run onPending', async () => {
    const t = setup({ peerOwner: owner0() })
    const states: unknown[] = []
    t.setOutcome(async () => {
      t.runs[0].o.onPending?.(2)
      t.runs[0].o.onPending?.(0)
      return { kind: 'ok', reply: 'x' }
    })
    await t.asks.runForPeer(peerOf(), bodyOf(), sig(), (s) => states.push(s))
    const chatId = [...t.store.values()].find((c) => c.asked)!.id
    expect(states).toEqual([
      { state: 'working', pending: 0, chatId },
      { state: 'waiting', pending: 2, chatId },
      { state: 'working', pending: 0, chatId }
    ])
  })
  it('maps every outcome', async () => {
    const t = setup({ peerOwner: owner0() })
    const final = async (o: AskedOutcome | (() => Promise<AskedOutcome>)) => {
      t.setOutcome(o)
      return t.asks.runForPeer(peerOf(), bodyOf(), sig(), () => {})
    }
    expect(await final({ kind: 'ok', reply: null })).toEqual({ state: 'done', reply: REFUSAL.noText('b') })
    expect(await final({ kind: 'busy' })).toEqual({ state: 'busy' })
    expect(await final({ kind: 'stopped' })).toEqual({ state: 'stopped' })
    expect(await final({ kind: 'error' })).toEqual({ state: 'failed' })
    expect(await final({ kind: 'limited', resetsAt: 5 })).toEqual({ state: 'limited', resetsAt: 5 })
    expect(await final(async () => Promise.reject(new Error('/secret/path boom')))).toEqual({ state: 'failed' })
    const long = await final({ kind: 'ok', reply: 'x'.repeat(ASK_REPLY_MAX + 10) })
    expect(long).toMatchObject({ state: 'done' })
    expect((long as { reply: string }).reply.length).toBeLessThanOrEqual(ASK_REPLY_MAX)
    expect((long as { reply: string }).reply.endsWith(REFUSAL.cut)).toBe(true)
  })
  it('an aborted signal stops the run and gives stopped, also when the run threw', async () => {
    const t = setup({ peerOwner: owner0() })
    const ctl = new AbortController()
    t.setOutcome(async () => {
      ctl.abort()
      throw new Error('killed')
    })
    expect(await t.asks.runForPeer(peerOf(), bodyOf(), ctl.signal, () => {})).toEqual({ state: 'stopped' })
    expect(t.runs[0].o).toHaveProperty('signal')
  })
  it('refuses with stopped-ish failure after close and without an owner wiring', async () => {
    const t = setup({ peerOwner: owner0() })
    t.asks.close()
    expect(await t.asks.runForPeer(peerOf(), bodyOf(), sig(), () => {})).toEqual({ state: 'stopped' })
    const bare = setup()
    expect(await bare.asks.runForPeer(peerOf(), bodyOf(), sig(), () => {})).toEqual({ state: 'failed' })
  })
})

describe('AgentAsks.sideForPeer', () => {
  const chatFor = (t: ReturnType<typeof setup>) =>
    t.store.set('pc', {
      id: 'pc',
      agentName: 'b',
      sessionId: null,
      cwd: '/s',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: 'p1', label: 'bob', mine: false }, chatKey: KEY }
    })
  it('answers from the peer chat, naming the asker, with no link', async () => {
    const t = setup({ peerOwner: owner0() })
    chatFor(t)
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig())).toEqual({ state: 'done', reply: 'side answer' })
    expect(t.sides[0].chatId).toBe('pc')
    expect(t.sides[0].o).toMatchObject({ question: 'what padding?', from: 'ann', link: null })
  })
  it('calls onAccepted with the chat only when the question will run', async () => {
    const t = setup({ peerOwner: owner0() })
    const seen: string[] = []
    await t.asks.sideForPeer(peerOf(), sideBodyOf({ agent: 'c' }), sig(), (id) => seen.push(id))
    await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig(), (id) => seen.push(id))
    expect(seen).toEqual([])
    chatFor(t)
    await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig(), (id) => seen.push(id))
    expect(seen).toEqual(['pc'])
  })
  it('refuses an unexposed agent, no conversation and another peer or chatKey', async () => {
    const t = setup({ peerOwner: owner0() })
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf({ agent: 'c' }), sig())).toEqual({ refusal: 'notExposed' })
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig())).toEqual({ refusal: 'noConversation' })
    chatFor(t)
    expect(await t.asks.sideForPeer(peerOf({ id: 'p2' }), sideBodyOf(), sig())).toEqual({ refusal: 'noConversation' })
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf({ from: { agent: 'ann', chatKey: 'c'.repeat(32) } }), sig())).toEqual({
      refusal: 'noConversation'
    })
    expect(t.sides).toHaveLength(0)
  })
  it('maps stopped, a timeout, the open limit and an abort', async () => {
    const t = setup({ peerOwner: owner0() })
    chatFor(t)
    const entry = (state: SideQuestion['state'], error?: string): SideQuestion => ({
      id: 'e',
      question: 'q',
      agent: 'b',
      askedAt: 0,
      after: null,
      state,
      answer: '',
      ...(error ? { error } : {})
    })
    t.setSide(entry('stopped'))
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig())).toEqual({ state: 'stopped' })
    t.setSide(entry('error', SIDE_TIMEOUT_TEXT))
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig())).toEqual({ state: 'failed' })
    t.setSide(new Error(SIDE_LIMIT_TEXT))
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), sig())).toEqual({ state: 'busy' })
    const ctl = new AbortController()
    t.setSide(() => {
      ctl.abort()
      return Promise.reject(new Error('x'))
    })
    expect(await t.asks.sideForPeer(peerOf(), sideBodyOf(), ctl.signal)).toEqual({ state: 'stopped' })
  })
})

// Peer asks, the asker side: `name@label` goes through the PeerClient, never the local path.
const outPeer = (over: Partial<OutboundPeer> = {}): OutboundPeer => ({
  id: 'srv1',
  label: 'mac',
  url: 'https://mac.example.com',
  mine: true,
  teleport: false,
  agents: [
    { name: 'reviewer', description: 'Reviews code', color: null, icon: null },
    { name: 'tester', description: '', color: null, icon: null }
  ],
  agentsAt: 0,
  state: 'ok',
  addedAt: 0,
  ...over
})
const poll = (over: Partial<PeerPoll> = {}): PeerPoll => ({
  v: 1,
  bootId: 'boot',
  state: 'working',
  pending: 0,
  chatId: 'remote-chat',
  ...over
})

function peerSetup(
  opts: { peer?: OutboundPeer; end?: PeerFinal | PeerCallEnd | (() => Promise<PeerFinal | PeerCallEnd>); polls?: PeerPoll[] } = {}
) {
  const asks: { peerId: string; body: Omit<PeerAskBody, 'v' | 'askId'>; signal: AbortSignal }[] = []
  const sides: { peerId: string; body: Omit<PeerSideBody, 'v' | 'sideId'>; signal: AbortSignal }[] = []
  const pending: [string, string, number][] = []
  const agents: (string | undefined)[] = []
  let end: NonNullable<typeof opts.end> = opts.end ?? { state: 'done', reply: 'peer reply' }
  const peers: NonNullable<AgentAsksDeps['peers']> = {
    outbound: async () => [opts.peer ?? outPeer()],
    serverId: async () => 'own1',
    client: {
      ask: async (peerId, body, signal, onPoll) => {
        asks.push({ peerId, body, signal })
        for (const p of opts.polls ?? []) onPoll(p)
        return typeof end === 'function' ? await end() : end
      },
      side: async (peerId, body, signal) => {
        sides.push({ peerId, body, signal })
        return typeof end === 'function' ? await end() : end
      }
    }
  }
  const t = setup({
    peers,
    remotePending: (c, k, n, agent) => {
      pending.push([c, k, n])
      agents.push(agent)
    }
  })
  return { ...t, peerAsks: asks, peerSides: sides, pending, pendingAgents: agents, setEnd: (e: typeof end) => (end = e) }
}
const KEY32 = (id: string) => createHash('sha256').update(`own1:${id}`).digest('hex').slice(0, 32)

describe('AgentAsks.ask: a peer handle', () => {
  it('sends @reviewer@mac to the client with the qualified chain, the chat key and, for a mine peer, the chat id and title', async () => {
    const t = peerSetup()
    const reply = await t.asks.ask(owner({ chain: ['x', 'y@other'] }), { agent: '@Reviewer@MAC', message: 'check it' }, sig())
    expect(reply).toBe('peer reply')
    expect(t.runs).toHaveLength(0)
    expect(t.peerAsks).toHaveLength(1)
    expect(t.peerAsks[0].peerId).toBe('srv1')
    expect(t.peerAsks[0].body).toEqual({
      agent: 'reviewer',
      message: 'check it',
      from: { agent: 'a', chatKey: KEY32('src'), chatId: 'src', chatTitle: 'Login bug' },
      chain: ['x@own1', 'y@other', 'a@own1']
    })
  })

  it('a not-mine peer gets no chat id or title, and auto goes along when the owner is unattended', async () => {
    const t = peerSetup({ peer: outPeer({ mine: false }) })
    await t.asks.ask(owner({ auto: true }), { agent: 'reviewer@mac', message: 'm' }, sig())
    expect(t.peerAsks[0].body.from).toEqual({ agent: 'a', chatKey: KEY32('src') })
    expect(t.peerAsks[0].body.auto).toBe(true)
  })

  it('cleans the title: control characters and runs of whitespace collapse, trimmed, cut to the validator maximum', async () => {
    const t = peerSetup()
    t.store.get('src')!.title = `  Fix\n\tthe\u0007   login ${'x'.repeat(300)}`
    await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())
    const title = t.peerAsks[0].body.from.chatTitle!
    expect(title.startsWith('Fix the login xxx')).toBe(true)
    expect(title).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(title.length).toBeLessThanOrEqual(200)
  })

  it('a plain @reviewer stays local', async () => {
    const t = peerSetup()
    t.setAgents([agent('a'), agent('reviewer')])
    await t.asks.ask(owner(), { agent: '@reviewer', message: 'm' }, sig())
    expect(t.peerAsks).toHaveLength(0)
    expect(t.runs).toHaveLength(1)
  })

  it('an unknown label, an unknown agent and an empty label list every handle, local and peer, sorted', async () => {
    const t = peerSetup()
    const want = REFUSAL.unknown(['b', 'c', 'reviewer@mac', 'tester@mac'])
    expect(await reason(t.asks.ask(owner(), { agent: 'reviewer@nope', message: 'm' }, sig()))).toBe(want)
    expect(await reason(t.asks.ask(owner(), { agent: 'ghost@mac', message: 'm' }, sig()))).toBe(want)
    expect(await reason(t.asks.ask(owner(), { agent: 'x@', message: 'm' }, sig()))).toBe(want)
    expect(want).toContain('@reviewer@mac')
    expect(t.peerAsks).toHaveLength(0)
  })

  it('a handle with no peers wired is unknown, never a local ask', async () => {
    const t = setup()
    expect(await reason(t.asks.ask(owner(), { agent: 'b@mac', message: 'm' }, sig()))).toBe(REFUSAL.unknown(['b', 'c']))
    expect(t.runs).toHaveLength(0)
  })

  it('shares the per-turn count with local asks: the 11th ask of a turn is refused', async () => {
    const t = peerSetup()
    for (let i = 0; i < 5; i++) await t.asks.ask(owner(), { agent: 'b', message: 'm' }, sig())
    for (let i = 0; i < 5; i++) await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())
    expect(await reason(t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig()))).toBe(REFUSAL.perTurn)
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'm' }, sig()))).toBe(REFUSAL.perTurn)
  })

  it('shares the parallel count: a peer ask holds one of the three slots', async () => {
    const releases: (() => void)[] = []
    const t = peerSetup({ end: () => new Promise((r) => releases.push(() => r({ state: 'done', reply: 'ok' }))) })
    const held = [1, 2, 3].map(() => t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig()).catch(() => 'x'))
    await vi.waitFor(() => expect(t.peerAsks).toHaveLength(3))
    expect(await reason(t.asks.ask(owner(), { agent: 'b', message: 'm' }, sig()))).toBe(REFUSAL.parallel)
    releases.forEach((r) => r())
    await Promise.all(held)
  })

  it('a chain past the hop cap is refused here as tooDeep', async () => {
    const t = peerSetup()
    expect(await reason(t.asks.ask(owner({ chain: ['x', 'y', 'z'] }), { agent: 'reviewer@mac', message: 'm' }, sig()))).toBe(
      REFUSAL.tooDeep
    )
    expect(t.peerAsks).toHaveLength(0)
  })

  it('caps a long reply and reports an empty one as noText, with the handle', async () => {
    const t = peerSetup({ end: { state: 'done', reply: 'x'.repeat(ASK_REPLY_MAX + 10) } })
    expect(await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())).toBe('x'.repeat(ASK_REPLY_MAX) + REFUSAL.cut)
    t.setEnd({ state: 'done', reply: '' })
    expect(await t.asks.ask(owner({ turn: 't2' }), { agent: 'reviewer@mac', message: 'm' }, sig())).toBe(
      REFUSAL.noText({ name: 'reviewer', label: 'mac' })
    )
    expect(REFUSAL.noText({ name: 'reviewer', label: 'mac' })).toBe('@reviewer@mac finished without writing a reply.')
  })

  const who = { name: 'reviewer', label: 'mac' }
  const finals: [string, PeerFinal | PeerCallEnd, string][] = [
    ['gone', { gone: true }, REFUSAL.peerGone('mac')],
    ['revoked', { revoked: true }, REFUSAL.peerRefused('mac')],
    ['version', { version: true }, REFUSAL.peerVersion('mac')],
    ['restarted', { refusal: 'restarted' }, REFUSAL.peerRestarted('mac')],
    ['declined', { refusal: 'declined' }, REFUSAL.peerDeclined('mac')],
    ['cap', { refusal: 'cap' }, REFUSAL.peerCap('mac')],
    ['unattended', { refusal: 'unattended' }, REFUSAL.peerUnattended('mac')],
    ['notExposed', { refusal: 'notExposed' }, REFUSAL.peerRefused('mac')],
    ['unknown', { refusal: 'unknown' }, REFUSAL.peerRefused('mac')],
    ['inChain', { refusal: 'inChain' }, REFUSAL.inChain(who)],
    ['tooDeep', { refusal: 'tooDeep' }, REFUSAL.tooDeep],
    ['busy refusal', { refusal: 'busy' }, REFUSAL.busy(who)],
    ['busy state', { state: 'busy' }, REFUSAL.busy(who)],
    ['noConversation', { refusal: 'noConversation' }, REFUSAL.noConversation(who)],
    ['broken', { refusal: 'broken' }, REFUSAL.broken(who)],
    ['stopped', { state: 'stopped' }, REFUSAL.stopped(who)],
    ['limited', { state: 'limited', resetsAt: 1_700_000_000_000 }, REFUSAL.limited(who, 1_700_000_000_000)],
    ['failed', { state: 'failed' }, REFUSAL.failed(who)]
  ]
  it.each(finals)('maps %s to its sentence', async (_n, end, text) => {
    const t = peerSetup({ end })
    expect(await reason(t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig()))).toBe(text)
  })

  it('a thrown client error never leaks: failed, or stopped when the call was aborted', async () => {
    const t = peerSetup({
      end: async () => {
        throw new Error('/secret/path')
      }
    })
    expect(await reason(t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig()))).toBe(REFUSAL.failed(who))
    const ctl = new AbortController()
    ctl.abort()
    expect(await reason(t.asks.ask(owner({ turn: 't2' }), { agent: 'reviewer@mac', message: 'm' }, ctl.signal))).toBe(REFUSAL.stopped(who))
  })

  it('a waiting poll raises the owner chat count by its pending, other polls and the final lower it to 0, under one key', async () => {
    const t = peerSetup({
      polls: [
        poll({ state: 'working' }),
        poll({ state: 'waiting', pending: 2 }),
        poll({ state: 'waiting', pending: 0 }),
        poll({ state: 'working' })
      ]
    })
    await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())
    expect(t.pending.map((p) => p[2])).toEqual([0, 2, 1, 0, 0])
    expect(new Set(t.pending.map((p) => p[1])).size).toBe(1)
    expect(new Set(t.pending.map((p) => p[0]))).toEqual(new Set(['src']))
    expect(new Set(t.pendingAgents)).toEqual(new Set(['a']))
  })

  it('clears the count when the call throws', async () => {
    const t = peerSetup({
      polls: [poll({ state: 'waiting', pending: 1 })],
      end: async () => {
        throw new Error('x')
      }
    })
    await reason(t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig()))
    expect(t.pending.at(-1)![2]).toBe(0)
  })

  it('pushes the live peerAsk state on each poll and once more with the final state', async () => {
    const t = peerSetup({ polls: [poll({ state: 'waiting', pending: 2 })] })
    await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())
    const pa = t.pushes.filter((p) => p.kind === 'peerAsk')
    expect(pa).toHaveLength(2)
    expect(pa[0]).toMatchObject({ chatId: 'src', agent: 'reviewer@mac', state: 'waiting', pending: 2, peerChatId: 'remote-chat' })
    expect(pa[1]).toMatchObject({ chatId: 'src', agent: 'reviewer@mac', state: 'done', pending: 0, peerChatId: 'remote-chat' })
    expect((pa[0] as { key: string }).key).toBe((pa[1] as { key: string }).key)
  })

  it('passes the call signal on, so a stop of the asking chat reaches the client', async () => {
    const t = peerSetup()
    const ctl = new AbortController()
    await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, ctl.signal)
    expect(t.peerAsks[0].signal).toBe(ctl.signal)
  })

  it('an already aborted call is stopped before it spends a per-turn ask', async () => {
    const t = peerSetup()
    const ctl = new AbortController()
    ctl.abort()
    expect(await reason(t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, ctl.signal))).toBe(
      REFUSAL.stopped({ name: 'reviewer', label: 'mac' })
    )
    expect(t.peerAsks).toHaveLength(0)
    for (let i = 0; i < 10; i++) await t.asks.ask(owner(), { agent: 'reviewer@mac', message: 'm' }, sig())
  })

  it('a side run cannot ask a peer either', async () => {
    const t = peerSetup()
    expect(await reason(t.asks.ask(owner({ side: { chatId: 'src', entryId: 'e' } }), { agent: 'reviewer@mac', message: 'm' }, sig()))).toBe(
      REFUSAL.sideRunAsk
    )
  })
})

describe('AgentAsks.sideAsk: a peer handle', () => {
  const who = { name: 'reviewer', label: 'mac' }
  it('sends the question to client.side with the asker and chat key, and returns the answer', async () => {
    const t = peerSetup()
    expect(await t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q?' }, sig())).toBe('peer reply')
    expect(t.peerSides[0].body).toEqual({ agent: 'reviewer', question: 'q?', from: { agent: 'a', chatKey: KEY32('src') } })
    expect(t.sides).toHaveLength(0)
  })
  it('maps the finals with the side sentences', async () => {
    const t = peerSetup({ end: { state: 'stopped' } })
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.sideStopped(who))
    t.setEnd({ state: 'failed' })
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.sideFailed(who))
    t.setEnd({ state: 'busy' })
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.sideLimit(who))
    t.setEnd({ refusal: 'noConversation' })
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.noConversation(who))
    t.setEnd({ gone: true })
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.peerGone('mac'))
    t.setEnd({ state: 'done', reply: '' })
    expect(await t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig())).toBe(REFUSAL.sideNoText(who))
  })
  it('an unknown label lists the handles', async () => {
    const t = peerSetup()
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@nope', question: 'q' }, sig()))).toBe(
      REFUSAL.unknown(['b', 'c', 'reviewer@mac', 'tester@mac'])
    )
  })
  it('shares the per-turn count', async () => {
    const t = peerSetup()
    for (let i = 0; i < 10; i++) await t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig())
    expect(await reason(t.asks.sideAsk(owner(), { agent: 'reviewer@mac', question: 'q' }, sig()))).toBe(REFUSAL.perTurn)
  })
})

describe('AgentAsks: held replies', () => {
  const held = (over: Partial<InboundPeer> = {}) => peerOf({ sendWithoutOk: false, ...over })
  /** A hold the test answers by hand; remembers what it was asked to hold. */
  function holder() {
    const calls: { chatId: string; o: { to: string; text: string; agent: string; signal: AbortSignal } }[] = []
    let answer: (a: HeldAnswer) => void = () => {}
    const hold: NonNullable<AgentAsksDeps['holdReply']> = (chatId, o) => {
      calls.push({ chatId, o })
      return new Promise<HeldAnswer>((resolve) => {
        answer = resolve
        o.signal.addEventListener('abort', () => resolve({ stopped: true }))
      })
    }
    return { hold, calls, answer: (a: HeldAnswer) => answer(a) }
  }

  it('a not-mine peer without send-without-OK holds the done reply and does not finish until answered', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    const states: unknown[] = []
    let done = false
    const p = t.asks.runForPeer(held(), bodyOf(), sig(), (s) => states.push(s)).then((r) => ((done = true), r))
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    const chatId = [...t.store.values()].find((c) => c.asked)!.id
    expect(h.calls[0]).toMatchObject({ chatId, o: { to: 'bob', text: 'done', agent: 'b' } })
    // The asker's poll says waiting, with the held card counted.
    expect(states.at(-1)).toEqual({ state: 'waiting', pending: 1, chatId })
    await new Promise((r) => setTimeout(r, 5))
    expect(done).toBe(false)
    h.answer({ send: 'done' })
    expect(await p).toEqual({ state: 'done', reply: 'done' })
  })
  it('Send with edited text finishes with the edited text', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    const p = t.asks.runForPeer(held(), bodyOf(), sig(), () => {})
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    h.answer({ send: 'edited by the owner' })
    expect(await p).toEqual({ state: 'done', reply: 'edited by the owner' })
  })
  it('Decline finishes with the declined refusal', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    const p = t.asks.runForPeer(held(), bodyOf(), sig(), () => {})
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    h.answer({ declined: true })
    expect(await p).toEqual({ refusal: 'declined' })
  })
  it('an abort while held finishes stopped', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    const ctl = new AbortController()
    const p = t.asks.runForPeer(held(), bodyOf(), ctl.signal, () => {})
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    ctl.abort()
    expect(await p).toEqual({ state: 'stopped' })
  })
  it('a mine peer with send-without-OK finishes at once, with no hold', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    expect(await t.asks.runForPeer(peerOf({ mine: true, sendWithoutOk: true }), bodyOf(), sig(), () => {})).toEqual({
      state: 'done',
      reply: 'done'
    })
    expect(await t.asks.runForPeer(peerOf({ sendWithoutOk: true }), bodyOf({ askId: 'k2' }), sig(), () => {})).toEqual({
      state: 'done',
      reply: 'done'
    })
    expect(h.calls).toHaveLength(0)
  })
  it('a mine peer whose switch is off is held too', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    const p = t.asks.runForPeer(held({ mine: true }), bodyOf(), sig(), () => {})
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    h.answer({ send: 'done' })
    await p
  })
  it('only a done outcome is held: a busy, failed or limited end goes through', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    t.setOutcome({ kind: 'error' })
    expect(await t.asks.runForPeer(held(), bodyOf(), sig(), () => {})).toEqual({ state: 'failed' })
    t.setOutcome({ kind: 'busy' })
    expect(await t.asks.runForPeer(held(), bodyOf(), sig(), () => {})).toEqual({ state: 'busy' })
    expect(h.calls).toHaveLength(0)
  })
  it('without a hold wired, a reply that needs the OK fails closed and is never sent', async () => {
    const t = setup({ peerOwner: owner0() })
    expect(await t.asks.runForPeer(held(), bodyOf(), sig(), () => {})).toEqual({ state: 'failed' })
  })
  it('a hold that cannot be stored fails, never sends', async () => {
    const t = setup({ peerOwner: owner0(), holdReply: () => Promise.reject(new Error('/disk/full')) })
    expect(await t.asks.runForPeer(held(), bodyOf(), sig(), () => {})).toEqual({ state: 'failed' })
  })
  it('holds a side answer the same way, and reports waiting', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    t.store.set('pc', {
      id: 'pc',
      agentName: 'b',
      sessionId: null,
      cwd: '/s',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: 'p1', label: 'bob', mine: false }, chatKey: KEY }
    })
    const states: unknown[] = []
    const p = t.asks.sideForPeer(held(), sideBodyOf(), sig(), undefined, (s) => states.push(s))
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    expect(h.calls[0]).toMatchObject({ chatId: 'pc', o: { to: 'bob', text: 'side answer', agent: 'b' } })
    expect(states.at(-1)).toEqual({ state: 'waiting', pending: 1, chatId: 'pc' })
    h.answer({ send: 'side, edited' })
    expect(await p).toEqual({ state: 'done', reply: 'side, edited' })
  })
  it('a side answer declined or stopped ends like an ask', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    t.store.set('pc', {
      id: 'pc',
      agentName: 'b',
      sessionId: null,
      cwd: '/s',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: 'p1', label: 'bob', mine: false }, chatKey: KEY }
    })
    const a = t.asks.sideForPeer(held(), sideBodyOf(), sig())
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    h.answer({ declined: true })
    expect(await a).toEqual({ refusal: 'declined' })
    const ctl = new AbortController()
    const b = t.asks.sideForPeer(held(), sideBodyOf({ sideId: 's2' }), ctl.signal)
    await vi.waitFor(() => expect(h.calls).toHaveLength(2))
    ctl.abort()
    expect(await b).toEqual({ state: 'stopped' })
  })
  it('a side answer with a mine peer and the switch on is not held', async () => {
    const h = holder()
    const t = setup({ peerOwner: owner0(), holdReply: h.hold })
    t.store.set('pc', {
      id: 'pc',
      agentName: 'b',
      sessionId: null,
      cwd: '/s',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: 'p1', label: 'bob', mine: true }, chatKey: KEY }
    })
    expect(await t.asks.sideForPeer(peerOf({ mine: true }), sideBodyOf(), sig())).toEqual({ state: 'done', reply: 'side answer' })
    expect(h.calls).toHaveLength(0)
  })
})

it('private local asks omit private text and retain ordinary asks', async () => {
  const t = setup()
  t.addAsked()
  t.store.get('src')!.private = true
  await expect(t.asks.ask(owner(), { agent: 'b', message: 'private-local-ask-secret' }, sig())).rejects.toThrow('This chat is private')
  await expect(t.asks.sideAsk(owner(), { agent: 'b', question: 'private-local-side-secret' }, sig())).rejects.toThrow(
    'This chat is private'
  )
  t.store.get('src')!.private = undefined
  await t.asks.ask(owner(), { agent: 'b', message: 'ordinary-local-ask-text' }, sig())
  await t.asks.sideAsk(owner(), { agent: 'b', question: 'ordinary-local-side-text' }, sig())
  const sent = JSON.stringify([t.runs, t.sides])
  expect(sent).not.toContain('private-local-ask-secret')
  expect(sent).not.toContain('private-local-side-secret')
  expect(sent).toContain('ordinary-local-ask-text')
  expect(sent).toContain('ordinary-local-side-text')
})
