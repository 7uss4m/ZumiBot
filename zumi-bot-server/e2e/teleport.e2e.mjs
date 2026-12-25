// End-to-end check of Teleport (docs/architecture/teleport.md): two built servers in VPS mode on two loopback ports, each with the FAKE
// claude, real git and its own clone of one repository. No real CLI call is made and no login or quota is used.
// Usage: npm run e2e:teleport (builds first)
//
// Steps:
//  1. B invites A as its own server; before B allows moves, A's dialog says so. B's switch in Settings turns it on.
//  2. A's chat (a session, an unsaved edit, a new file, an ignored .env) opens Move to another server…: B does not know the
//     repository, so the move is blocked until its folder is typed; .env is listed unticked.
//  3. Move: the bar takes the composer's place on A, B holds the chat with its messages, session and unsaved files, .env stays.
//  4. A turn on B resumes the same session in B's folder, is told of the new one, and changes a file; A cannot be written to.
//  5. Bring back: A has the reply and the file, in its own folder, and its composer again; B's copy is locked.
//  6. From B: Move to A waits as an offer until A may take it, then A collects it.
//
// Hard rules enforced here: every server gets a throwaway HOME, agents dir, data dir and vault key; only the mkdtemp dirs made here
// (plus the harness's own) are deleted; both servers and Chromes are stopped in `finally`; overall timeout 5 min.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-claude.mjs', import.meta.url))
const SHOTS = fileURLToPath(new URL('./screenshots/', import.meta.url))
const AGENT = 'e2e-teleport'
const PREFIX = 'zumibot-e2e-teleport-'
const OVERALL_TIMEOUT = 5 * 60_000
const T = 20_000
const SID = '0a1b2c3d-4e5f-4a60-8172-93a4b5c6d7e8'

const t0 = Date.now()
const ok = (m) => console.log(`PASS ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const made = [] // every mkdtemp dir made here
const servers = [] // every server started here, for `finally`

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

async function stopAll() {
  const all = servers.splice(0)
  await Promise.all(
    all.map(async (h) => {
      const pid = h.server.pid
      await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
      try {
        process.kill(pid, 0)
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    })
  )
}

// ---------- the fake claude's scripts ----------
const line = (o) => JSON.stringify(o)
const init = (sid) => line({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-haiku-5-5', permissionMode: 'default' })
const say = (sid, text) =>
  line({
    type: 'assistant',
    message: {
      model: 'claude-haiku-5-5',
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: null,
      usage: { input_tokens: 2, output_tokens: 2 }
    },
    parent_tool_use_id: null,
    session_id: sid,
    uuid: randomUUID()
  })
const result = (sid, text) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, uuid: randomUUID() })

/** One server under test: its harness, its fake's script dir and the helpers that read its stored state. */
async function boot(name) {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${name}-${n}-`))), made.at(-1))
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const scripts = await mk('scripts')
  const logs = await mk('logs')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Works in a repository.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const invocations = join(logs, 'invocations.jsonl')
  const h = await start({
    mode: 'vps',
    fake: FAKE,
    dataDir,
    agentsDir,
    env: {
      ZUMIBOT_TEST_PEER_HTTP: '1',
      FAKE_STDOUT_DIR: scripts,
      FAKE_INVOCATIONS_OUT: invocations
    }
  })
  servers.push(h)
  const page = h.page
  // One raw RPC over a fresh /ws socket from the page, so the auth cookie rides along.
  const rpc = (method, ...args) =>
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
  const jsonl = async (file) =>
    (await readFile(file, 'utf8').catch(() => ''))
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l))
  const s = {
    name,
    h,
    page,
    dataDir,
    rpc,
    script: (agent, ...lines) => writeFile(join(scripts, `${agent}.jsonl`), lines.flat().join('\n') + '\n'),
    chats: async () => (await readFile(join(dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats,
    items: async (id) => readFile(join(dataDir, 'chats', `${id}.json`), 'utf8').then(JSON.parse, () => []),
    meta: async (id) => (await s.chats()).find((c) => c.id === id),
    runs: async () => (await jsonl(invocations)).map((r) => r.args).filter((a) => a.includes('--agent')),
    claudeDir: join(h.root, 'home', '.claude')
  }
  return s
}

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', '-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
const read = (...p) => readFile(join(...p), 'utf8')
const text = async (loc) => ((await loc.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()
const composer = (page) => page.locator(tid('composer-input'))
const shot = (page, name) => page.screenshot({ path: join(SHOTS, `teleport-${name}.png`) })
const sessionFile = (s, cwd) => join(s.claudeDir, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${SID}.jsonl`)

/** Opens the dialog from the chat's row menu, or the chat header's button. */
async function openDialog(s, id, from = 'menu') {
  if (from === 'header') await s.page.click(tid('chat-teleport'))
  else {
    const row = s.page.locator(`${tid('chat-row')}[data-chat-id="${id}"]`)
    if ((await row.count()) === 0)
      await s.page
        .locator(`${tid('agent-row')}[data-agent-name="${AGENT}"] ~ button.chevron, .row-action.chevron`)
        .first()
        .click()
    await row.click({ button: 'right' })
    await s.page.click(tid('chat-menu-teleport'))
  }
  const dialog = s.page.locator(tid('teleport-dialog'))
  await dialog.waitFor({ timeout: T })
  return dialog
}
const markOf = async (s, id) => (await s.meta(id))?.teleport?.state ?? null
const markIs = (s, id, state) => waitFor(async () => (await markOf(s, id)) === state, T, `the chat on ${s.name} to be "${state}"`)

async function main() {
  await mkdir(SHOTS, { recursive: true })
  const work = await realpath((made.push(await mkdtemp(join(tmpdir(), `${PREFIX}work-`))), made.at(-1)))
  const repoA = join(work, 'on-a', 'project')
  const repoB = join(work, 'on-b', 'elsewhere')
  await mkdir(repoA, { recursive: true })
  git(repoA, 'init', '-q', '-b', 'main')
  await writeFile(join(repoA, '.gitignore'), '.env\n')
  await writeFile(join(repoA, 'code.txt'), 'one\n')
  git(repoA, 'add', '-A')
  git(repoA, 'commit', '-q', '-m', 'first')
  git(work, 'clone', '-q', repoA, repoB)

  const [a, b] = await Promise.all([boot('a'), boot('b')])

  // ---- 1. pair; moving chats is a permission of its own ----
  const invite = await b.rpc('peers:invite', { agents: [], auto: false, mine: true })
  const secret = invite.code.split('#')[1]
  const paired = await a.rpc('peers:add', invite.code, 'vps', true)
  assert(paired.ok === true, `A could not pair: ${JSON.stringify(paired)}`)
  const inbound = (await b.rpc('peers:list')).inbound[0]
  await b.rpc('peers:updateInbound', inbound.id, { label: 'pc' })
  assert(inbound.teleport === false, 'a new pairing may move chats')

  const chat = await a.rpc('chats:create', AGENT, repoA)
  await a.script(AGENT, init(SID), say(SID, 'Started on A'), result(SID, 'Started on A'))
  await a.rpc('chats:send', chat.id, 'Start the work')
  await waitFor(async () => (await a.meta(chat.id))?.inFlight === false, T, "A's turn to end")
  await mkdir(join(sessionFile(a, repoA), '..'), { recursive: true })
  await writeFile(sessionFile(a, repoA), line({ type: 'user', sessionId: SID, cwd: repoA }) + '\n')
  await writeFile(join(repoA, 'code.txt'), 'one\nunsaved on A\n')
  await writeFile(join(repoA, 'new.txt'), 'never committed\n')
  await writeFile(join(repoA, '.env'), 'KEY=only-on-a\n')

  await a.page.goto(`${a.h.origin}/chat/${chat.id}`)
  await composer(a.page).waitFor({ timeout: 30_000 })
  let dialog = await openDialog(a, chat.id, 'header')
  await dialog.locator(tid('teleport-check-error')).waitFor({ timeout: T })
  assert(
    (await text(dialog.locator(tid('teleport-check-error')))).includes('does not allow chats to be moved'),
    'the refusal is not explained'
  )
  assert(await dialog.locator(tid('teleport-go')).isDisabled(), 'Move is on without permission')
  await a.page.keyboard.press('Escape')
  await b.page.goto(`${b.h.origin}/settings/peers`)
  const allow = b.page.locator(tid('peer-inbound-teleport'))
  await allow.waitFor({ timeout: 30_000 })
  await allow.click()
  await waitFor(async () => (await b.rpc('peers:list')).inbound[0].teleport === true, T, "B's switch to be saved")
  await shot(b.page, 'settings')
  ok('1 paired; a move was refused until "May move chats here and back" was turned on in B\'s Settings')

  // ---- 2. the check ----
  dialog = await openDialog(a, chat.id)
  await dialog.locator('[data-kind="noRepo"]').waitFor({ timeout: T })
  assert(await dialog.locator(tid('teleport-go')).isDisabled(), 'Move is on though B has no repository')
  await dialog.locator(tid('teleport-folder')).fill(repoB)
  await a.page.keyboard.press('Enter')
  const env = dialog.locator('input[data-path=".env"]')
  await env.waitFor({ timeout: T })
  assert(!(await env.isChecked()), '.env is ticked by itself')
  await waitFor(async () => dialog.locator(tid('teleport-go')).isEnabled(), T, 'Move to be enabled')
  await shot(a.page, 'dialog')
  ok('2 the unknown repository blocked the move until its folder on B was typed; .env was listed, unticked')

  // ---- 3. move ----
  await dialog.locator(tid('teleport-go')).click()
  await dialog.waitFor({ state: 'detached', timeout: T })
  await markIs(a, chat.id, 'away')
  await markIs(b, chat.id, 'here')
  const bar = a.page.locator(tid('teleport-bar'))
  await waitFor(async () => (await text(bar)).startsWith('This chat is on vps.'), T, "A's bar")
  assert((await composer(a.page).count()) === 0, 'A still shows a composer')
  assert((await bar.locator(tid('teleport-open')).getAttribute('href')) === `${b.h.origin}/chat/${chat.id}`, 'Open there points elsewhere')
  await shot(a.page, 'away')
  const onB = await b.meta(chat.id)
  assert((await read(onB.cwd, 'code.txt')) === 'one\nunsaved on A\n', 'the unsaved edit is not on B')
  assert((await read(onB.cwd, 'new.txt')) === 'never committed\n', 'the new file is not on B')
  assert(!existsSync(join(onB.cwd, '.env')), 'the unticked .env travelled')
  assert(git(repoB, 'status', '--porcelain') === '' && git(repoB, 'branch', '--show-current') === 'main', "B's own checkout was touched")
  assert((await read(repoA, 'code.txt')) === 'one\nunsaved on A\n', "A's folder changed")
  assert(existsSync(sessionFile(b, onB.cwd)), 'the session is not on B')
  assert(
    (await b.items(chat.id)).some((i) => i.type === 'user' && i.text === 'Start the work'),
    'the messages are not on B'
  )
  ok(
    `3 the chat, its session, the unsaved edit and the new file are on B in ${onB.cwd.replace(work, '')}; .env and B's own checkout are untouched`
  )

  // ---- 4. the agent carries on there ----
  await b.script(
    AGENT,
    init(SID),
    `#WRITE_FILE ${line({ path: join(onB.cwd, 'code.txt'), content: 'one\nunsaved on A\nand B\n' })}`,
    say(SID, 'Continued on B'),
    result(SID, 'Continued on B')
  )
  await b.page.goto(`${b.h.origin}/chat/${chat.id}`)
  await composer(b.page).waitFor({ timeout: 30_000 })
  assert((await text(b.page.locator(tid('teleport-chip')))) === 'from pc', "B's chip does not say where the chat came from")
  await composer(b.page).click()
  await b.page.keyboard.type('Go on')
  await b.page.click(tid('send-button'))
  await waitFor(async () => (await b.items(chat.id)).some((i) => i.type === 'user' && i.text === 'Go on'), T, "B's message")
  await waitFor(async () => (await b.meta(chat.id))?.inFlight === false, T, "B's turn to end")
  const run = (await b.runs()).at(-1)
  assert(run[run.indexOf('--resume') + 1] === SID, `B's run did not resume the session: ${run.join(' ')}`)
  const refused = await a.rpc('chats:send', chat.id, 'Both at once').then(
    () => null,
    (e) => e.message
  )
  assert(refused?.includes('lives on another server'), `A took a message for a chat that is on B: ${refused}`)
  await b.page.getByText('This chat moved here from pc.').waitFor({ timeout: T })
  await shot(b.page, 'here')
  ok('4 B resumed the same session and changed a file; A refused a message meanwhile')

  // ---- 5. back home ----
  await a.page.click(tid('teleport-back'))
  dialog = a.page.locator(tid('teleport-dialog'))
  await waitFor(async () => dialog.locator(tid('teleport-go')).isEnabled(), T, 'Bring back to be enabled')
  await shot(a.page, 'back')
  await dialog.locator(tid('teleport-go')).click()
  await waitFor(async () => (await markOf(a, chat.id)) === null, T, 'the chat to be home')
  await markIs(b, chat.id, 'away')
  await composer(a.page).waitFor({ timeout: T })
  const home = await a.meta(chat.id)
  assert(home.cwd === repoA, `the chat came home to ${home.cwd}`)
  assert((await read(repoA, 'code.txt')) === 'one\nunsaved on A\nand B\n', "B's change is not on A")
  assert(
    (await read(repoA, 'new.txt')) === 'never committed\n' && (await read(repoA, '.env')) === 'KEY=only-on-a\n',
    "A's own files changed"
  )
  assert(git(repoA, 'branch', '--show-current') === 'main' && git(repoA, 'log', '--oneline').split('\n').length === 1, "A's branch moved")
  await a.page.getByText('Continued on B').first().waitFor({ timeout: T })
  const barB = b.page.locator(tid('teleport-bar'))
  await waitFor(async () => (await text(barB)).includes('This chat is on pc.'), T, "B's bar")
  ok("5 Bring back put the reply and the file in A's own folder, on its own branch; B's copy is locked")

  // ---- 6. a chat born on B is offered to A ----
  const born = await b.rpc('chats:create', AGENT, repoB)
  await b.script(AGENT, init(SID), say(SID, 'Born on B'), result(SID, 'Born on B'))
  await b.rpc('chats:send', born.id, 'Hello from B')
  await waitFor(async () => (await b.meta(born.id))?.inFlight === false, T, "B's second turn to end")
  await b.page.goto(`${b.h.origin}/chat/${born.id}`)
  await composer(b.page).waitFor({ timeout: 30_000 })
  const offer = await openDialog(b, born.id)
  await waitFor(async () => (await text(offer.locator(tid('teleport-go')))) === 'Move when it is online', T, 'the offer button')
  await offer.locator(tid('teleport-go')).click()
  await b.page.locator(tid('teleport-offer')).waitFor({ timeout: T })
  assert((await composer(b.page).count()) === 1, 'an offered chat lost its composer')
  for (const width of [1280, 390]) {
    await b.page.setViewportSize({ width, height: 720 })
    const [line, box] = await Promise.all([
      b.page.locator(tid('teleport-offer')).boundingBox(),
      b.page.locator('.composer-box').boundingBox()
    ])
    assert(
      Math.abs(line.x - box.x) <= 1 && Math.abs(line.width - box.width) <= 1,
      `at ${width}px the waiting line (${line.x}, ${line.width}) does not line up with the message box (${box.x}, ${box.width})`
    )
    await shot(b.page, width === 390 ? 'offered-phone' : 'offered')
  }
  await b.page.setViewportSize({ width: 1280, height: 720 })
  await sleep(1500)
  assert((await markOf(b, born.id)) === 'offered', 'A took a chat without permission')
  await a.rpc('peers:updateOutbound', (await a.rpc('peers:list')).outbound[0].id, { teleport: true })
  await waitFor(async () => (await markOf(a, born.id)) === 'here', 40_000, 'A to collect the offered chat')
  await markIs(b, born.id, 'away')
  assert(
    (await a.items(born.id)).some((i) => i.type === 'user' && i.text === 'Hello from B'),
    'the offered chat has no messages on A'
  )
  ok('6 a chat born on B waited as an offer, usable, until A allowed it, then A collected it')

  for (const s of [a, b]) {
    const out = s.h.output.join('')
    assert(!out.includes(secret) && !out.includes('only-on-a'), `${s.name}'s output holds a secret`)
    const bad = unexpectedErrors(s.h.errors, [])
    assert(bad.length === 0, `${s.name}: unexpected errors: ${bad.join(' | ')}`)
  }
  ok("no secret in either server's output, no console or server errors")
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stopAll().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  for (const h of servers) await h.page.screenshot({ path: join(SHOTS, `teleport-failed-${servers.indexOf(h)}.png`) }).catch(() => {})
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stopAll()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:teleport FAILED' : 'e2e:teleport passed')
process.exit(failed ? 1 : 0)
