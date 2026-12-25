// End-to-end check of Proof Reel in the built server + web UI, with a FAKE claude but everything else real: the MCP
// bridges, the background process, the agent's Chrome, the recorder and ffmpeg. No quota is used.
// Usage: npm run e2e:proof   (builds first; needs ffmpeg with libx264, and says so)
//
// The flow: a card with "Record proof" on goes to an agent in a repo with worktrees; the work turn writes a file and the
// card lands in In review; the agent then starts the app, films two steps, and the card shows the clip with its steps, a
// player that plays and seeks, and no trace of the turn as a reply; Send back from step 2 reaches the agent with that
// frame; the next proof has nothing to show and says why, with the button to record again; Approve moves the card to Done;
// an app that another process serves is refused; and the server starts again with everything in place.
//
// Hard rules: nothing in ~/.claude is touched (the harness gives a throwaway HOME, agents dir and data dir); only the
// mkdtemp dirs made here are deleted, in `finally`; the server and Chrome are stopped in `finally`; overall timeout 4 min.
//
// E2E_SHOTS_DIR=<dir> also writes screenshots of the card: light, dark, a 375 px phone and reduced motion.

import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { freePort, start, unexpectedErrors } from './harness.mjs'

const run = promisify(execFile)
const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-browser-claude.mjs', import.meta.url))
const PREFIX = 'cb-proof-'
const AGENT = 'e2e-filmer'
const T = 15_000
const SHOTS = process.env.E2E_SHOTS_DIR ?? null

let h = null
let other = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}
const git = (cwd, ...args) => run('git', args, { cwd }).then((r) => r.stdout.trim())
const boardOf = async () => readFile(join(h.dataDir, 'todos.json'), 'utf8').then(JSON.parse)
const cardOf = async (id) => (await boardOf()).items.find((i) => i.id === id)
const chatOf = async (id) => (await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats.find((c) => c.id === id)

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

// The proof turn runs by itself, so the user's part is played beside it: starting the app needs a yes each time (this fake
// calls the bridge directly, past the CLI's own card, which is where "Allow for this chat" is remembered).
let approving = true
async function approve(page, chatId) {
  while (approving && h) {
    const items = (await rpc(page, 'chats:items', chatId).catch(() => ({ items: [] }))).items
    const card = items.find((i) => i.type === 'approval' && i.status === 'pending')
    if (card) {
      assert(card.toolName.endsWith('processes__start'), `an approval for ${card.toolName}`)
      await rpc(page, 'chats:answer', chatId, card.id, 'allow-once')
      return
    }
    await sleep(150)
  }
}

async function stop() {
  approving = false

  await new Promise((r) => (other ? other.close(r) : r()))
  if (!h) return
  const cur = h
  const pid = cur.server.pid
  h = null
  await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

// The app under proof: a filter that works, and a square that moves so every frame differs.
const APP = (port) => `import { createServer } from 'node:http'
createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html')
  res.end(\`<!doctype html><title>Orders</title><style>body{font:18px sans-serif;margin:40px}#s{width:40px;height:40px;background:#36c;animation:m 1s linear infinite alternate}@keyframes m{to{transform:translateX(400px)}}</style>
<h1>Orders</h1><button id="b">Add filter</button><p id="r">12 orders</p><div id="s"></div>
<script>b.onclick=()=>{r.textContent='3 orders'}</script>\`)
}).listen(${port}, '127.0.0.1', () => console.log('listening'))
`
const browser = (tool, args = {}, save) => ({ tool: `browser_${tool}`, args, save })
const proc = (tool, args, save) => ({ server: 'zumibot_processes', tool, args, save })

async function main() {
  const { stdout: encoders } = await run('ffmpeg', ['-hide_banner', '-encoders']).catch(() => ({ stdout: '' }))
  assert(encoders.includes('libx264'), 'this suite needs ffmpeg with libx264 on the PATH')
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const [dataDir, agentsDir, base, plans] = [await mk('data'), await mk('agents'), await mk('base'), await mk('plans')]
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Proof e2e agent.\nmodel: haiku\n---\nTest agent.\n`)
  const log = join(plans, 'log.jsonl')
  const results = join(plans, 'results.jsonl')
  const plan = (name, steps) => writeFile(join(plans, `${name}.json`), JSON.stringify({ steps, log, results }))
  const messages = async () =>
    (await readFile(join(plans, 'messages.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .filter((m) => m.type === 'user')
      .map((m) => m.message.content)
  const textOf = (content) => (typeof content === 'string' ? content : content.map((p) => p.text ?? '').join('\n'))

  const repo = join(base, 'repo')
  await mkdir(repo)
  await writeFile(join(repo, 'README.md'), 'Orders\n')
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'add', '.')
  await git(repo, '-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', 'commit', '-m', 'first')

  const port = await freePort()
  const url = `http://localhost:${port}/`
  await plan('work', [{ write: { path: 'app.mjs', content: APP(port) } }])
  const appUp = [
    proc('start', { command: 'node app.mjs', name: 'web' }, 'app'),
    proc('wait', { id: { $match: { in: 'app', re: 'p_[0-9a-f]{10}' } }, patterns: ['listening'], timeoutSeconds: 10 })
  ]
  const appDown = [proc('stop', { id: { $match: { in: 'app', re: 'p_[0-9a-f]{10}' } } })]
  await plan('proof', [
    ...appUp,
    browser('proof_start', { url, steps: ['Open the orders', 'Add filter'] }, 'start'),
    browser('proof_step', { step: 1, state: 'start' }, 's1'),
    browser('observe', {}, 'seen'),
    { sleep: 800 },
    browser('proof_step', { step: 1, state: 'done' }),
    browser('proof_step', { step: 2, state: 'start' }),
    browser('observe', {}, 'seen2'),
    browser('click', { ref: { $ref: { observation: 'seen2', name: 'Add filter' } }, stamp: { $stamp: 'seen2' } }, 'click'),
    { sleep: 600 },
    browser('proof_step', { step: 2, state: 'done' }),
    ...appDown,
    browser('proof_finish', {}, 'finish')
  ])

  h = await start({ fake: FAKE, dataDir, agentsDir, env: { FAKE_BROWSER_PLANS: plans } })
  const { page } = h
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  await rpc(page, 'app:setWorktreeFolder', repo, true)
  await rpc(page, 'todos:add', 'Filter the orders', null)
  const cardId = (await boardOf()).items.at(-1).id
  await rpc(page, 'todos:assign', cardId, AGENT, repo)

  // 1. The switch is off by default and is stored
  await page.goto(`${h.origin}/todos/${cardId}`)
  const drawer = page.locator(tid('board-drawer'))
  const toggle = drawer.locator(tid('proof-switch'))
  await toggle.waitFor({ timeout: T })
  assert(!(await toggle.isChecked()), 'Record proof is on by default')
  await toggle.click()
  await waitFor(async () => (await cardOf(cardId)).recordProof === true, T, 'the switch to be stored')
  ok('1 Record proof is off by default, and the switch is stored')

  // 2. Work, then a proof by itself
  await rpc(page, 'todos:move', cardId, 'todo')
  await waitFor(async () => (await cardOf(cardId)).proof?.state === 'recording', 30_000, 'the recording to start by itself')
  await drawer.getByText('Waiting for your approval').waitFor({ timeout: T })
  await approve(page, (await cardOf(cardId)).task.chatId)
  await waitFor(async () => (await cardOf(cardId)).proof?.state !== 'recording', 15_000, 'the recording to end')
  let card = await cardOf(cardId)
  const said = await readFile(results, 'utf8').catch(() => '')
  assert(card.proof.state === 'ready' && card.proof.kind === 'clip', `the proof is ${JSON.stringify(card.proof)}\n${said}`)
  assert(card.status === 'review', `the card is ${card.status} after its proof`)
  assert(!card.proof.filesChanged && !card.proof.stale, `the proof has marks: ${JSON.stringify(card.proof)}`)
  assert(JSON.stringify(card.proof.steps.map((s) => s.state)) === '["done","done"]', `the steps: ${JSON.stringify(card.proof.steps)}`)
  const chatId = card.task.chatId
  const items = (await rpc(page, 'chats:items', chatId)).items
  assert(
    !items.some((i) => i.type === 'user' && !i.run && textOf(i.text).includes('browser_proof')),
    'the proof message shows as the user’s'
  )
  const clipDir = join(dataDir, 'proofs', cardId, card.proof.id)
  const { stdout: probe } = await run('ffprobe', [
    ...['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=codec_name,avg_frame_rate,nb_frames'],
    ...['-of', 'json', join(clipDir, 'clip.mp4')]
  ])
  const video = JSON.parse(probe).streams[0]
  assert(video.codec_name === 'h264' && video.avg_frame_rate === '25/1', `the clip is ${probe}`)
  assert(Math.abs(Number(video.nb_frames) * 40 - card.proof.durationMs) <= 40, `the card says ${card.proof.durationMs} ms: ${probe}`)
  ok(`2 the finished card was filmed by itself: H.264, 25 frames/s, ${(card.proof.durationMs / 1000).toFixed(1)} s, still In review`)

  // 3. The card plays it, and its steps seek
  const player = drawer.locator(tid('proof-player'))
  await player.waitFor({ timeout: T })
  const time = () => player.locator('video').evaluate((v) => v.currentTime)
  await waitFor(async () => player.locator('video').evaluate((v) => v.readyState >= 1), T, 'the video to load')
  // Send back before the clip was ever played: its preview shows the page, not a black box.
  await drawer.locator(tid('proof-send-back')).click()
  const light = await drawer.locator('.proof-reply > img').evaluate(async (img) => {
    await img.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: 32, height: 20 })
    const context = canvas.getContext('2d')
    context.drawImage(img, 0, 0, 32, 20)
    return Math.max(...context.getImageData(0, 0, 32, 20).data.filter((_, i) => i % 4 !== 3))
  })
  assert(light > 100, `the preview of an unplayed clip is black (${light})`)
  await drawer.locator('.proof-reply').getByRole('button', { name: 'Cancel' }).click()
  await player.getByRole('button', { name: 'Play' }).click()
  await waitFor(async () => (await time()) > 0.5, T, 'the video to play')
  const steps = drawer.locator(tid('proof-step'))
  assert((await steps.count()) === 2, 'the card does not list two steps')
  await steps.nth(1).getByRole('button').click()
  const at = card.proof.steps[1].atMs / 1000
  await waitFor(async () => (await time()) >= at - 0.05, T, 'the second step to seek')
  await waitFor(async () => ((await player.locator('.proof-caption').textContent()) ?? '').includes('Add filter'), T, 'the caption')
  const manifest = JSON.parse(await readFile(join(clipDir, 'manifest.json'), 'utf8'))
  const click = manifest.pointer.find((e) => e.kind === 'click')
  assert(click, `no click in the manifest: ${JSON.stringify(manifest.pointer)}`)
  await player.locator('input[type=range]').evaluate(
    (el, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(value))
      el.dispatchEvent(new Event('input', { bubbles: true }))
    },
    Math.round(click.atMs + 80)
  )
  await player.locator('video').evaluate((v) => v.pause())
  await waitFor(async () => (await player.locator('.proof-pointer').count()) === 1, T, 'the pointer to be drawn')
  ok('3 the card plays the clip, a step seeks it, and the caption and pointer are drawn over it')
  if (SHOTS) {
    await mkdir(SHOTS, { recursive: true })
    const shot = async (name) => {
      await drawer.locator('.todo-card-proof').scrollIntoViewIfNeeded()
      await sleep(400)
      await page.screenshot({ path: join(SHOTS, `${name}.png`) })
    }
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
    await shot('light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await shot('dark')
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await shot('reduced-motion')
    const size = page.viewportSize()
    await page.setViewportSize({ width: 375, height: 812 })
    await shot('phone')
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
    await page.setViewportSize(size)
    assert(!wide, 'the card scrolls sideways at 375 px')
  }

  // 4. Send back: the agent gets the moment and its frame. Its next proof has nothing to show.
  await plan('work', [{ write: { path: 'notes.txt', content: 'changed\n' } }])
  await plan('proof', [browser('proof_none', { reason: 'This change only touches notes.' })])
  await steps.nth(1).getByRole('button').click()
  await drawer.locator(tid('proof-send-back')).click()
  await drawer.locator(tid('proof-send-text')).fill('Show the count in bold')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'send-back.png') })
  const before = (await messages()).length
  await drawer.locator(tid('proof-send')).click()
  await waitFor(async () => (await messages()).length > before, 30_000, 'the message to reach the agent')
  const back = (await messages())[before]
  assert(/At 0:\d\d, step 2 \(Add filter\): Show the count in bold/.test(textOf(back)), `the agent read ${textOf(back).slice(0, 400)}`)
  const user = (await rpc(page, 'chats:items', chatId)).items.findLast((i) => i.type === 'user' && !i.run)
  assert(user.attachments?.[0]?.kind === 'image', `the frame is not attached: ${JSON.stringify(user)}`)
  await waitFor(async () => (await cardOf(cardId)).proof?.state === 'none', 60_000, 'the second proof to end')
  card = await cardOf(cardId)
  await waitFor(
    async () =>
      (
        await drawer
          .locator(tid('proof-none'))
          .textContent()
          .catch(() => '')
      )?.includes('No proof: This change only touches notes.'),
    T,
    'the reason on the card'
  )
  ok('4 Send back reached the agent with the moment and its frame; a proof with nothing to show says why')

  // 5. The button, against an app this chat does not run
  other = createServer((_req, res) => res.end('another app'))
  await new Promise((r) => other.listen(0, '127.0.0.1', r))
  await plan('proof', [
    browser('proof_start', { url: `http://localhost:${other.address().port}/`, steps: ['Open'] }, 'foreign'),
    browser('proof_none', { reason: 'The app did not start.' })
  ])
  await drawer.locator(tid('proof-record')).click()
  await waitFor(async () => (await readFile(log, 'utf8')).includes('"foreign"'), 30_000, 'the foreign app to be tried')
  const foreign = (await readFile(log, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((l) => l.name === 'foreign')
  assert(foreign.result.ok === false, `another app was filmed: ${JSON.stringify(foreign)}`)
  await waitFor(async () => !['recording', undefined].includes((await cardOf(cardId)).proof?.state), 60_000, 'the third proof to end')
  ok('5 the button records again, and an app that this chat does not run is refused')

  // 6. A good proof again, approved
  await plan('proof', [
    ...appUp,
    browser('proof_start', { url, steps: ['Open the orders'] }),
    browser('proof_step', { step: 1, state: 'start' }),
    browser('observe', {}),
    browser('proof_step', { step: 1, state: 'failed', note: 'The count is not bold' }),
    ...appDown,
    browser('proof_finish')
  ])
  await waitFor(async () => drawer.locator(tid('proof-record')).isEnabled(), T, 'the button')
  await drawer.locator(tid('proof-record')).click()
  await approve(page, chatId)
  await waitFor(async () => (await cardOf(cardId)).proof?.state === 'failed', 40_000, 'the failed proof')
  await drawer.locator(`${tid('proof-step')}[data-state="failed"]`).waitFor({ timeout: T })
  await drawer.locator(tid('proof-approve')).click()
  await waitFor(async () => (await cardOf(cardId)).done !== null, T, 'Approve to finish the card')
  assert((await readdir(join(dataDir, 'proofs', cardId))).length === 1, 'an older clip was kept beside the new one')
  ok('6 a failed step shows as failed, and Approve moves the card to Done')

  // 7. A restart keeps the clip; no process and no mark is left
  assert(!(await chatOf(chatId)).proofTurn, 'the chat still says it films')
  const procs = await rpc(page, 'processes:list', chatId)
  assert(!procs.some((p) => p.state === 'running'), 'an app is still running')
  const { id } = (await cardOf(cardId)).proof
  await h.restartServer()
  await page.goto(`${h.origin}/todos/${cardId}`)
  await player.waitFor({ timeout: T })
  assert(existsSync(join(dataDir, 'proofs', cardId, id, 'clip.mp4')), 'the restart removed the clip')
  ok('7 the clip is still there after a restart, and nothing is left running')

  const bad = unexpectedErrors(h.errors, [/engine commands probe failed/, /WebSocket connection/, /Failed to load resource/])
  assert(bad.length === 0, `errors:\n${bad.join('\n')}`)
}

const timer = setTimeout(() => {
  console.error('TIMEOUT: 4 minutes')
  void stop().finally(() => process.exit(1))
}, 240_000)
let code = 0
try {
  await main()
  console.log('proof: all checks passed')
} catch (e) {
  code = 1
  console.error(e)
  if (h) {
    console.error(h.errors.join('\n'))
    // What the agent's tools answered says why far better than the wait that ran out.
    for (const d of made) console.error(await readFile(join(d, 'results.jsonl'), 'utf8').catch(() => ''))
    for (const d of made) console.error((await readFile(join(d, 'messages.jsonl'), 'utf8').catch(() => '')).slice(0, 4000))
    console.error(await readFile(join(h.dataDir, 'chats.json'), 'utf8').catch(() => ''))
    console.error(JSON.stringify((await boardOf().catch(() => null))?.items?.at(-1)?.proof))
  }
} finally {
  clearTimeout(timer)
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true })
}
process.exit(code)
