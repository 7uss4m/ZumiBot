import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InputRequest } from '@zumibot/shared/terminalInput'
import { INPUT_PENDING_PER_TURN, InputRequests } from '../../src/core/terminalInput/inputRequests'

const owner = (chatId = 'c', turnId = 't') => ({ chatId, turnId, agent: () => 'agent' })
const sudo = { program: 'sudo' as const, prompt: '[sudo] password for sam: ', command: 'sudo apt install jq' }

const setup = (waitMs = 600000) => {
  const cards: InputRequest[] = []
  let id = 0
  const requests = new InputRequests({ waitMs, now: () => 1000, newId: () => `r${++id}` })
  const unregister = requests.registerTurn('t', async (r) => void cards.push({ ...r }))
  return { requests, cards, unregister }
}

describe('InputRequests', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('shows a pending card, then hands the answer to the waiter and never puts it in a card', async () => {
    const { requests, cards } = setup()
    const outcome = requests.ask(owner(), sudo, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(cards[0]).toMatchObject({
      id: 'r1',
      chatId: 'c',
      turnId: 't',
      agent: 'agent',
      kind: 'secret',
      program: 'sudo',
      prompt: '[sudo] password for sam:',
      command: 'sudo apt install jq',
      status: 'pending'
    })
    expect(requests.pendingIds('c')).toEqual(['r1'])
    expect(requests.answer('c', 'r1', 'hunter2')).toBe(true)
    expect(await outcome).toEqual({ ok: true, value: 'hunter2' })
    expect(cards[1]).toMatchObject({ status: 'answered' })
    expect(JSON.stringify(cards)).not.toContain('hunter2')
    expect(requests.answer('c', 'r1', 'again')).toBe(false)
  })

  it('a git username prompt is visible text, a passphrase is secret', async () => {
    const { requests, cards } = setup()
    void requests.ask(owner(), { program: 'git', prompt: "Username for 'https://github.com': " }, new AbortController().signal)
    void requests.ask(
      owner(),
      { program: 'ssh', prompt: "Enter passphrase for key '/home/sam/.ssh/id_ed25519': " },
      new AbortController().signal
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(cards.map((c) => c.kind)).toEqual(['text', 'secret'])
  })

  it('cancel, another chat, expiry and abort', async () => {
    const { requests, cards } = setup(1000)
    const a = requests.ask(owner(), sudo, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(requests.answer('other', 'r1', 'x')).toBe(false)
    expect(requests.answer('c', 'r1', null)).toBe(true)
    expect(await a).toEqual({ ok: false, status: 'cancelled' })
    const b = requests.ask(owner(), sudo, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await b).toEqual({ ok: false, status: 'expired' })
    const abort = new AbortController()
    const c = requests.ask(owner(), sudo, abort.signal)
    await vi.advanceTimersByTimeAsync(0)
    abort.abort()
    expect(await c).toEqual({ ok: false, status: 'interrupted' })
    expect(cards.filter((x) => x.status !== 'pending').map((x) => x.status)).toEqual(['cancelled', 'expired', 'interrupted'])
  })

  it('refuses a turn with no card, and more than a few at once', async () => {
    const { requests } = setup()
    expect(await requests.ask(owner('c', 'nobody'), sudo, new AbortController().signal)).toEqual({ ok: false, status: 'unavailable' })
    for (let i = 0; i < INPUT_PENDING_PER_TURN; i++) void requests.ask(owner(), sudo, new AbortController().signal)
    expect(await requests.ask(owner(), sudo, new AbortController().signal)).toEqual({ ok: false, status: 'unavailable' })
  })

  it('unregistering the turn and stopChat end what waits', async () => {
    const { requests, unregister } = setup()
    const a = requests.ask(owner(), sudo, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    unregister()
    expect(await a).toEqual({ ok: false, status: 'interrupted' })
    requests.registerTurn('t', async () => {})
    const b = requests.ask(owner(), sudo, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(0)
    requests.stopChat('c')
    expect(await b).toEqual({ ok: false, status: 'interrupted' })
  })

  it('a link is a card with nothing to answer', async () => {
    const { requests, cards } = setup()
    expect(await requests.link(owner(), 'https://github.com/login/device')).toBe(true)
    expect(cards[0]).toMatchObject({ kind: 'link', url: 'https://github.com/login/device', status: 'link' })
    expect(requests.pendingIds('c')).toEqual([])
    expect(await requests.link(owner('c', 'nobody'), 'https://x.test')).toBe(false)
  })
})
