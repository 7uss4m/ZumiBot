import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GROK_REFUSALS } from '@zumibot/shared/engine'
import { ChatStore } from '../../src/core/store/chatStore'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService } from '../../src/core/chat/chatService'
import { startAcp, type AcpRunOptions } from '../../src/core/acp/acpRunner'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'

// A Grok agent through ChatService, against the fake ACP agent spawned by the real runner. The real `grok` never runs.

const FAKE = fileURLToPath(new URL('../fixtures/fake-acp-agent.mjs', import.meta.url))
const BODY = 'You are the Grok helper.'
// A Claude agent whose chat Continue on… moved to Grok; its file names a Claude model.
const CODER_BODY = 'You are the Claude coder.'
let gkModel: string | null = null

let dir: string
let store: ChatStore
let files: AttachmentStore
let pushes: ChatPush[]
let calls: AcpRunOptions[]
let n: number
let found: boolean
let script: Record<string, unknown>
const claudeRun = vi.fn()
const logFile = () => join(dir, 'acp-log.jsonl')

const run = (o: AcpRunOptions) => {
  calls.push(o)
  writeFileSync(join(dir, 'acp-script.json'), JSON.stringify(script))
  const base = { ...process.env, FAKE_ACP_SCRIPT: join(dir, 'acp-script.json'), FAKE_ACP_LOG: logFile() }
  // The fake stands in for the binary: only the options the engine chose are checked, never run against a real grok.
  return startAcp({ ...o, bin: process.execPath, args: [FAKE], env: { ...base, ...o.env }, killGraceMs: 200, killForceMs: 200 })
}

const makeService = () =>
  new ChatService({
    store,
    files,
    locate: async () => '/bin/claude',
    run: (o) => {
      claudeRun(o)
      throw new Error('claude must not run for a Grok agent')
    },
    push: (p) => pushes.push(p),
    now: () => 1000 + n,
    newId: () => `x${++n}`,
    permissionMode: 'manual',
    disallowedToolsFor: () => [],
    engineOf: async (agent) => (agent === 'gk' ? 'grok' : 'claude'),
    grok: {
      locate: async () => (found ? '/bin/grok' : null),
      run,
      definitionOf: async (agent) =>
        agent === 'gk' ? { body: BODY, model: gkModel } : agent === 'coder' ? { body: CODER_BODY, model: 'claude-opus-5-5' } : null
    }
  })

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-grok-svc-'))
  store = new ChatStore(dir)
  files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
  pushes = []
  calls = []
  n = 0
  found = true
  gkModel = null
  script = { steps: [{ text: 'hello there' }] }
  claudeRun.mockClear()
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const itemsOf = (id: string) => store.loadItems(id)
type Card = Extract<ChatItem, { type: 'approval' }>
const pendingCard = async (chatId: string): Promise<Card> => {
  let card: Card | undefined
  await vi.waitFor(
    () => {
      const p = [...pushes].reverse().find((x): x is Extract<ChatPush, { kind: 'items' }> => x.chatId === chatId && x.kind === 'items')
      card = p?.items.filter((i): i is Card => i.type === 'approval' && i.status === 'pending').pop()
      expect(card).toBeDefined()
    },
    { timeout: 10_000, interval: 20 }
  )
  return card!
}

describe('Grok agents in ChatService', () => {
  it('a send runs the Grok engine (fake ACP) with the agent body, never claude, and records the session as grok', async () => {
    const svc = makeService()
    const c = await store.create('gk', dir)
    await svc.send(c.id, 'hi')
    expect(claudeRun).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ start: { kind: 'new' }, mode: 'default' })
    expect(calls[0].systemPrompt).toContain(BODY)
    const items = await itemsOf(c.id)
    expect(items.map((i) => i.type)).toEqual(['user', 'assistant'])
    expect(items[1]).toMatchObject({ type: 'assistant', text: 'hello there' })
    expect(await store.get(c.id)).toMatchObject({ sessionEngine: 'grok', inFlight: false })
    expect(svc.sideBase(c.id, 'gk')).toBeNull()
  }, 20_000)

  it("a Claude agent's chat moved to Grok runs there with the agent body, reseeded, never with the Claude file model", async () => {
    const svc = makeService()
    const c = await store.create('coder', dir)
    await store.update(c.id, { engine: 'grok', engineReturn: { at: 999_999, once: true }, sessionId: null, next: { seed: true } })
    await svc.send(c.id, 'carry on')
    expect(claudeRun).not.toHaveBeenCalled()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ start: { kind: 'new' }, mode: 'default' })
    expect(calls[0].systemPrompt).toContain(CODER_BODY)
    expect(calls[0].model).toBeUndefined()
    expect(await store.get(c.id)).toMatchObject({ engine: 'grok', engineReturn: { at: 999_999 }, sessionEngine: 'grok' })
  }, 20_000)

  it('a native Grok agent keeps its own file model', async () => {
    gkModel = 'grok-code-fast-1'
    const svc = makeService()
    const c = await store.create('gk', dir)
    await svc.send(c.id, 'hi')
    expect(calls[0]).toMatchObject({ model: 'grok-code-fast-1' })
  }, 20_000)

  it('a Claude Code command resolved before the move never reaches Grok as typed text', async () => {
    const svc = makeService()
    const c = await store.create('coder', dir)
    await store.update(c.id, { engine: 'grok', engineReturn: {}, sessionId: null, next: { seed: true } })
    await svc
      .send(c.id, '/review', [], undefined, undefined, { agent: 'coder', name: 'review', prompt: '/review', engine: 'claude' })
      .catch(() => undefined)
    expect(calls).toHaveLength(0)
    const errors = (await itemsOf(c.id)).filter((i) => i.type === 'error').map((i) => (i as { text: string }).text)
    expect(errors).toEqual(['That command is not available while this chat runs on Grok.'])
  }, 20_000)

  it('a permission request becomes an approval card', async () => {
    script = {
      steps: [
        { permission: { toolCall: { toolCallId: 't1', kind: 'read', title: 'Read a.txt', locations: [{ path: 'a.txt' }] } } },
        { text: 'ok' }
      ]
    }
    const svc = makeService()
    const c = await store.create('gk', dir)
    const sent = svc.send(c.id, 'read')
    const card = await pendingCard(c.id)
    expect(card).toMatchObject({ toolName: 'AcpRead' })
    svc.answer(c.id, card.id, 'allow-once')
    await sent
    expect(existsSync(logFile()) && readFileSync(logFile(), 'utf8')).toContain('"optionId":"allow-once"')
  }, 20_000)

  it('grok missing stores the not-found error and runs nothing', async () => {
    found = false
    const svc = makeService()
    const c = await store.create('gk', dir)
    await svc.send(c.id, 'hi')
    expect(calls).toHaveLength(0)
    const err = (await itemsOf(c.id)).find((i) => i.type === 'error')
    expect(err).toMatchObject({ type: 'error', text: GROK_REFUSALS.notFound })
  }, 20_000)
})
