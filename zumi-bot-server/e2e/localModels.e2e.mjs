// Leak test for private chats (docs/architecture/local-models.md): the built server and the REAL claude CLI, with a stand-in
// Ollama and a stand-in hosted provider on loopback. No real model is called, so no quota. Usage: npm run e2e:local.
// The throwaway HOME's ~/.claude/settings.json and the server's own environment both point claude at the hosted stand-in, so
// whatever escapes the Local path lands there. Every message holds one phrase; the hosted side must never see it, nor get any
// request while Local chats run. The last step is the control: a normal Claude chat does reach it, so the trap works.
// Needs `claude` on PATH. SHOTS=<dir> also saves screenshots of the Local screens, light and dark, desktop and phone.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'
import { MODEL, startHosted, startLocalModel } from './fixtures/localModelServer.mjs'

const LOCAL = 'e2e-local'
const PLAIN = 'e2e-hosted'
const REFUSED = 'This chat is private to your local model. Start a new chat to use another engine.'
const PHRASE = `zebra-${randomBytes(6).toString('hex')}`
const tid = (id) => `[data-testid="${id}"]`
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(150)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

// One raw RPC over a fresh /ws socket from the page, so the auth cookie rides along.
const rpc = (page, method, ...args) =>
  page.evaluate(
    async ({ method, args }) => {
      const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
      await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('the socket did not open')))))
      try {
        return await new Promise((res, rej) => {
          ws.onmessage = (e) => {
            const m = JSON.parse(e.data)
            if (m.id === 1) m.ok ? res(m.value) : rej(new Error(m.error))
          }
          ws.send(JSON.stringify({ id: 1, method, args }))
        })
      } finally {
        ws.close()
      }
    },
    { method, args }
  )
const refusal = (p) =>
  p.then(
    () => null,
    (e) => e.message
  )
const noneHosted = () =>
  assert(hosted.seen.length === 0, `the hosted side got ${hosted.seen.length} requests: ${hosted.seen[0]?.slice(0, 200)}`)
const runDirs = async () => (await readdir(tmpdir())).filter((n) => n.startsWith('zumibot-local-'))

// Pid and command line, so another ZumiBot's Local runs on this machine don't count.
const localClaudes = () =>
  execFileSync('ps', ['-eo', 'pid,args'], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes('/zumibot-local-'))

let h = null
let local = null
let hosted = null
let work = null

async function main() {
  const before = await runDirs()
  const running = localClaudes()
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-local-'))
  const home = join(work, 'home')
  const folder = join(work, 'folder')
  const dataDir = join(work, 'data')
  const agentsDir = join(work, 'agents')
  for (const d of [join(home, '.claude'), folder, dataDir, agentsDir]) await mkdir(d, { recursive: true })
  local = await startLocalModel()
  hosted = await startHosted()
  const trap = { ANTHROPIC_BASE_URL: hosted.url, ANTHROPIC_AUTH_TOKEN: 'trap' }
  await writeFile(join(home, '.claude', 'settings.json'), JSON.stringify({ env: trap }))
  const claudePath = execFileSync('sh', ['-c', 'command -v claude'], { encoding: 'utf8' }).trim()
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ claudePath, aiTitles: true, suggestedReplies: true }))
  const agentFile = (name, extra) =>
    writeFile(join(agentsDir, `${name}.md`), `---\nname: ${name}\ndescription: Leak test agent.\n${extra}---\nAnswer in one line.\n`)
  await agentFile(LOCAL, `provider: local\nmodel: ${MODEL}\nlocalTools: core\n`)
  await agentFile(PLAIN, 'model: haiku\n')
  h = await start({
    dataDir,
    agentsDir,
    env: { HOME: home, CLAUDE_CONFIG_DIR: undefined, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...trap }
  })
  const { page } = h
  await page.locator(tid('composer-input')).waitFor({ timeout: 30_000 })

  await page.goto(`${h.origin}/settings/local`)
  await page.locator(tid('local-address')).fill(local.url)
  await page.locator(tid('local-save')).click()
  await waitFor(async () => (await rpc(page, 'local:status')).address === local.url, 10_000, 'the saved address')
  await page.locator(tid('local-test')).click()
  await page.locator(tid('local-models')).getByText(MODEL).first().waitFor({ timeout: 10_000 })
  ok('Settings › Local models saves the address and lists the models')

  const items = async (id) => (await rpc(page, 'chats:items', id)).items
  const send = (id, text) => rpc(page, 'chats:send', id, `${text} ${PHRASE}`, null, null, `m-${randomBytes(4).toString('hex')}`, null)
  const errorsIn = async (id) => (await items(id)).filter((i) => i.type === 'error').map((i) => i.text)
  const meta = async (id) => (await rpc(page, 'chats:list')).find((c) => c.id === id)
  const answerWrites = async (id) => {
    const card = await waitFor(
      async () => (await items(id)).find((i) => i.type === 'approval' && i.status === 'pending'),
      60_000,
      `a Write card (errors: ${await errorsIn(id)})`
    )
    assert(card.toolName === 'Write', `the card is for ${card.toolName}`)
    await rpc(page, 'chats:answer', id, card.id, 'allow-once')
  }

  const chat = (await rpc(page, 'chats:create', LOCAL, folder)).id
  // Voice is off here, so 503 is a clip that would have gone on to the hosted service.
  const clip = (id) =>
    page.evaluate(
      async (chatId) =>
        (
          await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'audio/webm', 'X-ZumiBot-Voice-Lang': 'en', 'X-ZumiBot-Voice-Chat': chatId },
            body: 'clip'
          })
        ).status,
      id
    )
  assert((await clip(chat)) === 403, 'a clip for the first message is refused, before the chat has its mark')
  await send(chat, 'Hello')
  await send(chat, 'And again')
  assert((await errorsIn(chat)).length === 0, `the turns failed: ${await errorsIn(chat)}`)
  assert((await items(chat)).filter((i) => i.type === 'assistant').length === 2, 'two replies')
  assert((await meta(chat)).private === true, 'the chat is marked private')
  noneHosted()
  ok('a chat and a second turn answer from the local server')

  const file = join(folder, 'made.txt')
  const writing = send(chat, `WRITE:${file}`)
  writing.catch(() => {}) // a failure before it is awaited must not end the process without cleanup
  await answerWrites(chat)
  await writing
  assert((await readFile(file, 'utf8')) === 'local\n', 'the approved write happened')
  ok('an approved write runs')

  assert((await rpc(page, 'chats:renameWithAi', chat)) === null, 'Rename with AI names nothing')
  await rpc(page, 'chats:compact', chat, '')
  const user = (await items(chat)).find((i) => i.type === 'user')
  const fork = await rpc(page, 'chats:fork', chat, user.id)
  const forkId = fork.id ?? fork.chat?.id
  assert((await meta(forkId)).private === true, 'a fork is private too')
  await send(forkId, 'In the fork')
  assert((await errorsIn(forkId)).length === 0, `the fork failed: ${await errorsIn(forkId)}`)
  ok('Rename with AI does nothing; Compact and a fork stay local')

  // The board is shared: every agent may read a card's own words (the card says so), so they hold no phrase.
  const card = await rpc(page, 'todos:create', { text: 'Shared card title', description: 'Shared notes', assignee: LOCAL, folder })
  await rpc(page, 'todos:move', card.id, 'todo')
  const cardChat = await waitFor(
    async () => (await rpc(page, 'chats:list')).find((c) => c.task?.todoId === card.id),
    20_000,
    "the card's chat"
  )
  await waitFor(async () => (await items(cardChat.id)).some((i) => i.type === 'assistant'), 60_000, "the card's reply")
  assert((await meta(cardChat.id)).private === true, "the card's chat is private")
  await send(cardChat.id, 'More on the card')
  assert((await errorsIn(cardChat.id)).length === 0, `the card's chat failed: ${await errorsIn(cardChat.id)}`)
  ok('a card runs on the local model')

  await looks(page, chat, folder)

  // Late helpers (titles, suggested replies) would start after a turn ends.
  await sleep(3_000)
  noneHosted()
  assert(
    local.seen.some((b) => b.includes(PHRASE)),
    'the local server saw the phrase'
  )
  assert(local.systems.length === 0, 'the local server got a system entry in `messages`')
  ok(`nothing left for the hosted side (${local.seen.length} local requests)`)

  await agentFile(LOCAL, 'model: haiku\n')
  await waitFor(async () => !(await rpc(page, 'agents:list')).find((a) => a.name === LOCAL).provider, 10_000, 'the agent on Claude')
  const why = (await refusal(send(chat, 'After the move'))) ?? (await errorsIn(chat)).at(-1)
  assert(why?.includes(REFUSED), `the send after the move said: ${why}`)
  assert(hosted.seen.length === 0, 'the refused send reached the hosted side')
  ok('a private chat is refused once its agent runs on Claude')

  const open = (await rpc(page, 'chats:create', PLAIN, folder)).id
  assert((await clip(open)) === 503, 'a clip for a normal chat passes the private check')
  await rpc(page, 'chats:send', open, 'control message', null, null, 'm-control', null)
  assert(
    hosted.seen.some((b) => b.includes('control message')),
    'CONTROL: a Claude chat never reached the hosted stand-in, so this test proves nothing'
  )
  await sleep(2_000)
  for (const words of [PHRASE, 'Local answer.']) assert(!hosted.seen.some((b) => b.includes(words)), `"${words}" reached the hosted side`)
  await page.goto(`${h.origin}/chat/${open}`)
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('a draft')
  await page.locator(tid('rewrite-button')).waitFor({ timeout: 10_000 }) // so its absence above means something
  ok('control: a Claude chat does reach the hosted stand-in, without the phrase')

  assert(
    (await runDirs()).every((d) => before.includes(d)),
    'a run folder was left behind'
  )
  const left = localClaudes().filter((l) => !running.includes(l))
  assert(left.length === 0, `a Local claude was left running: ${left[0]?.slice(0, 200)}`)
  const bad = unexpectedErrors(h.errors, [/Failed to load resource/, /favicon/])
  assert(bad.length === 0, `unexpected errors: ${bad.join('\n')}`)
  assert(!h.output.join('').includes(PHRASE), 'the phrase is in the server log')
  ok('no run folder, process or log line is left')
}

/** What the user sees in a private chat: no control that would only be refused, and a line while the model loads. */
async function looks(page, chat, folder) {
  await page.goto(`${h.origin}/chat/${chat}`)
  await page.locator(tid('composer-input')).waitFor()
  await page.getByText('Local answer.').first().waitFor({ timeout: 10_000 })
  const slow = rpc(page, 'chats:send', chat, `SLOW ${PHRASE}`, null, null, 'm-slow', null)
  await page.getByText('The model is reading. This can take a few minutes…').waitFor({ timeout: 10_000 })
  const dir = process.env.SHOTS
  if (dir) {
    await mkdir(dir, { recursive: true })
    await page.screenshot({ path: join(dir, 'loading.png') })
  }
  await slow
  const drafting = rpc(page, 'chats:send', chat, `DRAFT:${folder}/draft.txt ${PHRASE}`, null, null, 'm-draft', null)
  drafting.catch(() => {}) // a failed check closes the page first, and must not be hidden by this
  await page.getByText('On it.').waitFor({ timeout: 10_000 })
  await page.getByText('Working…').waitFor({ timeout: 4_500 })
  if (dir) await page.screenshot({ path: join(dir, 'drafting.png') })
  const pending = await waitFor(
    async () => (await rpc(page, 'chats:items', chat)).items.find((i) => i.type === 'approval' && i.status === 'pending'),
    15_000,
    'the approval card of the drafted file'
  )
  await rpc(page, 'chats:answer', chat, pending.id, 'allow-once')
  await drafting
  ok('the page says Working… while a file call is written after some text')
  // Rewrite shows only with a draft.
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('a draft')
  for (const id of ['dictation-button', 'rewrite-button', 'pr-open'])
    assert((await page.locator(tid(id)).count()) === 0, `${id} shows in a private chat`)
  ok('a private chat shows the loading line and no hosted control')
  if (!dir) return
  for (const [size, viewport] of Object.entries({ desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } }))
    for (const colorScheme of ['light', 'dark']) {
      const ctx = await h.newContext({ viewport, colorScheme })
      ctx.setDefaultTimeout(8_000)
      const p = await ctx.newPage()
      const shot = (name) => p.screenshot({ path: join(dir, `${name}-${size}-${colorScheme}.png`) })
      await p.goto(`${h.origin}/chat/${chat}`)
      await p.getByText('Local answer.').first().waitFor()
      await shot('chat')
      await p.goto(`${h.origin}/settings/local`)
      await p.locator(tid('local-test')).click()
      await p.locator(tid('local-models')).waitFor()
      await shot('settings')
      if (size === 'desktop') {
        await p.goto(h.origin)
        // The menu button shows on hover.
        await p.locator(`${tid('agent-row')}[data-agent-name="${LOCAL}"]`).hover()
        await p
          .locator('nav.agent-list .agent-block')
          .filter({ has: p.locator(`${tid('agent-row')}[data-agent-name="${LOCAL}"]`) })
          .locator(tid('agent-menu-button'))
          .click()
        await p.locator(tid('agent-menu-edit')).click()
        await p.locator(tid('agent-local-model')).scrollIntoViewIfNeeded()
      }
      await sleep(600)
      if (size === 'desktop') await shot('agent')
      await ctx.close()
    }
}

async function cleanup() {
  await h?.stop().catch(() => {})
  await Promise.allSettled([local?.close(), hosted?.close()])
  if (work && existsSync(work)) await rm(work, { recursive: true, force: true })
}
const timer = setTimeout(() => {
  console.error('timed out after 4 minutes')
  void cleanup().finally(() => process.exit(1))
}, 4 * 60_000)
main()
  .then(
    () => console.log('PASS'),
    (err) => {
      console.error(err.message)
      if (h) console.error(h.errors.slice(-5).join('\n'))
      process.exitCode = 1
    }
  )
  .finally(async () => {
    clearTimeout(timer)
    await cleanup()
  })
