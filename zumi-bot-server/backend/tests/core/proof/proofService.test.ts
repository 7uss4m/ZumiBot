import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { engineCaps } from '@zumibot/shared/engine'
import type { TurnEnd } from '@zumibot/shared/notify'
import { PROOF, type ProofManifest, type TodoProof } from '@zumibot/shared/proof'
import type { TodoItem } from '@zumibot/shared/todos'
import type { ChatMeta } from '@zumibot/shared/types'
import { ProofService, type ProofDeps } from '../../../src/core/proof/proofService'
import { ProofStore } from '../../../src/core/proof/proofStore'

let dir: string
let store: ProofStore
let cards: Map<string, TodoItem>
let chats: Map<string, ChatMeta>
let sent: { chatId: string; text: string; id: string }[]
let queue: string[]
let stopped: string[]
let staged: string[]
let ports: Record<string, number[]>
let marks: string[]
let service: ProofService
const checks = { follows: vi.fn(async () => false), rerun: vi.fn(async () => true) }
let d: ProofDeps
let submitted: (v: 'sent' | 'queued') => void

const manifest: ProofManifest = { v: 1, width: 1280, height: 800, durationMs: 12_000, pointer: [], skips: [] }
const chat = (id: string, more: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id, agentName: 'dev', cwd: join(dir, 'tree'), task: { todoId: 'card' }, worktree: { path: 'x' }, ...more }) as unknown as ChatMeta
const card = (more: Partial<TodoItem> = {}): TodoItem =>
  ({
    id: 'card',
    text: 'Add a filter',
    done: null,
    removed: null,
    status: 'review',
    recordProof: true,
    task: { chatId: 'chat', agent: 'dev', review: null },
    ...more
  }) as unknown as TodoItem
const end = (more: Partial<TurnEnd> = {}): TurnEnd => ({ chatId: 'chat', agent: 'dev', outcome: 'ok', reply: 'done', ...more }) as TurnEnd
const proof = (): TodoProof => cards.get('card')!.proof!
const metaPush = (more: Partial<ChatMeta>) => service.chatPush({ chatId: 'chat', kind: 'meta', meta: chat('chat', more) })

/** The proof turn begins and declares two steps; returns its hooks. */
function film() {
  metaPush({ inFlight: true, proofTurn: true })
  const hooks = service.hooks('chat', proof().id)!
  hooks.started(['Open', 'Add filter'])
  return hooks
}
async function clip(hooks: ReturnType<typeof film>) {
  await writeFile(join(hooks.dir, 'clip.mp4'), 'clip')
  await hooks.finished({ kind: 'clip', manifest, steps: [{ atMs: 0 }, { atMs: 5000 }] })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-proof-'))
  await mkdir(join(dir, 'tree'))
  store = new ProofStore(dir)
  cards = new Map([['card', card()]])
  chats = new Map([['chat', chat('chat')]])
  sent = []
  queue = []
  stopped = []
  staged = []
  ports = { chat: [3000], other: [4000] }
  marks = []
  checks.follows.mockReset().mockResolvedValue(false)
  checks.rerun.mockReset().mockResolvedValue(true)
  d = {
    store,
    todos: {
      card: async (id) => {
        const c = cards.get(id)
        if (!c || c.removed !== null) throw new Error('This to-do was removed.')
        return c
      },
      setProof: async (id, p) => {
        const c = await d.todos.card(id)
        const { proof: _old, ...rest } = c
        const next = (p ? { ...rest, proof: p } : rest) as TodoItem
        cards.set(id, next)
        return next
      },
      userSetRecordProof: async (id, on) => {
        const next = { ...(await d.todos.card(id)), recordProof: on ? (true as const) : undefined }
        cards.set(id, next)
        return next
      },
      userStatus: vi.fn(async () => {}),
      withProof: async () => [...cards.values()].filter((c) => c.proof)
    },
    chat: async (id) => chats.get(id) ?? null,
    engineOf: async () => 'claude',
    submit: (chatId, text, id) => {
      sent.push({ chatId, text, id })
      queue.push(id)
      return new Promise((r) => (submitted = r))
    },
    unqueue: vi.fn(async (_chat, id) => {
      const had = queue.includes(id)
      queue = queue.filter((q) => q !== id)
      return had
    }),
    running: () => false,
    stop: (id) => void stopped.push(id),
    waiting: () => 0,
    ports: async (id) => ports[id] ?? [],
    treeMark: async () => marks.shift() ?? 'same',
    isDir: async (p) => existsSync(p),
    archived: () => false,
    checks,
    ffmpeg: async () => '/bin/ffmpeg',
    cutFrame: async (_f, _clip, atMs, out) => {
      await writeFile(out, `frame ${atMs}`)
      return true
    },
    stage: async (path) => {
      staged.push(await readFile(path, 'utf8'))
      return { ok: true, attachment: { id: `staged-${staged.length}` } as never }
    },
    now: () => 1
  }
  service = new ProofService(d)
})
afterEach(async () => {
  vi.useRealTimers()
  await service.shutdown()
  await rm(dir, { recursive: true, force: true })
})

describe('when a proof starts', () => {
  it('needs the switch, a good end, and an ended goal', async () => {
    cards.set('card', card({ recordProof: undefined }))
    await service.workEnded(end(), false)
    cards.set('card', card())
    await service.workEnded(end({ outcome: 'error' }), false)
    await service.workEnded(end({ outcome: 'stopped' }), false)
    await service.workEnded(end(), true)
    expect(sent).toEqual([])
    await service.workEnded(end(), false)
    expect(sent).toHaveLength(1)
    expect(proof()).toMatchObject({ state: 'recording', chatId: 'chat', host: await store.host() })
    expect(sent[0]!.id).toBe(proof().id)
  })

  it.each(['passed', 'gaveUp', 'stopped', 'notRun'] as const)('waits for the check, then films whatever its result (%s)', async (how) => {
    checks.follows.mockResolvedValue(true)
    await service.workEnded(end(), false)
    expect(sent).toEqual([])
    await service.checkEnded('chat', how, false)
    expect(sent).toHaveLength(1)
  })

  it('two quick work turns queue one proof', async () => {
    await Promise.all([service.workEnded(end(), false), service.workEnded(end(), false)])
    await service.workEnded(end(), false)
    expect(sent).toHaveLength(1)
  })

  it('never on its own for an open question, an attempt or an Autopilot card', async () => {
    cards.set('card', card({ questions: [{ id: 'q', text: '?', answer: null }] as never }))
    await service.workEnded(end(), false)
    cards.set('card', card())
    chats.set('chat', chat('chat', { attempt: {} as never }))
    await service.workEnded(end(), false)
    chats.set('chat', chat('chat', { autopilot: { runId: 'r', key: 'k' } }))
    await service.workEnded(end(), false)
    expect(sent).toEqual([])
  })

  it('a check started by the proof itself starts no other proof', async () => {
    await service.workEnded(end(), false)
    marks = ['after']
    const hooks = film()
    await clip(hooks)
    marks = ['changed']
    await service.turnEnded(end({ proof: true }))
    expect(proof()).toMatchObject({ state: 'ready', filesChanged: true })
    expect(checks.rerun).toHaveBeenCalledWith('chat')
    await service.checkEnded('chat', 'passed', true)
    expect(sent).toHaveLength(1)
  })

  it('says so when the engine has no browser or process tools, without a turn', async () => {
    d.caps = () => ({ ...engineCaps('claude'), processes: false })
    await service.workEnded(end(), false)
    expect(sent).toEqual([])
    expect(proof()).toMatchObject({ state: 'none', reason: 'noTools' })
  })
})

describe('work after a proof', () => {
  it('marks the clip as old; the proof turn itself does not', async () => {
    await service.workEnded(end(), false)
    await clip(film())
    await service.turnEnded(end({ proof: true }))
    metaPush({ inFlight: false })
    expect(proof().stale).toBeUndefined()
    metaPush({ inFlight: true })
    await vi.waitFor(() => expect(proof().stale).toBe(true))
  })

  it('takes back a proof still in the queue and shows the earlier clip', async () => {
    await service.workEnded(end(), false)
    await clip(film())
    await service.turnEnded(end({ proof: true }))
    const first = proof().id
    await service.record('card')
    expect(proof().state).toBe('recording')
    await service.workStarted('chat')
    expect(proof()).toMatchObject({ id: first, state: 'ready', stale: true })
    expect(await store.file('card', first, 'clip.mp4')).not.toBeNull()
  })
})

describe('the address', () => {
  it('is only a page of an app this chat runs', async () => {
    await service.workEnded(end(), false)
    const { allow } = film()
    for (const ok of ['http://localhost:3000/x', 'http://127.0.0.1:3000', 'https://[::1]:3000/']) expect(await allow(ok), ok).toBeNull()
    for (const no of [
      'http://localhost:4000', // another chat's process
      'http://example.com:3000',
      'http://localhost.example.com:3000',
      'http://user:pw@localhost:3000',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'nonsense'
    ])
      expect(await allow(no), no).toEqual(expect.any(String))
    ports.chat = []
    expect(await allow('http://localhost:3000')).toContain('3000')
  })
})

describe('the result', () => {
  it('shows every step as it went: a failed one fails the proof, an unmarked one was not reached', async () => {
    await service.workEnded(end(), false)
    const hooks = film()
    hooks.step(1, 'start')
    hooks.step(1, 'failed', 'No button')
    hooks.step(2, 'start')
    await clip(hooks)
    await service.turnEnded(end({ proof: true }))
    expect(proof()).toMatchObject({
      state: 'failed',
      kind: 'clip',
      durationMs: 12_000,
      steps: [
        { title: 'Open', state: 'failed', note: 'No button', atMs: 0 },
        { title: 'Add filter', state: 'notReached', atMs: 5000 }
      ]
    })
    expect(await store.file('card', proof().id, 'manifest.json')).not.toBeNull()
  })

  it('gives the agent’s reason, or why the browser refused', async () => {
    await service.workEnded(end(), false)
    film().none('A library has no screen')
    await service.turnEnded(end({ proof: true }))
    expect(proof()).toMatchObject({ state: 'none', reason: 'other', said: 'A library has no screen' })
    for (const [code, reason] of [
      ['browser_busy', 'browserBusy'],
      ['vault_unreadable', 'vault']
    ] as const) {
      await service.record('card')
      metaPush({ inFlight: true, proofTurn: true })
      service.hooks('chat', proof().id)!.refused!(code)
      await service.turnEnded(end({ proof: true }))
      expect(proof()).toMatchObject({ state: 'none', reason })
    }
  })

  it('never leaves "recording" behind: a stopped turn, a turn with no browser, a send that fails, one that never ran', async () => {
    await service.workEnded(end(), false)
    film()
    await service.turnEnded(end({ proof: true, outcome: 'stopped' }))
    expect(proof()).toMatchObject({ state: 'none', reason: 'stopped' })
    await service.record('card')
    metaPush({ inFlight: true, proofTurn: true })
    await service.turnEnded(end({ proof: true }))
    expect(proof()).toMatchObject({ state: 'none', reason: 'noBrowser' })
    await service.record('card')
    submitted('sent')
    await vi.waitFor(() => expect(proof()).toMatchObject({ state: 'none', reason: 'stopped' }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    d.submit = async () => Promise.reject(new Error('full'))
    await service.record('card')
    await vi.waitFor(() => expect(proof()).toMatchObject({ state: 'none', reason: 'stopped' }))
  })

  it('a clip that cannot be kept is no proof', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await service.workEnded(end(), false)
    await clip(film())
    await rm(join(dir, 'proofs', 'card'), { recursive: true })
    await service.turnEnded(end({ proof: true }))
    expect(proof()).toMatchObject({ state: 'none', reason: 'other' })
  })

  it.each([
    [1, 'approval'],
    [0, 'timeLimit']
  ])('stops the turn after ten minutes (%i approvals waiting: %s)', async (waiting, reason) => {
    d.waiting = () => waiting
    await store.host()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await service.workEnded(end(), false)
    film()
    vi.advanceTimersByTime(PROOF.turnMs)
    expect(stopped).toEqual(['chat'])
    await service.turnEnded(end({ proof: true, outcome: 'stopped' }))
    expect(proof()).toMatchObject({ state: 'none', reason })
  })
})

describe('the button', () => {
  it('needs a finished card whose worktree is still there, and never makes one', async () => {
    expect(await service.canRecord(card())).toBe(true)
    expect(await service.canRecord(card({ status: 'progress' }))).toBe(false)
    expect(await service.canRecord(card({ task: undefined }))).toBe(false)
    chats.set('chat', chat('chat', { worktree: undefined }))
    expect(await service.canRecord(card())).toBe(false)
    chats.set('chat', chat('chat'))
    await rm(join(dir, 'tree'), { recursive: true })
    await expect(service.record('card')).rejects.toThrow('worktree is gone')
    expect(existsSync(join(dir, 'tree'))).toBe(false)
    expect(sent).toEqual([])
  })

  it('leaves the clip of a chat that lives on another server alone', async () => {
    const old = {
      id: 'old',
      at: 1,
      chatId: 'chat',
      host: await store.host(),
      state: 'ready',
      kind: 'clip',
      durationMs: 1000,
      steps: []
    } as const
    cards.set('card', card({ proof: { ...old, steps: [] } }))
    const peer = { id: 'p', label: 'VPS', url: null, dir: 'out' } as const
    chats.set('chat', chat('chat', { teleport: { state: 'away', id: 't', peer, at: 1 } }))
    expect(await service.canRecord(cards.get('card')!)).toBe(false)
    await expect(service.record('card')).rejects.toThrow('another server')
    await service.workEnded(end(), false)
    expect(sent).toEqual([])
    expect(proof()).toEqual(old)
    chats.set('chat', chat('chat', { teleport: { state: 'here', id: 't', peer, at: 1 } }))
    expect(await service.canRecord(cards.get('card')!)).toBe(true)
  })
})

describe('send back', () => {
  const reply = vi.fn(async () => {})
  beforeEach(async () => {
    reply.mockClear()
    await service.workEnded(end(), false)
    await clip(film())
    await service.turnEnded(end({ proof: true }))
  })

  it('sends the moment, its step and its frame, cut here', async () => {
    await service.sendBack('card', proof().id, 7200, ' Wrong colour ', reply)
    expect(reply).toHaveBeenCalledWith('card', 'At 0:07, step 2 (Add filter): Wrong colour', ['staged-1'])
    expect(staged).toEqual(['frame 7200'])
    const clipFile = (await store.file('card', proof().id, 'clip.mp4'))!
    expect((await import('node:fs')).readdirSync(dirname(clipFile)).filter((f) => f.startsWith('moment'))).toEqual([])
    expect(d.todos.userStatus).not.toHaveBeenCalled()
  })

  it('takes the last frame at the end, and moves a done card back to review first', async () => {
    cards.set('card', { ...cards.get('card')!, done: { at: 1 } as never })
    await service.sendBack('card', proof().id, 12_000, 'x', reply)
    expect(staged).toEqual([`frame ${12_000 - 40}`])
    expect(d.todos.userStatus).toHaveBeenCalledWith('card', 'review')
  })

  it('refuses an old proof, an empty text and a missing picture, sending nothing', async () => {
    await expect(service.sendBack('card', 'old', 0, 'x', reply)).rejects.toThrow('replaced')
    await expect(service.sendBack('card', proof().id, 0, '  ', reply)).rejects.toThrow('empty')
    d.cutFrame = async () => false
    await expect(service.sendBack('card', proof().id, 0, 'x', reply)).rejects.toThrow('could not be read')
    expect(reply).not.toHaveBeenCalled()
  })

  it('uses the step’s own picture when there is no clip', async () => {
    const p = proof()
    await writeFile(join(dir, 'proofs', 'card', p.id, 'step-2.jpg'), 'picture 2')
    await d.todos.setProof('card', { ...p, kind: 'pictures' })
    await service.sendBack('card', p.id, 6000, 'x', reply)
    expect(staged).toEqual(['picture 2'])
  })
})

describe('the files’ life', () => {
  const filmOne = async () => {
    await service.workEnded(end(), false)
    await clip(film())
    await service.turnEnded(end({ proof: true }))
  }
  const folder = () => existsSync(join(dir, 'proofs', 'card'))

  it('a removed card loses its clip after a minute; Undo before that keeps it', async () => {
    await filmOne()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const live = cards.get('card')!
    cards.set('card', { ...live, removed: 5 as never })
    await service.cardsChanged()
    vi.advanceTimersByTime(59_000)
    cards.set('card', live)
    await service.cardsChanged()
    vi.advanceTimersByTime(60_000)
    expect(folder()).toBe(true)
    cards.set('card', { ...live, removed: 5 as never })
    await service.cardsChanged()
    vi.advanceTimersByTime(60_000)
    vi.useRealTimers()
    await vi.waitFor(() => expect(folder()).toBe(false))
    // Restored later than that: no player with nothing in it.
    cards.set('card', live)
    await service.cardsChanged()
    expect(cards.get('card')!.proof).toBeUndefined()
  })

  it('start-up ends this machine’s recordings, takes back their message, and leaves another machine’s alone', async () => {
    const host = await store.host()
    const p: TodoProof = { id: 'p1', at: 1, chatId: 'chat', host, state: 'recording', kind: null, durationMs: 0, steps: [] }
    cards.set('card', card({ proof: p }))
    cards.set('far', card({ id: 'far', proof: { ...p, id: 'p2', host: 'elsewhere' } }))
    queue = ['p1']
    await mkdir(join(dir, 'proofs', 'lost', 'x'), { recursive: true })
    await service.start()
    expect(proof()).toMatchObject({ state: 'none', reason: 'restarted' })
    expect(queue).toEqual([])
    expect(cards.get('far')!.proof!.state).toBe('recording')
    expect(existsSync(join(dir, 'proofs', 'lost'))).toBe(false)
  })

  it('a shutdown settles what is being filmed', async () => {
    await service.workEnded(end(), false)
    film()
    await service.shutdown()
    expect(proof()).toMatchObject({ state: 'none', reason: 'restarted' })
    await service.workEnded(end(), false)
    expect(sent).toHaveLength(1)
  })
})
