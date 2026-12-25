import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import type { TwinPromptInput, TwinVerdict } from '@zumibot/shared/twin'
import { TWIN_REPORT_DEFAULTS } from '@zumibot/shared/twinReport'
import { harvestChat, twinQuestionsOf } from '../../src/core/twin/twinHarvest'
import { TwinService } from '../../src/core/twin/twinService'
import { TwinStore } from '../../src/core/twin/twinStore'

let dir: string
let path: string
let n = 0

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-twin-'))
  path = join(dir, 'twin.json')
  n = 0
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const meta = (id: string, o: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'coder',
  sessionId: null,
  cwd: '/tmp',
  title: 'Chat',
  createdAt: 1,
  updatedAt: 1,
  inFlight: false,
  ...o
})

const cardInput = { questions: [{ question: 'Which test runner?', header: 'Runner', options: [{ label: 'Vitest' }, { label: 'Jest' }] }] }

const card = (over: Partial<Extract<ChatItem, { type: 'approval' }>> = {}): ChatItem => ({
  type: 'approval',
  id: 'r1',
  toolUseId: null,
  toolName: 'AskUserQuestion',
  input: cardInput,
  description: null,
  reason: null,
  status: 'answered',
  answers: { 'Which test runner?': 'Vitest' },
  ts: 5,
  ...over
})

const id = () => `id${++n}`

describe('harvestChat', () => {
  it('learns answered cards and short replies to a question', () => {
    const items: ChatItem[] = [
      card(),
      { type: 'assistant', id: 'a1', text: 'Found two bugs.\n\nShould I fix both in one PR?', ts: 6 },
      { type: 'user', id: 'u1', text: 'One PR is fine', ts: 7 }
    ]
    const got = harvestChat(meta('c'), items, id)
    expect(got.map((e) => [e.source, e.question, e.answer])).toEqual([
      ['card', 'Which test runner?', 'Vitest'],
      ['chat', 'Should I fix both in one PR?', 'One PR is fine']
    ])
    expect(got[0].options).toEqual(['Vitest', 'Jest'])
  })

  it('skips twin answers, skipped cards, long replies, commands and messages the user did not type', () => {
    const ask = (text: string): ChatItem => ({ type: 'assistant', id: 'a', text, ts: 1 })
    const items: ChatItem[] = [
      card({ twin: { state: 'answered', entry: 'e', confidence: 0.9, why: '' } }),
      card({ id: 'r2', status: 'skipped', answers: undefined }),
      ask('Go on?'),
      { type: 'user', id: 'u1', text: 'x'.repeat(600), ts: 2 },
      ask('Go on?'),
      { type: 'user', id: 'u2', text: '/compact', ts: 3 },
      ask('Go on?'),
      { type: 'user', id: 'u3', text: 'yes', ts: 4, auto: true },
      ask('Go on?'),
      { type: 'user', id: 'u4', text: 'yes', ts: 4, from: 'planner' }
    ]
    expect(harvestChat(meta('c'), items, id)).toEqual([])
  })

  it('skips chats whose messages are not the user’s', () => {
    expect(harvestChat(meta('c', { asked: { parent: 'p' } as never }), [card()], id)).toEqual([])
    expect(harvestChat(meta('c', { embed: {} as never }), [card()], id)).toEqual([])
  })

  it('reads a card as twin questions', () => {
    expect(twinQuestionsOf(cardInput)).toEqual([{ text: 'Which test runner?', options: ['Vitest', 'Jest'], multi: false, kind: 'choice' }])
    expect(twinQuestionsOf({})).toBeNull()
  })
})

describe('TwinStore', () => {
  it('moves a bad file aside and starts empty', async () => {
    await fs.writeFile(path, '{nope')
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const f = await new TwinStore(path, () => 7).read()
    expect(f.examples).toEqual([])
    expect((await fs.readdir(dir)).some((x) => x.startsWith('twin.json.bad-7'))).toBe(true)
    err.mockRestore()
  })

  it('clamps a stored threshold and drops bad entries', async () => {
    await fs.writeFile(
      path,
      JSON.stringify({ v: 1, settings: { enabled: true, threshold: 3 }, examples: [{ id: 1 }], entries: [], learnedAt: null })
    )
    const f = await new TwinStore(path).read()
    // A file from before the report existed reads as the nightly default.
    expect(f.settings).toEqual({ enabled: true, threshold: 0.95, report: TWIN_REPORT_DEFAULTS })
    expect(f.report).toBeNull()
    expect(f.examples).toEqual([])
  })
})

describe('TwinService', () => {
  const questions = [{ text: 'Which test runner for the api package?', options: ['Vitest', 'Jest'], multi: false, kind: 'choice' as const }]

  function make(verdict: TwinVerdict | null = { answers: [['Vitest']], confidence: 0.9, why: 'You picked it before.' }) {
    const store = new TwinStore(path)
    const call = vi.fn(async (_c: string, _i: TwinPromptInput) => verdict)
    const changed = vi.fn()
    const reportChanged = vi.fn()
    const items: Record<string, ChatItem[]> = { c1: [card()] }
    const metas = [meta('c1')]
    const svc = new TwinService({
      store,
      chats: { list: async () => metas, loadItems: async (c) => items[c] ?? [] },
      ratingNotes: async () => [{ agent: 'coder', rating: 'down', note: 'Too long' }],
      call,
      now: () => 100,
      newId: id,
      changed,
      reportChanged
    })
    return { svc, call, changed, reportChanged, store, metas, items }
  }
  const ask = { chatId: 'c1', agent: 'coder', where: 'card' as const, context: '', questions }
  const signal = new AbortController().signal

  it('does nothing while off', async () => {
    const { svc, call } = make()
    await svc.init()
    expect(await svc.consider(ask, signal)).toBeNull()
    expect(call).not.toHaveBeenCalled()
  })

  it('saves the report schedule beside the other settings, and tells the reporter only then', async () => {
    const { svc, reportChanged } = make()
    const report = { freq: 'monthly' as const, time: '08:15', weekday: 2, monthDay: 'last' as const }
    await svc.setSettings({ enabled: true })
    expect(reportChanged).not.toHaveBeenCalled()
    expect((await svc.setSettings({ report })).settings).toEqual({ enabled: true, threshold: 0.8, report })
    expect(reportChanged).toHaveBeenCalledTimes(1)
    await svc.setSettings({ threshold: 0.9 })
    expect((await new TwinStore(path).read()).settings).toEqual({ enabled: true, threshold: 0.9, report })
  })

  it('passes without a call when nothing it learned is close', async () => {
    const { svc, call } = make()
    await svc.setSettings({ enabled: true })
    const r = await svc.consider(ask, signal)
    expect(r).toMatchObject({ answer: false, outcome: 'passed' })
    expect(call).not.toHaveBeenCalled()
  })

  it('answers from what it learned, and records the decision', async () => {
    const { svc, call } = make()
    await svc.setSettings({ enabled: true })
    expect(await svc.learnFromHistory()).toBe(1)
    const r = await svc.consider(ask, signal)
    expect(r).toMatchObject({ answer: true, verdict: { answers: [['Vitest']] } })
    const input = call.mock.calls[0][1]
    expect(input.examples.map((e) => e.answer)).toEqual(['Vitest'])
    expect(input.ratings).toEqual([{ agent: 'coder', rating: 'down', note: 'Too long' }])
    const [entry] = await svc.entries()
    expect(entry).toMatchObject({ outcome: 'answered', answers: [['Vitest']], confidence: 0.9 })
    expect((await svc.status()).answered).toBe(1)
  })

  it('private twin history never supplies examples to a model', async () => {
    const { svc, call, metas, items, store } = make()
    metas.push(meta('secret', { private: true }))
    items.secret = [
      {
        ...card(),
        input: { questions: [{ question: 'violet-sentinel', header: 'Secret', options: [{ label: 'Violet' }] }] },
        answers: { 'violet-sentinel': 'Violet' }
      } as ChatItem
    ]
    await svc.setSettings({ enabled: true })
    await svc.learnFromHistory()
    expect(JSON.stringify((await store.read()).examples)).not.toContain('violet-sentinel')
    expect(JSON.stringify((await store.read()).examples)).toContain('Which test runner?')
    await svc.consider(ask, signal)
    const sent = JSON.stringify(call.mock.calls)
    expect(sent).not.toContain('violet-sentinel')
    expect(sent).toContain('Which test runner?')
  })

  it.each(['deleted', 'private'])('twin drops chats that become %s while items load', async (state) => {
    const { svc, call, metas, items, store } = make()
    metas.push(meta('changed'))
    Object.defineProperty(items, 'changed', {
      get: () => {
        const changed = metas.find((m) => m.id === 'changed')!
        if (state === 'deleted') metas.splice(metas.indexOf(changed), 1)
        else changed.private = true
        return [
          card({
            input: { questions: [{ question: 'violet-sentinel', header: 'Secret', options: [{ label: 'Violet' }] }] },
            answers: { 'violet-sentinel': 'Violet' }
          })
        ]
      }
    })
    await svc.setSettings({ enabled: true })
    await svc.learnFromHistory()
    expect(JSON.stringify((await store.read()).examples)).not.toContain('violet-sentinel')
    expect(JSON.stringify((await store.read()).examples)).toContain('Which test runner?')
    await svc.consider(ask, signal)
    const sent = JSON.stringify(call.mock.calls)
    expect(sent).not.toContain('violet-sentinel')
    expect(sent).toContain('Which test runner?')
  })

  it('learning twice adds nothing new', async () => {
    const { svc } = make()
    await svc.learnFromHistory()
    expect(await svc.learnFromHistory()).toBe(0)
  })

  it('passes below the bar and never calls on a guarded question', async () => {
    const { svc, call } = make({ answers: [['Vitest']], confidence: 0.6, why: '' })
    await svc.setSettings({ enabled: true, threshold: 0.8 })
    await svc.learnCard('coder', cardInput, { 'Which test runner?': 'Vitest' })
    expect(await svc.consider(ask, signal)).toMatchObject({ answer: false, outcome: 'passed', confidence: 0.6 })
    call.mockClear()
    const guarded = await svc.consider({ ...ask, questions: [{ ...questions[0], text: 'Paste the API key for the runner?' }] }, signal)
    expect(guarded).toMatchObject({ answer: false, outcome: 'guarded' })
    expect(call).not.toHaveBeenCalled()
  })

  it('a wrong mark with the user’s answer becomes a correction, replaced on a second mark', async () => {
    const { svc } = make()
    await svc.setSettings({ enabled: true })
    await svc.learnFromHistory()
    const r = await svc.consider(ask, signal)
    await svc.review(r!.entry, 'wrong', 'Jest')
    await svc.review(r!.entry, 'wrong', 'Jest, it is an old package')
    const f = await new TwinStore(path).read()
    const fixes = f.examples.filter((e) => e.source === 'correction')
    expect(fixes.map((e) => e.answer)).toEqual(['Jest, it is an old package'])
    await svc.review(r!.entry, 'right', null)
    expect((await new TwinStore(path).read()).examples.some((e) => e.source === 'correction')).toBe(false)
  })

  it('refuses a review of a decision it passed on', async () => {
    const { svc } = make()
    await svc.setSettings({ enabled: true })
    const r = await svc.consider(ask, signal)
    await expect(svc.review(r!.entry, 'right', null)).rejects.toThrow('No such twin answer')
  })

  it('never learns a guarded question or a typed secret', async () => {
    const { svc } = make()
    await svc.learnCard(
      'coder',
      { questions: [{ question: 'What is the deploy token?', header: '', options: [] }] },
      { 'What is the deploy token?': 'ghp_x' }
    )
    await svc.learnBoard('coder', [{ text: 'Which host?', options: [], answer: 'password is hunter2' }])
    expect((await new TwinStore(path).read()).examples).toEqual([])
  })

  it('a decision dropped by the caller, or aborted mid-call, is never an answer', async () => {
    const { svc } = make()
    await svc.setSettings({ enabled: true })
    await svc.learnFromHistory()
    const r = await svc.consider(ask, signal)
    await svc.dropped(r!.entry, 'You answered first.')
    expect((await svc.entries())[0]).toMatchObject({ outcome: 'passed', answers: null, why: 'You answered first.' })
    const ac = new AbortController()
    ac.abort()
    expect(await svc.consider(ask, ac.signal)).toMatchObject({ answer: false, outcome: 'passed' })
    expect((await svc.status()).answered).toBe(0)
  })

  it('moves an agent’s examples on rename', async () => {
    const { svc } = make()
    await svc.learnCard('coder', cardInput, { 'Which test runner?': 'Vitest' })
    await svc.renameAgent('coder', 'builder')
    expect((await new TwinStore(path).read()).examples[0].agent).toBe('builder')
  })
})

it('private chats contribute no mixed twin examples', () => {
  expect(harvestChat(meta('private', { private: true }), [card()], id)).toEqual([])
  expect(harvestChat(meta('open'), [card()], id)).toHaveLength(1)
})
