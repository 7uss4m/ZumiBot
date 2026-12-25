import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFakeBin } from './support/fakeBin'
import { startServer } from '../src/app'
import { loadConfig } from '../src/config'
import type { ChannelStatus } from '@zumibot/shared/channels'
import { REMIND_ERRORS } from '@zumibot/shared/reminders'
import type { ChatItem, ChatMeta, ItemsPage } from '@zumibot/shared/types'
import type { RpcEvent, RpcResponse } from '@zumibot/shared/rpc'
import { FAKE_TOKEN, startFakeTelegram, type FakeTelegram } from './fixtures/fake-telegram.mjs'

// A real server, the fake claude and a fake Telegram: pairing, a turn, a stranger, a redelivered update, a rate limit and
// a restart mid-reply. Nothing reaches the real Telegram.

const SECRET = 'test-secret-'.padEnd(40, 'x')
const fake = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url))
const basic = fileURLToPath(new URL('./fixtures/stream/basic.jsonl', import.meta.url))
const OWNER = 1001
const STRANGER = 2002

let root: string
let dataDir: string
let agentsDir: string
let tg: FakeTelegram
let started: { close(): Promise<void>; port: number } | null = null

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cb-channels-'))
  dataDir = join(root, 'data')
  agentsDir = join(root, 'agents')
  await mkdir(dataDir)
  await mkdir(agentsDir)
  await writeFile(join(agentsDir, 'tester.md'), '---\nname: tester\ndescription: Test agent\n---\nTest agent.')
  await writeFile(join(agentsDir, 'other.md'), '---\nname: other\ndescription: Other agent\n---\nOther agent.')
  const claude = writeFakeBin(root, 'claude', fake)
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ claudePath: claude }))
  await writeFile(join(dataDir, 'connectors.json'), JSON.stringify({ v: 1, agents: {}, migration: 'kept' }))
  process.env['FAKE_STDOUT_FILE'] = basic
  tg = await startFakeTelegram()
  vi.stubEnv('ZUMIBOT_TEST_TELEGRAM_URL', tg.origin)
})

afterEach(async () => {
  await started?.close()
  started = null
  await tg.close()
  delete process.env['FAKE_STDOUT_FILE']
  delete process.env['FAKE_HANG']
  delete process.env['FAKE_RESPONSES_FILE']
  vi.unstubAllEnvs()
  // Retries: on Windows a card's worktree can stay locked a moment after its turn's process exits.
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}, 30_000) // the rm retries alone can take ~11 s

const boot = async () => {
  const s = await startServer(
    loadConfig({
      HOME: root,
      ZUMIBOT_MODE: 'local',
      ZUMIBOT_LOCAL_SECRET: SECRET,
      ZUMIBOT_DATA_DIR: dataDir,
      ZUMIBOT_AGENTS_DIR: agentsDir,
      ZUMIBOT_PORT: '0'
    }),
    { out: () => undefined }
  )
  started = s
  return s
}

async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `cb_local=${SECRET}`, Origin: `http://127.0.0.1:${port}` } })
  const events: RpcEvent[] = []
  const waiting = new Map<number, (r: RpcResponse) => void>()
  let id = 0
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as RpcResponse | RpcEvent
    if ('event' in m) events.push(m)
    else waiting.get(m.id)?.(m)
  })
  await new Promise((r, j) => {
    ws.once('open', r)
    ws.once('error', j)
  })
  const call = <T = unknown>(method: string, ...args: unknown[]) =>
    new Promise<T>((res, rej) => {
      const n = ++id
      waiting.set(n, (r) => (r.ok ? res(r.value as T) : rej(new Error(r.error))))
      ws.send(JSON.stringify({ id: n, method, args }))
    })
  return { ws, call, events }
}

const until = async (cond: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 25))
  }
}

const texts = () => tg.sent().map((p) => String(p.text))

/** A server with the token saved, the bot running here and the owner paired; `tester` on for Telegram. */
async function paired() {
  const s = await boot()
  const c = await connect(s.port)
  await c.call('channels:setToken', 'telegram', FAKE_TOKEN)
  await c.call('channels:setRun', 'telegram', true)
  const { code } = await c.call<{ code: string }>('channels:pairStart', 'telegram')
  tg.message(OWNER, code)
  await until(() => texts().some((t) => t.startsWith('Paired with ZumiBot')))
  await c.call('channels:setAgents', 'telegram', ['tester'])
  return { s, c }
}

async function itemsOf(c: Awaited<ReturnType<typeof connect>>, chatId: string): Promise<ChatItem[]> {
  return (await c.call<ItemsPage>('chats:items', chatId)).items
}

describe('Telegram channel', { timeout: 40_000 }, () => {
  it('stores the token sealed, never in a readable file, and pairs only with the right code', async () => {
    const s = await boot()
    const c = await connect(s.port)
    await expect(c.call('channels:setToken', 'telegram', 'not a token')).rejects.toThrow("doesn't look like a Telegram bot token")
    await expect(c.call('channels:setToken', 'telegram', '999:' + 'B'.repeat(40))).rejects.toThrow('Telegram refused this bot token.')
    await c.call('channels:setToken', 'telegram', FAKE_TOKEN)
    const onDisk = await readFile(join(dataDir, 'channel-tokens.json'), 'utf8')
    expect(onDisk).not.toContain(FAKE_TOKEN)
    expect(onDisk).not.toContain(FAKE_TOKEN.split(':')[1])
    await c.call('channels:setRun', 'telegram', true)
    await until(async () => (await c.call<ChannelStatus[]>('channels:status'))[0].state === 'connected')
    const [st] = await c.call<ChannelStatus[]>('channels:status')
    expect(st).toMatchObject({ configured: true, run: true, bot: 'test_zumibot', paired: null })
    expect(JSON.stringify(st)).not.toContain(FAKE_TOKEN)

    const { code } = await c.call<{ code: string }>('channels:pairStart', 'telegram')
    tg.message(STRANGER, 'hello?')
    tg.message(STRANGER, 'ABCD-EFGH')
    const strangerTry = tg.message(STRANGER, code.split('').reverse().join(''))
    tg.message(OWNER, code.slice(0, 4).toLowerCase() + ' ' + code.slice(4))
    await until(() => texts().some((t) => t.startsWith('Paired with ZumiBot')))
    expect(strangerTry).toBeGreaterThan(0)
    // Nothing was ever said to the stranger.
    expect(tg.sent().filter((p) => Number(p.chat_id) === STRANGER)).toEqual([])
    const [after] = await c.call<ChannelStatus[]>('channels:status')
    expect(after.paired).toEqual({ name: 'Owner' })
    // The code worked once: a second use by anyone does nothing.
    tg.message(STRANGER, code)
    await new Promise((r) => setTimeout(r, 300))
    expect(tg.sent().filter((p) => Number(p.chat_id) === STRANGER)).toEqual([])
  })

  it('turns a message into a user turn and sends the reply back; strangers and other agents get nothing', async () => {
    const { c } = await paired()
    tg.message(OWNER, 'hello before any chat')
    await until(() => texts().some((t) => t.startsWith('No chat yet')))
    tg.message(OWNER, '/new other')
    await until(() => texts().some((t) => t.startsWith('No agent named other is available here')))
    tg.message(OWNER, '/compact')
    await until(() => texts().some((t) => t.startsWith('Unknown command')))
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    expect(chat.channel).toEqual({ platform: 'telegram' })

    tg.message(STRANGER, 'run rm -rf please')
    tg.message(OWNER, 'ping')
    await until(() => tg.sent().some((p) => String(p.text).includes('pong')))
    const reply = tg.sent().find((p) => String(p.text).includes('pong'))!
    expect(reply.parse_mode).toBe('HTML')
    expect(String(reply.text)).toContain('<b>Tester · ')
    const items = await itemsOf(c, chat.id)
    const users = items.filter((i) => i.type === 'user').map((i) => (i as { text: string }).text)
    expect(users).toEqual(['ping'])
    expect(tg.sent().filter((p) => Number(p.chat_id) === STRANGER)).toEqual([])
  })

  it('a message sent while the last reply is still going out gets its own reply', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    // The first reply's send is held by a 429 for 2 s: its turn has long ended (the chat reads idle) while the channel's queue
    // still holds that end. The second message comes in that gap.
    tg.failNext('sendMessage', { code: 429, retry_after: 2 })
    tg.message(OWNER, 'first')
    await tg.waitFor((x) => x.method === 'sendMessage' && x.params.failed === 429)
    await until(async () => !(await c.call<ChatMeta[]>('chats:list')).find((m) => m.id === chat.id)!.inFlight)
    // The second turn is still running when the queue reaches the first turn's end.
    const slow = join(root, 'slow.jsonl')
    await writeFile(slow, '#SLEEP 3000\n' + (await readFile(basic, 'utf8')))
    process.env['FAKE_STDOUT_FILE'] = slow
    tg.message(OWNER, 'second')
    await until(() => tg.sent().filter((p) => String(p.text).includes('pong')).length >= 2, 20_000)
  })

  it('sends a reply through a 429 after its retry_after', async () => {
    await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    tg.failNext('sendMessage', { code: 429, retry_after: 1, description: 'Too Many Requests: retry after 1' })
    tg.message(OWNER, 'ping')
    await until(() => tg.sent().some((p) => String(p.text).includes('pong')))
    const failed = tg.calls.find((x) => x.method === 'sendMessage' && x.params.failed === 429)!
    const delivered = tg.calls.find((x) => x.method === 'sendMessage' && String(x.params.text).includes('pong') && !x.params.failed)!
    expect(delivered.at - failed.at).toBeGreaterThanOrEqual(900)
  })

  it('neither replays nor drops an update across a restart, even when its offset was not saved', async () => {
    const { s, c } = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    const pingId = tg.message(OWNER, 'ping')
    await until(() => tg.sent().some((p) => String(p.text).includes('pong')))
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    c.ws.close()
    await s.close()
    started = null
    // As if the server died after the turn started and before the offset was written: that update comes again. The /new
    // before it comes again too, as if its command record were the only thing written.
    const statePath = join(dataDir, 'channel-state.json')
    const st = JSON.parse(await readFile(statePath, 'utf8'))
    st.telegram.offset = pingId - 1
    await writeFile(statePath, JSON.stringify(st))
    const before = tg.sent().length
    const s2 = await boot()
    const c2 = await connect(s2.port)
    tg.message(OWNER, 'second')
    await until(async () => (await itemsOf(c2, chat.id)).filter((i) => i.type === 'user').length >= 2)
    await until(
      () =>
        tg
          .sent()
          .slice(before)
          .filter((p) => String(p.text).includes('pong')).length >= 1
    )
    const users = (await itemsOf(c2, chat.id)).filter((i) => i.type === 'user').map((i) => (i as { text: string }).text)
    expect(users).toEqual(['ping', 'second'])
    expect((await c2.call<ChatMeta[]>('chats:list')).filter((m) => m.agentName === 'tester')).toHaveLength(1)
  })

  it('says a reply was cut when the server restarted mid-reply', async () => {
    const { s, c } = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    process.env['FAKE_HANG'] = '1'
    tg.message(OWNER, 'long job')
    await until(async () => (await c.call<ChatMeta[]>('chats:list')).some((m) => m.agentName === 'tester' && m.inFlight))
    c.ws.close()
    await s.close()
    started = null
    delete process.env['FAKE_HANG']
    await boot()
    await until(() => texts().some((t) => t.startsWith('(Interrupted: ZumiBot restarted')))
  })

  it('stages a file as an attachment and answers a voice note while voice input is off', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    tg.addFile('doc1', new TextEncoder().encode('hello file'))
    tg.message(OWNER, '', {
      text: undefined,
      caption: 'see the notes',
      document: { file_id: 'doc1', file_name: 'notes.txt', mime_type: 'text/plain', file_size: 10 }
    })
    await until(async () => (await itemsOf(c, chat.id)).some((i) => i.type === 'user' && i.text === 'see the notes'))
    const user = (await itemsOf(c, chat.id)).find((i) => i.type === 'user' && i.text === 'see the notes') as {
      attachments?: { name: string; size: number }[]
    }
    expect(user.attachments?.map((a) => [a.name, a.size])).toEqual([['notes.txt', 10]])
    tg.addFile('v1', new Uint8Array([1, 2, 3]))
    tg.message(OWNER, '', { text: undefined, voice: { file_id: 'v1', duration: 1, mime_type: 'audio/ogg', file_size: 3 } })
    await until(() => texts().some((t) => t.startsWith('Voice input is off in ZumiBot')))
  })

  it('a press on a used or stranger button changes nothing', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/agents')
    const list = await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'Start a new chat with:')
    const token = list.params.reply_markup.inline_keyboard[0][0].callback_data as string
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/)
    tg.press(STRANGER, 1, token)
    await tg.waitFor((x) => x.method === 'answerCallbackQuery')
    expect((await c.call<ChatMeta[]>('chats:list')).length).toBe(0)
    tg.press(OWNER, 1, token)
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    tg.press(OWNER, 1, token)
    await tg.waitFor((x) => x.method === 'answerCallbackQuery' && x.params.text === 'That button is no longer active.')
    expect((await c.call<ChatMeta[]>('chats:list')).length).toBe(1)
  })

  // ---------- phase 2: cards ----------

  const line = (o: object) => JSON.stringify(o)
  const SID = 's-cards'
  const use = (id: string, name: string, input: object) =>
    line({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
  const ask = (req: string, id: string, name: string, input: object) =>
    line({ type: 'control_request', request_id: req, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id } })
  const result = (id: string, content: string) =>
    line({
      type: 'user',
      session_id: SID,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] }
    })
  const say = (text: string) =>
    line({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text }] } })
  const end = (text: string) =>
    line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: SID, total_cost_usd: 0 })

  /** One turn that asks `name` with `input` and waits for the answer, then says "after". */
  async function scriptCard(name: string, input: object) {
    const script = join(root, 'card.jsonl')
    await writeFile(
      script,
      [
        line({ type: 'system', subtype: 'init', session_id: SID }),
        use('t1', name, input),
        ask('r1', 't1', name, input),
        '#WAIT_RESPONSE r1',
        result('t1', 'ok'),
        say('after'),
        end('after')
      ].join('\n') + '\n'
    )
    process.env['FAKE_STDOUT_FILE'] = script
    const responses = join(root, 'responses.jsonl')
    process.env['FAKE_RESPONSES_FILE'] = responses
    vi.stubEnv('ZUMIBOT_PERMISSION_MODE', 'manual')
    return async () =>
      (await readFile(responses, 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l).response)
  }

  const cardMsg = (label: string) =>
    tg.waitFor((x) => x.method === 'sendMessage' && JSON.stringify(x.params.reply_markup ?? {}).includes(`"${label}"`))
  const tokenOf = (call: { params: any }, label: string): string => {
    for (const row of call.params.reply_markup.inline_keyboard)
      for (const b of row) if (b.text === label || b.text === `✓ ${label}`) return b.callback_data
    throw new Error(`no button ${label}`)
  }
  const startChat = async () => {
    const env = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    return env
  }

  it('an approval card offers Allow once and Deny only; a press answers it once, and the card shows the outcome', async () => {
    const responses = await scriptCard('Bash', { command: 'rm -rf build', description: 'Clean the build' })
    await startChat()
    tg.message(OWNER, 'clean up')
    const card = await cardMsg('Allow once')
    expect(String(card.params.text)).toContain('<pre>rm -rf build</pre>')
    const labels = card.params.reply_markup.inline_keyboard.flat().map((b: { text: string }) => b.text)
    expect(labels).toEqual(['Allow once', 'Deny'])
    // A stranger's press does nothing.
    tg.press(STRANGER, 1, tokenOf(card, 'Allow once'))
    await new Promise((r) => setTimeout(r, 300))
    expect(await responses()).toEqual([])
    tg.press(OWNER, 1, tokenOf(card, 'Allow once'))
    await until(async () => (await responses()).length === 1)
    expect((await responses())[0].response.behavior).toBe('allow')
    await tg.waitFor(
      (x) =>
        x.method === 'editMessageText' && String(x.params.text).includes('✓ Allowed once') && !String(x.params.text).includes('in ZumiBot')
    )
    tg.press(OWNER, 1, tokenOf(card, 'Deny'))
    await tg.waitFor((x) => x.method === 'answerCallbackQuery' && x.params.text === 'That button is no longer active.')
    await until(() => texts().some((t) => t.includes('after')))
    expect((await responses()).length).toBe(1)
  })

  it('a card answered in the web UI updates its message, and a late press there is stale', async () => {
    const responses = await scriptCard('Bash', { command: 'curl example.com' })
    const { c } = await startChat()
    tg.message(OWNER, 'fetch it')
    const card = await cardMsg('Deny')
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    await c.call('chats:answer', chat.id, 'r1', 'deny')
    await until(async () => (await responses()).length === 1)
    expect((await responses())[0].response.behavior).toBe('deny')
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✗ Denied in ZumiBot'))
    tg.press(OWNER, 1, tokenOf(card, 'Allow once'))
    await tg.waitFor((x) => x.method === 'answerCallbackQuery' && /no longer active|Already answered/.test(String(x.params.text)))
    expect((await responses()).length).toBe(1)
  })

  it('a question card: one pick, a multi-select with Done, and a typed answer, sent once all have answers', async () => {
    const input = {
      questions: [
        {
          question: 'Which color?',
          header: 'Color',
          multiSelect: false,
          options: [
            { label: 'Red', description: 'warm' },
            { label: 'Blue', description: 'cool' }
          ]
        },
        {
          question: 'Which sizes?',
          header: 'Size',
          multiSelect: true,
          options: [
            { label: 'S', description: '' },
            { label: 'M', description: '' },
            { label: 'L', description: '' }
          ]
        },
        { question: 'Any note?', header: 'Note', kind: 'text', options: [] }
      ]
    }
    const responses = await scriptCard('AskUserQuestion', input)
    await startChat()
    tg.message(OWNER, 'ask me')
    const q1 = await cardMsg('Blue')
    const q2 = await cardMsg('Done')
    const q3 = await cardMsg('Type an answer…')
    tg.press(OWNER, q1.messageId!, tokenOf(q1, 'Blue'))
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✓ Blue'))
    tg.press(OWNER, q2.messageId!, tokenOf(q2, 'S'))
    await tg.waitFor((x) => x.method === 'editMessageReplyMarkup' && JSON.stringify(x.params).includes('✓ S'))
    tg.press(OWNER, q2.messageId!, tokenOf(q2, 'L'))
    await tg.waitFor((x) => x.method === 'editMessageReplyMarkup' && JSON.stringify(x.params).includes('✓ L'))
    tg.press(OWNER, q2.messageId!, tokenOf(q2, 'Done'))
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✓ S, L'))
    expect(await responses()).toEqual([])
    tg.press(OWNER, q3.messageId!, tokenOf(q3, 'Type an answer…'))
    const prompt = await tg.waitFor((x) => x.method === 'sendMessage' && x.params.reply_markup?.force_reply === true)
    const promptId = prompt.messageId!
    tg.message(OWNER, 'ship by Friday', { reply_to_message: { message_id: promptId } })
    await until(async () => (await responses()).length === 1)
    const r = (await responses())[0].response
    expect(r.behavior).toBe('allow')
    expect(r.updatedInput.answers).toEqual({ 'Which color?': 'Blue', 'Which sizes?': ['S', 'L'], 'Any note?': 'ship by Friday' })
    await until(() => texts().some((t) => t.includes('after')))
    // The typed answer never became a turn.
    expect(texts().filter((t) => t.includes('Queued'))).toEqual([])
  })

  it('a plan card: Keep planning with feedback typed as a reply', async () => {
    const responses = await scriptCard('ExitPlanMode', { plan: '## Plan\n1. Do **this**\n2. Then that' })
    await startChat()
    tg.message(OWNER, 'plan it')
    const card = await cardMsg('Keep planning')
    expect(String(card.params.text)).toContain('<b>Plan for your approval</b>')
    expect(String(card.params.text)).toContain('1. Do <b>this</b>')
    tg.press(OWNER, 1, tokenOf(card, 'Keep planning'))
    const prompt = await tg.waitFor((x) => x.method === 'sendMessage' && x.params.reply_markup?.force_reply === true)
    const promptId = prompt.messageId!
    tg.message(OWNER, 'add tests first', { reply_to_message: { message_id: promptId } })
    await until(async () => (await responses()).length === 1)
    const r = (await responses())[0].response
    expect(r.behavior).toBe('deny')
    expect(JSON.stringify(r)).toContain('add tests first')
    await tg.waitFor(
      (x) =>
        x.method === 'editMessageText' &&
        String(x.params.text).includes('↩ Sent back to keep planning') &&
        !String(x.params.text).includes('in ZumiBot')
    )
  })

  it('a plan card: Approve', async () => {
    const responses = await scriptCard('ExitPlanMode', { plan: 'Just do it' })
    await startChat()
    tg.message(OWNER, 'plan it')
    const card = await cardMsg('Approve')
    tg.press(OWNER, 1, tokenOf(card, 'Approve'))
    await until(async () => (await responses()).length === 1)
    expect((await responses())[0].response.behavior).toBe('allow')
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✓ Plan approved'))
  })

  it('a restart while a card waits clears its buttons, and a press on it changes nothing', async () => {
    await scriptCard('Bash', { command: 'make deploy' })
    const { s, c } = await startChat()
    tg.message(OWNER, 'deploy')
    const card = await cardMsg('Allow once')
    c.ws.close()
    await s.close()

    started = null
    await boot()
    await tg.waitFor(
      (x) =>
        x.method === 'editMessageReplyMarkup' &&
        x.params.message_id === card.messageId &&
        JSON.stringify(x.params.reply_markup) === '{"inline_keyboard":[]}'
    )
    await until(() => texts().some((t) => t.startsWith('Cards from before ZumiBot restarted')))
    tg.press(OWNER, card.messageId!, tokenOf(card, 'Allow once'))
    await tg.waitFor((x) => x.method === 'answerCallbackQuery' && x.params.text === 'That button is no longer active.')
  })

  // ---------- phase 4: notifications ----------

  it('notifies the paired chat of a web turn only under its toggle, never twice for a channel turn, and a reply continues that chat', async () => {
    const { c } = await paired()
    const OFF = {
      waiting: false,
      replied: false,
      error: false,
      routineFailed: false,
      nightShift: false,
      reminders: false,
      twinReport: false,
      workflow: false
    }
    const web = await c.call<ChatMeta>('chats:create', 'tester', root)
    await c.call('chats:rename', web.id, 'Web plan')
    // Off (the default): a web turn tells Telegram nothing.
    await c.call('chats:send', web.id, 'first', [])
    await new Promise((r) => setTimeout(r, 400))
    expect(texts().filter((t) => t.includes('replied'))).toEqual([])
    await expect(c.call('channels:setNotify', 'telegram', { replied: true })).rejects.toThrow('toggles must name')
    await c.call('channels:setNotify', 'telegram', { ...OFF, replied: true })
    expect((await c.call<ChannelStatus[]>('channels:status')).find((x) => x.platform === 'telegram')!.notify.replied).toBe(true)
    // Quiet hours: on until the user turns it off for the channel.
    const quiet = async () => (await c.call<ChannelStatus[]>('channels:status')).find((x) => x.platform === 'telegram')!.quietHours
    expect(await quiet()).toBe(true)
    await c.call('channels:setQuietHours', 'telegram', false)
    expect(await quiet()).toBe(false)
    await c.call('channels:setQuietHours', 'telegram', true)
    expect(await quiet()).toBe(true)
    await c.call('chats:send', web.id, 'second', [])
    const notice = await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text) === '<b>Web plan</b>\nTester replied')
    // Title-only: what was said never goes.
    expect(texts().some((t) => t.includes('pong') || t.includes('second'))).toBe(false)
    // A turn started in Telegram already sends its reply there: no "replied" notice on top.
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    tg.message(OWNER, 'ping')
    await until(() => texts().some((t) => t.includes('pong')))
    await new Promise((r) => setTimeout(r, 600))
    expect(texts().filter((t) => t.endsWith('Tester replied'))).toHaveLength(1)
    // Replying to the notice writes to its chat.
    tg.message(OWNER, 'from the notice', { reply_to_message: { message_id: notice.messageId } })
    await until(async () => (await itemsOf(c, web.id)).some((i) => i.type === 'user' && (i as { text: string }).text === 'from the notice'))
  })

  it("a web turn's waiting notice brings its question as an answerable card, with the options as bullets", async () => {
    const input = {
      questions: [
        {
          question: 'Does it work?',
          header: 'Quick check',
          multiSelect: false,
          options: [
            { label: 'Yes', description: 'It works.' },
            { label: 'No', description: 'It fails.' }
          ]
        }
      ]
    }
    const responses = await scriptCard('AskUserQuestion', input)
    const { c } = await paired()
    const OFF = {
      waiting: false,
      replied: false,
      error: false,
      routineFailed: false,
      nightShift: false,
      reminders: false,
      twinReport: false,
      workflow: false
    }
    await c.call('channels:setNotify', 'telegram', { ...OFF, waiting: true })
    const web = await c.call<ChatMeta>('chats:create', 'tester', root)
    await c.call('chats:rename', web.id, 'Web ask')
    void c.call('chats:send', web.id, 'ask me', []).catch(() => undefined)
    await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).startsWith('<b>Web ask</b>\nTester needs you'))
    const card = await cardMsg('Yes')
    const text = String(card.params.text)
    expect(text).toContain('Does it work?')
    expect(text).toContain('• <b>Yes</b> — It works.')
    expect(text).toContain('• <b>No</b> — It fails.')
    tg.press(OWNER, card.messageId!, tokenOf(card, 'No'))
    await until(async () => (await responses()).length === 1)
    expect((await responses())[0].response.updatedInput.answers).toEqual({ 'Does it work?': 'No' })
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✓ No'))
  })

  it("a web turn's question stays title-only when its agent is off for the channel", async () => {
    await scriptCard('AskUserQuestion', {
      questions: [
        {
          question: 'Does it work?',
          header: 'Check',
          multiSelect: false,
          options: [
            { label: 'Yes', description: '' },
            { label: 'No', description: '' }
          ]
        }
      ]
    })
    const { c } = await paired()
    await c.call('channels:setNotify', 'telegram', {
      waiting: true,
      replied: false,
      error: false,
      routineFailed: false,
      nightShift: false,
      reminders: false,
      twinReport: false,
      workflow: false
    })
    await c.call('channels:setAgents', 'telegram', [])
    const web = await c.call<ChatMeta>('chats:create', 'tester', root)
    void c.call('chats:send', web.id, 'ask me', []).catch(() => undefined)
    await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).includes('Tester needs you'))
    await new Promise((r) => setTimeout(r, 400))
    expect(texts().some((t) => t.includes('Does it work?'))).toBe(false)
  })

  it("a web turn's waiting notice brings its approval card, and Allow once answers it", async () => {
    const responses = await scriptCard('Bash', { command: 'npm test', description: 'Run the tests' })
    const { c } = await paired()
    await c.call('channels:setNotify', 'telegram', {
      waiting: true,
      replied: false,
      error: false,
      routineFailed: false,
      nightShift: false,
      reminders: false,
      twinReport: false,
      workflow: false
    })
    const web = await c.call<ChatMeta>('chats:create', 'tester', root)
    void c.call('chats:send', web.id, 'test it', []).catch(() => undefined)
    await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).includes('Tester needs you'))
    const card = await cardMsg('Allow once')
    expect(String(card.params.text)).toContain('<pre>npm test</pre>')
    tg.press(OWNER, card.messageId!, tokenOf(card, 'Allow once'))
    await until(async () => (await responses()).length === 1)
    expect((await responses())[0].response.behavior).toBe('allow')
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).includes('✓ Allowed once'))
  })
})

describe('Telegram: the Night Shift morning report', { timeout: 60_000 }, () => {
  const tokenOf = (call: { params: any }, label: string): string => {
    for (const row of call.params.reply_markup.inline_keyboard) for (const b of row) if (b.text === label) return b.callback_data
    throw new Error(`no button ${label}`)
  }
  it('a filed report arrives with a Retry on a failed card, a press restarts it, and a reply goes to its agent', async () => {
    const { c } = await paired()
    await c.call('channels:setNotify', 'telegram', {
      waiting: false,
      replied: false,
      error: false,
      routineFailed: false,
      nightShift: true,
      reminders: false,
      twinReport: false,
      workflow: false
    })
    const repo = join(root, 'repo')
    await mkdir(repo)
    const git = (...a: string[]) =>
      execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'ignore' })
    git('init', '-b', 'main')
    await writeFile(join(repo, 'a.txt'), 'a')
    git('add', '.')
    git('commit', '-m', 'init')
    await c.call('todos:add', 'Fix the login page', null)
    const card = (await c.call<{ open: { id: string }[] }>('todos:board')).open[0]
    await c.call('todos:setPriority', card.id, 'high')
    await c.call('todos:assign', card.id, 'tester', repo)
    // Night Shift stays off: turned on inside its window (01:00-07:00 local) it would open a shift itself and Start now refuses.
    await c.call('nightShift:startNow')
    await until(async () => ((await c.call('nightShift:get')) as { active: { cards: unknown[] } | null }).active?.cards.length === 1)
    // The card's turn must have ended: a running card is not listed.
    await until(async () => {
      const t = (await c.call<{ open: { task?: { chatId: string } }[] }>('todos:board')).open[0]?.task
      return !!t && (await itemsOf(c, t.chatId)).some((i) => i.type === 'assistant')
    })
    await new Promise((r) => setTimeout(r, 500))
    await c.call('nightShift:stop')
    const head = await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).startsWith('<b>Night Shift'))
    expect(String(head.params.text)).toContain('Night Shift')
    const line = await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).startsWith('<b>Fix the login page</b>'))
    expect(JSON.stringify(line.params.reply_markup)).toContain('Retry')
    // A reply to the line reaches the card's agent in its task chat.
    tg.message(OWNER, 'also add a test', { reply_to_message: { message_id: line.messageId } })
    await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'Sent to @Tester')
    // Retry starts the card over in a fresh chat and edits the line.
    const oldChat = (await c.call<{ open: { task?: { chatId: string } }[] }>('todos:board')).open[0].task!.chatId
    tg.press(OWNER, line.messageId!, tokenOf(line, 'Retry'))
    await tg.waitFor((x) => x.method === 'editMessageText' && String(x.params.text).endsWith('↻ Retrying'))
    await until(async () => (await c.call<{ open: { task?: { chatId: string } }[] }>('todos:board')).open[0].task!.chatId !== oldChat)
    // The button was used: the same press again reads as expired.
    tg.press(OWNER, line.messageId!, tokenOf(line, 'Retry'))
    await tg.waitFor((x) => x.method === 'answerCallbackQuery' && x.params.text === 'This button expired. Open the report in the app.')
    // Let the retried turn end here, so teardown is not left closing it and freeing its worktree on a slow Windows.
    await until(async () => {
      const t = (await c.call<{ open: { task?: { chatId: string } }[] }>('todos:board')).open[0]?.task
      return !!t && t.chatId !== oldChat && (await itemsOf(c, t.chatId)).some((i) => i.type === 'assistant')
    })
  })
})

describe('Telegram channel: reminders', { timeout: 40_000 }, () => {
  const ID1 = '5b0f3f0e-6f43-4d7c-9a39-0d6f0c1e0a01'
  const ID2 = '5b0f3f0e-6f43-4d7c-9a39-0d6f0c1e0a02'
  const seed = (id: string, text: string) => ({
    id,
    text,
    at: Date.now() - 600_000,
    target: { kind: 'none' },
    setBy: 'user',
    via: 'composer',
    createdAt: Date.now() - 700_000,
    firedAt: null,
    late: false,
    snoozes: 0,
    done: null,
    updatedAt: Date.now() - 700_000
  })
  type Env = Awaited<ReturnType<typeof paired>>
  /** Stops the paired server, stores these reminders as due, and boots again: the start-up pass fires them. */
  async function restartWith(env: Env, items: ReturnType<typeof seed>[], before?: (c: Env['c']) => Promise<void>) {
    await before?.(env.c)
    env.c.ws.close()
    await env.s.close()
    started = null
    await writeFile(join(dataDir, 'reminders.json'), JSON.stringify({ v: 1, rev: 1, items }))
    const s2 = await boot()
    return { s: s2, c: await connect(s2.port) }
  }
  const firedMsg = (text: string) =>
    tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).includes(text) && x.params.reply_markup !== undefined)
  const rows = (call: { params: any }): { text: string; callback_data: string }[] => call.params.reply_markup.inline_keyboard.flat()

  it('a due reminder reaches the paired chat as ⏰ text with Late, and four buttons with r:<uuid>:<act> data under 64 bytes', async () => {
    const env = await paired()
    await restartWith(env, [seed(ID1, 'check CI')])
    const msg = await firedMsg('check CI')
    expect(String(msg.params.text)).toContain('⏰ check CI')
    expect(String(msg.params.text)).toContain('Late')
    expect(rows(msg).map((b) => b.text)).toEqual(['Done', '20 min', '1 hour', 'Tomorrow'])
    expect(rows(msg).map((b) => b.callback_data)).toEqual(['done', '20m', '1h', 'tomorrow'].map((a) => `r:${ID1}:${a}`))
    for (const b of rows(msg)) expect(Buffer.byteLength(b.callback_data)).toBeLessThan(64)
  })

  it('in Local mode the fired message has no Open line (no public address)', async () => {
    const env = await paired()
    await restartWith(env, [seed(ID1, 'check CI')])
    const msg = await firedMsg('check CI')
    expect(String(msg.params.text)).not.toContain('Open')
  })

  it('Tomorrow snoozes it: the buttons are cleared, the reply is Snoozed until tomorrow at 09:00 and reminders:list has the new at', async () => {
    const env = await paired()
    const { c } = await restartWith(env, [seed(ID1, 'check CI')])
    const msg = await firedMsg('check CI')
    tg.press(OWNER, msg.messageId!, `r:${ID1}:tomorrow`)
    await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'Snoozed until tomorrow at 09:00')
    await tg.waitFor((x) => x.method === 'editMessageReplyMarkup' && x.params.message_id === msg.messageId)
    const list = await c.call<{ id: string; at: number; done: unknown }[]>('reminders:list')
    const r = list.find((x) => x.id === ID1)!
    expect(r.at).toBeGreaterThan(Date.now())
    expect(r.done).toBeNull()
  })

  it('Done on a second reminder closes it, and a second press on the same message answers Already done', async () => {
    const env = await paired()
    const { c } = await restartWith(env, [seed(ID2, 'second one')])
    const msg = await firedMsg('second one')
    tg.press(OWNER, msg.messageId!, `r:${ID2}:done`)
    await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'Done')
    const closed = (await c.call<{ id: string; done: { how: string } | null }[]>('reminders:list')).find((x) => x.id === ID2)!
    expect(closed.done).not.toBeNull()
    tg.press(OWNER, msg.messageId!, `r:${ID2}:done`)
    await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'Already done')
  })

  it('a press from a stranger changes nothing', async () => {
    const env = await paired()
    const { c } = await restartWith(env, [seed(ID1, 'check CI')])
    const msg = await firedMsg('check CI')
    tg.press(STRANGER, msg.messageId!, `r:${ID1}:done`)
    await tg.waitFor((x) => x.method === 'answerCallbackQuery')
    await new Promise((r) => setTimeout(r, 300))
    expect((await c.call<{ id: string; done: unknown }[]>('reminders:list')).find((x) => x.id === ID1)!.done).toBeNull()
    expect(texts().filter((t) => t === 'Done')).toEqual([])
  })

  it('with the channel reminders toggle off nothing is sent', async () => {
    const env = await paired()
    await restartWith(
      env,
      [seed(ID1, 'toggle off reminder')],
      (c) =>
        c.call('channels:setNotify', 'telegram', {
          waiting: false,
          replied: false,
          error: false,
          routineFailed: false,
          nightShift: false,
          reminders: false,
          twinReport: false,
          workflow: false
        }) as Promise<unknown> as Promise<void>
    )
    // The reminder fired on boot. A command answered after it proves the bot is up and its delivery had its chance.
    tg.message(OWNER, '/help')
    await until(() => texts().some((t) => t.includes('/new')))
    expect(texts().some((t) => t.includes('toggle off reminder'))).toBe(false)
  })
})

describe('Telegram channel: /remind and /reminders', { timeout: 40_000 }, () => {
  type R = { id: string; text: string; at: number; via: string; target: { kind: string; chatId?: string }; done: { how: string } | null }
  const list = (c: Awaited<ReturnType<typeof connect>>) => c.call<R[]>('reminders:list')
  const sentTo = (text: string) => tg.sent().filter((p) => String(p.text) === text).length
  const hourIn = (at: number, zone: string) =>
    new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at)
  const seedOpen = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `5b0f3f0e-6f43-4d7c-9a39-${String(i).padStart(12, '0')}`,
      text: `open ${i}`,
      at: Date.now() + 86_400_000 + i * 60_000,
      target: { kind: 'none' },
      setBy: 'user',
      via: 'composer',
      createdAt: Date.now() - 1000 + i,
      firedAt: null,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: Date.now() - 1000
    }))

  it('/remind in 20m check CI confirms it, and reminders:list holds one with via channel and target none when there is no current chat', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/remind in 20m check CI')
    const ok = await tg.waitFor(
      (x) => x.method === 'sendMessage' && /^Reminding you (today|tomorrow) at \d\d:\d\d: check CI$/.test(String(x.params.text))
    )
    expect(ok).toBeDefined()
    const all = await list(c)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ text: 'check CI', via: 'channel', target: { kind: 'none' } })
    expect(all[0]!.at).toBeGreaterThan(Date.now() + 19 * 60_000)
  })

  it('with a current chat the target is that chat, and no turn runs: items unchanged and the fake claude not called', async () => {
    const inv = join(root, 'invocations.jsonl')
    vi.stubEnv('FAKE_INVOCATIONS_OUT', inv)
    const { c } = await paired()
    tg.message(OWNER, '/new tester')
    await until(() => texts().some((t) => t.startsWith('New chat:')))
    const chat = (await c.call<ChatMeta[]>('chats:list')).find((m) => m.agentName === 'tester')!
    const before = (await itemsOf(c, chat.id)).length
    tg.message(OWNER, '/remind in 1h water the plants')
    await until(async () => (await list(c)).length === 1)
    const r = (await list(c))[0]!
    expect(r.target).toMatchObject({ kind: 'chat', chatId: chat.id })
    expect(r.target).not.toHaveProperty('itemId')
    await until(() => texts().some((t) => t.endsWith(': water the plants')))
    expect((await itemsOf(c, chat.id)).length).toBe(before)
    expect(await readFile(inv, 'utf8').catch(() => '')).toBe('')
  })

  it('/remind with no time answers the error text and stores nothing', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/remind check CI')
    await until(() => texts().length > 1)
    expect(texts().at(-1)).toBe(REMIND_ERRORS.noTime)
    tg.message(OWNER, '/remind')
    await until(() => texts().includes('Say when, then what: /remind tomorrow 9am check the PR'))
    expect(await list(c)).toEqual([])
  })

  it('a redelivered /remind (the same update id) makes one reminder', async () => {
    const { s, c } = await paired()
    const id = tg.message(OWNER, '/remind in 1h once only')
    await until(() => texts().some((t) => t.endsWith(': once only')))
    c.ws.close()
    await s.close()
    started = null
    // As if the server died before the offset was written: that update comes again.
    const statePath = join(dataDir, 'channel-state.json')
    const st = JSON.parse(await readFile(statePath, 'utf8'))
    st.telegram.offset = id
    await writeFile(statePath, JSON.stringify(st))
    const s2 = await boot()
    const c2 = await connect(s2.port)
    // A command after it proves the redelivered copy was read first.
    tg.message(OWNER, '/where')
    await until(() => texts().filter((t) => t.startsWith('No current chat')).length >= 1)
    expect(await list(c2)).toHaveLength(1)
    expect(texts().filter((t) => t.endsWith(': once only'))).toHaveLength(1)
  })

  it("a stranger's /remind and /reminders get no answer and store nothing", async () => {
    const { c } = await paired()
    tg.message(STRANGER, '/remind in 1h x')
    tg.message(STRANGER, '/reminders')
    tg.message(OWNER, '/where')
    await until(() => texts().some((t) => t.startsWith('No current chat')))
    expect(tg.sent().filter((p) => Number(p.chat_id) === STRANGER)).toEqual([])
    expect(await list(c)).toEqual([])
  })

  it("the zone is settings.timeZone, else the server's zone", async () => {
    const { c } = await paired()
    tg.message(OWNER, '/remind tomorrow 9am server zone')
    await until(async () => (await list(c)).length === 1)
    const server = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(hourIn((await list(c))[0]!.at, server)).toBe('09:00')
    await c.call('app:setTimeZone', 'Asia/Tokyo')
    tg.message(OWNER, '/remind tomorrow 9am tokyo')
    await until(async () => (await list(c)).length === 2)
    const tokyo = (await list(c)).find((r) => r.text === 'tokyo')!
    expect(hourIn(tokyo.at, 'Asia/Tokyo')).toBe('09:00')
    await until(() => texts().some((t) => /^Reminding you (today|tomorrow) at 09:00: tokyo$/.test(t)))
  })

  it('/reminders lists two soonest first with Done and Cancel; Cancel answers Cancelled and clears that row; Done closes the other', async () => {
    const { c } = await paired()
    tg.message(OWNER, '/remind in 3h later one')
    await until(async () => (await list(c)).length === 1)
    tg.message(OWNER, '/remind in 1h sooner one')
    await until(async () => (await list(c)).length === 2)
    tg.message(OWNER, '/reminders')
    const head = await tg.waitFor((x) => x.method === 'sendMessage' && x.params.text === 'You have 2 open reminders:')
    const rowA = await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).endsWith('\nsooner one'))
    const rowB = await tg.waitFor((x) => x.method === 'sendMessage' && String(x.params.text).endsWith('\nlater one'))
    expect(head.params.reply_markup).toBeUndefined()
    const order = tg.calls.filter((x) => x.method === 'sendMessage' && x.params.reply_markup).map((x) => String(x.params.text))
    expect(order.findIndex((t) => t.endsWith('sooner one'))).toBeLessThan(order.findIndex((t) => t.endsWith('later one')))
    const all = await list(c)
    const sooner = all.find((r) => r.text === 'sooner one')!
    const later = all.find((r) => r.text === 'later one')!
    const btn = (m: { params: any }) =>
      m.params.reply_markup.inline_keyboard.flat().map((b: { text: string; callback_data: string }) => [b.text, b.callback_data])
    expect(btn(rowA)).toEqual([
      ['Done', `r:${sooner.id}:done`],
      ['Cancel', `r:${sooner.id}:cancel`]
    ])
    tg.press(OWNER, rowA.messageId!, `r:${sooner.id}:cancel`)
    await until(() => texts().includes('Cancelled'))
    await tg.waitFor((x) => x.method === 'editMessageReplyMarkup' && x.params.message_id === rowA.messageId)
    expect((await list(c)).find((r) => r.id === sooner.id)!.done).toMatchObject({ how: 'cancelled' })
    tg.press(OWNER, rowB.messageId!, `r:${later.id}:done`)
    await until(() => texts().includes('Done'))
    expect((await list(c)).find((r) => r.id === later.id)!.done).toMatchObject({ how: 'done' })
    expect(sentTo('Cancelled')).toBe(1)
  })

  it('/reminders with none open answers No open reminders.', async () => {
    await paired()
    tg.message(OWNER, '/reminders')
    await until(() => texts().includes('No open reminders.'))
  })

  it("the 200-open cap: the 201st /remind answers the service's cap message", async () => {
    const env = await paired()
    env.c.ws.close()
    await env.s.close()
    started = null
    await writeFile(join(dataDir, 'reminders.json'), JSON.stringify({ v: 1, rev: 1, items: seedOpen(200) }))
    const s2 = await boot()
    const c2 = await connect(s2.port)
    tg.message(OWNER, '/remind in 1h one too many')
    await until(() => texts().some((t) => t.includes('at most 200 open reminders')))
    expect((await list(c2)).filter((r) => r.done === null)).toHaveLength(200)
  })
})
