import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CI_FIX_MAX, DEFAULT_NIGHT_SHIFT, PR_GRACE_MS, type NightShiftSettings, type ShiftRecord } from '@zumibot/shared/nightShift'
import type { TodoItem, TodoStatus } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPr, PrCheck } from '@zumibot/shared/types'
import { DEFAULT_BRANCH, DirtyRefusal } from '../../../src/core/github/pullRequests'
import { NIGHT_SHIFT_FILE, NightShiftStore } from '../../../src/core/nightShift/nightShiftStore'
import { NightShift, type NightShiftDeps } from '../../../src/core/nightShift/nightShift'
import { NUDGE_TEXT, PR_FOOTER } from '../../../src/core/nightShift/shiftPrs'
import type { SubmitVia } from '../../../src/core/todos/taskCards'

const H = 3_600_000
// Berlin is UTC+1 in November, so 01:00 local is 00:00 UTC.
const at = (h: number, d = 29): number => Date.UTC(2026, 10, d, h - 1)
const SHIFT = 'shift-1'

const settings = (over: Partial<NightShiftSettings> = {}): NightShiftSettings => ({ ...DEFAULT_NIGHT_SHIFT, enabled: true, ...over })
const failing = (...names: string[]): ChatPr => ({
  number: 7,
  url: 'https://example.test/pull/7',
  state: 'open',
  branch: 'zumibot/a',
  at: 0,
  checks: { status: 'failing', total: names.length, pending: 0, failing: names.map((name) => ({ name, conclusion: 'FAILURE' }) as PrCheck) }
})

let store: NightShiftStore
let clock: number
let board: TodoItem[]
let chats: Map<string, ChatMeta>
let calls: string[]
let sent: { chatId: string; text: string; via: SubmitVia }[]
let checks: { chatId: string; name: string; via?: SubmitVia }[]
let watches: { meta: ChatMeta; graceMs: number }[]
let logs: string[]
let createErr: Error | null
let pushErr: Error | null
let draftRefusal: string | undefined
let ns: NightShift
let ids: number

const card = (over: Partial<TodoItem> = {}): TodoItem =>
  ({
    id: 'a',
    text: 'card a',
    group: null,
    from: { chatId: null, turn: '', itemId: null, label: '', at: 0 },
    addedBy: 'user',
    done: null,
    removed: null,
    last: { action: 'added', by: 'user', at: 0 },
    rev: 1,
    updatedAt: 1,
    priority: 'medium',
    assignee: 'dev',
    folder: '/w',
    status: 'review',
    task: { agent: 'dev', chatId: 'c-a', at: 0, review: null },
    shift: { id: SHIFT, at: at(1) },
    ...over
  }) as TodoItem

const meta = (id: string, over: Partial<ChatMeta> = {}): ChatMeta => ({ id, ...over }) as ChatMeta
const shift = (over: Partial<ShiftRecord> = {}): ShiftRecord => ({
  id: SHIFT,
  startedAt: at(1),
  endsAt: at(7),
  endedAt: null,
  budgetUsd: 20,
  limitUsd: 20,
  cards: [{ todoId: 'a', startedAt: at(1), chatIds: ['c-a'], attempts: false, ciSends: 0, nudged: false, messageIds: [] }],
  capHitAt: null,
  reportAt: null,
  summary: null,
  costUsd: null,
  ...over
})
const sc = (): ShiftRecord['cards'][number] => store.get(SHIFT)!.cards[0]
const end = (chatId = 'c-a'): Promise<void> => ns.turnEnded({ chatId, agent: 'dev', outcome: 'ok' })

function deps(): NightShiftDeps {
  return {
    store,
    items: async () => board.map((i) => ({ ...i })),
    work: () => ({}) as never,
    markShift: async () => {},
    chat: async (id) => chats.get(id) ?? null,
    isRunning: () => false,
    pending: () => ({}),
    anyLimitWait: async () => false,
    tripped: async () => new Set(),
    givable: async () => new Set(['dev']),
    spent: () => 0,
    resume: async () => {},
    prs: {
      draftPr: async (id: string) => {
        calls.push(`draft ${id}`)
        return {
          branch: 'zumibot/a',
          base: 'main',
          commits: [],
          title: 'Fix a',
          body: 'Body',
          dirty: 0,
          ...(draftRefusal ? { refusal: draftRefusal } : {})
        }
      },
      createPr: async (id: string, input: { title: string; body: string; draft: boolean; footer?: string }) => {
        calls.push(`create ${id} ${input.title} | ${input.body} | draft=${input.draft} | ${input.footer}`)
        if (createErr) throw createErr
        return failing('x')
      },
      pushBranch: async (id: string) => {
        calls.push(`push ${id}`)
        if (pushErr) throw pushErr
        return failing('x')
      },
      sendCheck: async (chatId: string, name: string, via?: SubmitVia) => void checks.push({ chatId, name, via })
    } as never,
    watch: (m, o) => void watches.push({ meta: m, graceMs: o.graceMs }),
    submit: async (chatId, text, via) => void sent.push({ chatId, text, via }),
    timeZone: async () => 'Europe/Berlin',
    filed: () => {},
    changed: () => {},
    now: () => clock,
    newId: () => `id${++ids}`,
    setTimer: () => ({ clear: () => {} }),
    log: (what, e) => void logs.push(`${what} ${e instanceof Error ? e.message : String(e)}`)
  }
}

beforeEach(async () => {
  store = new NightShiftStore(join(await mkdtemp(join(tmpdir(), 'nightshift-prs-')), NIGHT_SHIFT_FILE))
  await store.load()
  await store.saveSettings(settings())
  await store.put(shift())
  clock = at(3)
  board = [card()]
  chats = new Map([['c-a', meta('c-a')]])
  calls = []
  sent = []
  checks = []
  watches = []
  logs = []
  createErr = pushErr = null
  draftRefusal = undefined
  ids = 0
  ns = new NightShift(deps())
})

describe('opening the PR', () => {
  it('In review with no PR opens one with the footer, watches it with the grace and records it', async () => {
    await end()
    expect(calls).toEqual([`draft c-a`, `create c-a Fix a | Body | draft=false | ${PR_FOOTER}`])
    expect(PR_FOOTER).toBe('Opened by ZumiBot Night Shift')
    expect(watches).toHaveLength(1)
    expect(watches[0].graceMs).toBe(PR_GRACE_MS)
    expect(watches[0].meta.pr?.number).toBe(7)
    expect(sc().pr).toEqual({ state: 'opened' })
  })

  it('In review again after a fix pushes the branch, watching with the meta read before the push', async () => {
    const pre = meta('c-a', { pr: failing('old') })
    chats.set('c-a', pre)
    await end()
    expect(calls).toEqual(['push c-a'])
    expect(watches).toHaveLength(1)
    expect(watches[0]).toEqual({ meta: pre, graceMs: PR_GRACE_MS })
    expect(sc().pr).toEqual({ state: 'pushed' })
  })

  it('two turn ends at once on one chat open the PR once, then push', async () => {
    const real = deps().prs.createPr
    const d = deps()
    d.prs = {
      ...d.prs,
      createPr: async (id: string, input: Parameters<typeof real>[1]) => {
        await new Promise((r) => setTimeout(r, 10))
        const pr = await real(id, input)
        chats.set(id, meta(id, { pr }))
        return pr
      }
    } as never
    ns = new NightShift(d)
    await Promise.all([end(), end()])
    expect(calls.filter((c) => c.startsWith('create'))).toHaveLength(1)
    expect(calls.filter((c) => c.startsWith('push'))).toEqual(['push c-a'])
    expect(calls.indexOf('push c-a')).toBeGreaterThan(calls.findIndex((c) => c.startsWith('create')))
    expect(sc().pr).toEqual({ state: 'pushed' })
  })

  it('a shift that closed during the push does not nudge', async () => {
    const d = deps()
    d.prs = {
      ...d.prs,
      createPr: async () => {
        await store.update(SHIFT, (r) => ({ ...r, endedAt: at(7) }))
        throw new DirtyRefusal('Commit or stash the 2 uncommitted changes first.')
      }
    } as never
    ns = new NightShift(d)
    await end()
    expect(sent).toEqual([])
    expect(sc().nudged).toBe(false)
    expect(sc().pr?.state).toBe('refused')
  })

  it('a merged or closed PR is left alone', async () => {
    chats.set('c-a', meta('c-a', { pr: { ...failing('x'), state: 'merged' } }))
    await end()
    expect(calls).toEqual([])
    expect(sc().pr).toBeUndefined()
  })

  it('a paused chat (the budget cap or a hand pause) opens no PR, pushes nothing', async () => {
    chats.set('c-a', meta('c-a', { pause: 'pausing' }))
    await end()
    chats.set('c-a', meta('c-a', { pause: 'paused' }))
    await end()
    expect(calls).toEqual([])
    expect(sc().pr).toBeUndefined()
    // an open PR is not pushed either
    chats.set('c-a', meta('c-a', { pause: 'paused', pr: failing('x') }))
    await end()
    expect(calls).toEqual([])
    // Resume, and the next end opens it
    chats.set('c-a', meta('c-a'))
    await end()
    expect(calls.map((c) => c.split(' ')[0])).toEqual(['draft', 'create'])
  })

  it('a card that is not In review opens nothing', async () => {
    board = [card({ status: 'progress' })]
    await end()
    expect(calls).toEqual([])
  })

  it('the dirty refusal nudges once, then records refused', async () => {
    createErr = new DirtyRefusal('Commit or stash the 2 uncommitted changes first.')
    await end()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ chatId: 'c-a', text: NUDGE_TEXT, via: { from: 'shift' } })
    expect(NUDGE_TEXT).toBe('Commit all your changes on this branch, then call `ready_for_review` again.')
    expect(sc().nudged).toBe(true)
    expect(sc().pr).toBeUndefined()
    // known to the caps from the moment it was made
    expect(ns.isShiftMessage('c-a', sent[0].via.messageId)).toBe(true)
    expect(sc().messageIds).toContain(sent[0].via.messageId)
    expect(watches).toEqual([])

    await end()
    expect(sent).toHaveLength(1)
    expect(sc().pr).toEqual({ state: 'refused', line: 'Commit or stash the 2 uncommitted changes first.' })
  })

  it('a dirty push refusal nudges too; after the shift closed it is only recorded', async () => {
    chats.set('c-a', meta('c-a', { pr: failing('x') }))
    pushErr = new DirtyRefusal('Commit or stash the 1 uncommitted change first.')
    await store.update(SHIFT, (r) => ({ ...r, endedAt: at(7) }))
    await end()
    expect(sent).toEqual([])
    expect(sc().nudged).toBe(false)
    expect(sc().pr).toEqual({ state: 'refused', line: 'Commit or stash the 1 uncommitted change first.' })
  })

  it('the default-branch refusal is recorded with its line, from draftPr or from createPr', async () => {
    draftRefusal = DEFAULT_BRANCH
    await end()
    expect(calls).toEqual(['draft c-a'])
    expect(sc().pr).toEqual({ state: 'refused', line: DEFAULT_BRANCH })

    calls = []
    draftRefusal = undefined
    createErr = new Error(`${DEFAULT_BRANCH}\nmore git output`)
    await end()
    expect(calls).toHaveLength(2)
    expect(sc().pr).toEqual({ state: 'refused', line: DEFAULT_BRANCH })
    expect(sent).toEqual([])
  })
})

describe('failing checks', () => {
  beforeEach(() => {
    chats.set('c-a', meta('c-a', { pr: failing('unit') }))
  })
  const changed = async (name = 'unit'): Promise<void> => {
    ns.prChanged('c-a', failing(name))
    // The step runs on promises only; one macrotask settles it.
    await new Promise((r) => setTimeout(r, 5))
  }

  it('are sent at most CI_FIX_MAX times, first failing check, as the shift', async () => {
    expect(CI_FIX_MAX).toBe(2)
    await changed('unit')
    await changed('lint')
    await changed('unit')
    // Store writes can outlast one tick on slow (macOS) runners: wait, then give a third send time to show up.
    await vi.waitFor(() => expect(checks.map((c) => c.name)).toEqual(['unit', 'lint']), { timeout: 2000 })
    await new Promise((r) => setTimeout(r, 100))
    expect(checks.map((c) => c.name)).toEqual(['unit', 'lint'])
    expect(checks[0].via).toMatchObject({ from: 'shift' })
    expect(ns.isShiftMessage('c-a', checks[0].via!.messageId)).toBe(true)
    expect(sc().ciSends).toBe(2)
  })

  it('are not sent when the checks are not failing', async () => {
    ns.prChanged('c-a', { ...failing('unit'), checks: { status: 'passing', total: 1, pending: 0, failing: [] } })
    await new Promise((r) => setTimeout(r, 5))
    expect(checks).toEqual([])
  })

  it('are not sent for a merged or closed PR with a stale failing rollup', async () => {
    for (const state of ['merged', 'closed'] as const) {
      ns.prChanged('c-a', { ...failing('unit'), state })
      await new Promise((r) => setTimeout(r, 5))
    }
    expect(checks).toEqual([])
    expect(sc().ciSends).toBe(0)
  })

  it('are not sent with sendFailingChecks off', async () => {
    await store.saveSettings(settings({ sendFailingChecks: false }))
    await changed()
    expect(checks).toEqual([])
    expect(sc().ciSends).toBe(0)
  })

  it('are not sent once the shift is closed (a morning Reply still pushes, without a CI fix)', async () => {
    await store.update(SHIFT, (r) => ({ ...r, endedAt: at(7) }))
    await changed()
    expect(checks).toEqual([])
    await end()
    expect(calls).toEqual(['push c-a'])
    expect(sc().pr).toEqual({ state: 'pushed' })
  })
})

describe('the fence', () => {
  const nothing = async (): Promise<void> => {
    await end()
    ns.prChanged('c-a', failing('unit'))
    await new Promise((r) => setTimeout(r, 5))
    expect(calls).toEqual([])
    expect(sent).toEqual([])
    expect(checks).toEqual([])
    expect(watches).toEqual([])
    expect(sc().pr).toBeUndefined()
  }

  it('a hand-moved card (no shift mark) opens nothing', async () => {
    board = [card({ shift: undefined })]
    await nothing()
  })

  it("another machine's shift id opens nothing", async () => {
    board = [card({ shift: { id: 'elsewhere', at: at(1) } })]
    await nothing()
  })

  it('Night Shift off opens nothing', async () => {
    await store.saveSettings(settings({ enabled: false }))
    await nothing()
  })

  it('a Start now shift opens the PR with Night Shift off; a window shift does not', async () => {
    await store.saveSettings(settings({ enabled: false }))
    await store.put(shift({ startedBy: 'now' }))
    await end()
    expect(calls.map((c) => c.split(' ')[0])).toEqual(['draft', 'create'])
    // and openPrs off still wins
    calls = []
    chats.set('c-a', meta('c-a'))
    await store.saveSettings(settings({ enabled: false, openPrs: false }))
    await end()
    expect(calls).toEqual([])
  })

  it('a Done card opens nothing and gets no CI send, even with the mark left on it', async () => {
    board = [card({ done: { at: 1, by: 'user' }, status: 'done' })]
    await end()
    ns.prChanged('c-a', failing('unit'))
    await new Promise((r) => setTimeout(r, 5))
    expect(calls).toEqual([])
    expect(checks).toEqual([])
  })

  it('openPrs off opens nothing', async () => {
    await store.saveSettings(settings({ openPrs: false }))
    await nothing()
  })

  it("prChanged is fenced like the PR steps: a hand-moved card, another machine's shift id", async () => {
    chats.set('c-a', meta('c-a', { pr: failing('unit') }))
    for (const shiftMark of [undefined, { id: 'elsewhere', at: at(1) }]) {
      board = [card({ shift: shiftMark })]
      ns.prChanged('c-a', failing('unit'))
      await new Promise((r) => setTimeout(r, 5))
    }
    expect(checks).toEqual([])
    expect(sc().ciSends).toBe(0)
  })

  it('a chat outside every shift is ignored', async () => {
    await end('zzz')
    expect(calls).toEqual([])
  })
})

describe('attempts', () => {
  it("an attempt chat ending opens no PR; Keep opens the winner's", async () => {
    store = new NightShiftStore(join(await mkdtemp(join(tmpdir(), 'nightshift-prs-')), NIGHT_SHIFT_FILE))
    await store.load()
    await store.saveSettings(settings())
    await store.put(
      shift({
        cards: [{ todoId: 'a', startedAt: at(1), chatIds: ['at1', 'at2'], attempts: true, ciSends: 0, nudged: false, messageIds: [] }]
      })
    )
    ns = new NightShift(deps())
    // Before the Keep the card has no task chat and stays In progress.
    board = [card({ status: 'progress', task: undefined })]
    chats.set('at1', meta('at1'))
    chats.set('at2', meta('at2'))
    await end('at1')
    await end('at2')
    expect(calls).toEqual([])

    board = [card({ status: 'review', task: { agent: 'dev', chatId: 'at2', at: 0, review: null } })]
    await ns.kept('a', 'at2')
    expect(calls).toEqual(['draft at2', `create at2 Fix a | Body | draft=false | ${PR_FOOTER}`])
    expect(store.get(SHIFT)!.cards[0].pr).toEqual({ state: 'opened' })
  })

  it('Keep does nothing for a card without a shift mark or a chat that is not its winner', async () => {
    board = [card({ shift: undefined })]
    await ns.kept('a', 'c-a')
    board = [card()]
    await ns.kept('a', 'other')
    expect(calls).toEqual([])
  })
})

describe('time', () => {
  it('the nudge needs the shift open: an hour past its end is only recorded', async () => {
    clock = at(7) + H
    await store.update(SHIFT, (r) => ({ ...r, endedAt: at(7) }))
    createErr = new DirtyRefusal('Commit or stash the 3 uncommitted changes first.')
    await end()
    expect(sent).toEqual([])
    expect(sc().pr?.state).toBe('refused')
  })
})
