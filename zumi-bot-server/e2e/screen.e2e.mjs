// Share your screen acceptance (npm run e2e:screen): the built server in Local mode, the real built UI in headless Chrome, and
// the fake claude that runs the ACTUAL injected screen MCP bridge (fake-screen-claude.mjs). No model, no quota, no real screen.
// Spec: docs/superpowers/specs/2026-11-29-screen-share-design.md; doc: docs/architecture/screen-share.md.
//
// Headless Chrome has no screen to capture: with --use-fake-ui-for-media-stream and --auto-select-desktop-capture-source
// getDisplayMedia still fails with NotReadableError (probed on Chrome 158; the tab-capture flags fail the same way). So a page
// hook stands in for the browser's picker: it replaces getDisplayMedia with a 3000x1800 canvas captureStream, counts the calls,
// reports the track as a whole monitor (so the real countdown runs) and counts live tracks. Everything after the stream is the
// real code: ScreenCapture, grabFrame (video + canvas), the upload route, the bridge, the fake CLI.
import assert from 'node:assert/strict'
import { readdir, readFile, mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { start, unexpectedErrors } from './harness.mjs'

const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-screen-claude.mjs', import.meta.url))
const TOOL = 'mcp__zumibot_screen__screen_look'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, label, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(40)
  }
  throw Error(`Timed out: ${label}`)
}
const lines = (path) =>
  readFile(path, 'utf8').then(
    (s) =>
      s
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l)),
    () => []
  )
const checks = []
function pass(name) {
  checks.push(name)
  console.log(`PASS ${name}`)
}
const tid = (id) => `[data-testid="${id}"]`
const scenario = (plan) => `SCREEN_SCENARIO:${Buffer.from(JSON.stringify(plan)).toString('base64')}`

// The server's private IPC folders (/tmp/cb-s-*); this run's must be gone once it stops.
const ipcDirs = async () => (await readdir('/tmp')).filter((n) => n.startsWith('cb-s-'))
const ipcBefore = new Set(await ipcDirs())

const root = await mkdtemp(join(tmpdir(), 'cb-screen-'))
const agentsDir = join(root, 'agents'),
  work = join(root, 'work'),
  log = join(root, 'looks.jsonl'),
  hold = join(root, 'hold')
let h = null,
  ws = null

/** Stands in for the browser's own picker (see the header). `window.__screen` is what the suite reads back. */
function displayHook() {
  const state = { calls: 0, streams: [] }
  window.__screen = {
    calls: () => state.calls,
    live: () => state.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    state.calls++
    const canvas = document.createElement('canvas')
    canvas.width = 3000
    canvas.height = 1800
    const ctx = canvas.getContext('2d')
    let n = 0
    // Moving shapes, so the stream keeps producing frames; flat blocks, so the PNG stays small.
    const draw = () => {
      ctx.fillStyle = '#1b2a41'
      ctx.fillRect(0, 0, 3000, 1800)
      ctx.fillStyle = '#e8c547'
      ctx.fillRect(200 + (n++ % 50) * 8, 300, 900, 600)
      ctx.fillStyle = '#6fb1a0'
      ctx.fillRect(1500, 900, 1200, 700)
    }
    draw()
    const timer = setInterval(draw, 50)
    const stream = canvas.captureStream(20)
    const track = stream.getVideoTracks()[0]
    // A whole screen, so the 3 s countdown runs as it does on a real monitor share.
    track.getSettings = () => ({ width: 3000, height: 1800, displaySurface: 'monitor' })
    // A canvas track has an empty, read-only label; a real window or screen share carries its title.
    Object.defineProperty(track, 'label', { get: () => 'RedApp', configurable: true })
    const stop = track.stop.bind(track)
    track.stop = () => (clearInterval(timer), stop())
    state.streams.push(stream)
    return stream
  }
}

async function connect() {
  const cookie = (await h.context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
  const socket = new WebSocket(h.origin.replace('http', 'ws') + '/ws', { headers: { Origin: h.origin, Cookie: cookie } })
  await new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
  let id = 0
  const pending = new Map()
  socket.on('message', (raw) => {
    const value = JSON.parse(String(raw))
    if (pending.has(value.id)) (pending.get(value.id)(value), pending.delete(value.id))
  })
  socket.on('error', () => {})
  return {
    socket,
    async rpc(method, ...args) {
      const next = ++id
      const result = new Promise((resolve) => pending.set(next, resolve))
      socket.send(JSON.stringify({ id: next, method, args }))
      const response = await result
      assert.equal(response.ok, true, JSON.stringify(response))
      return response.value
    }
  }
}

/** A raw POST of a PNG header to the frame route, with the given Cookie and Origin; node:http sends any Origin header as is. */
function postFrame(path, headers) {
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]),
    Buffer.from('IHDR'),
    Buffer.alloc(8)
  ])
  png.writeUInt32BE(10, 16)
  png.writeUInt32BE(10, 20)
  return new Promise((resolve, reject) => {
    const req = http.request(
      h.origin + path,
      { method: 'POST', headers: { 'Content-Type': 'image/png', 'Content-Length': png.length, ...headers } },
      (res) => (res.resume(), res.on('end', () => resolve(res.statusCode)))
    )
    req.once('error', reject)
    req.end(png)
  })
}

async function* files(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* files(p)
    else if (e.isFile()) yield p // not the control socket
  }
}

const lookLog = (name) =>
  until(async () => {
    const all = await lines(log)
    const failed = all.find((e) => e.name === 'fixture-error')
    if (failed) throw Error(`fake claude failed: ${failed.message}`)
    return all.find((e) => e.name === name)
  }, `fake result ${name}`)

try {
  for (const d of [agentsDir, work]) await mkdir(d, { recursive: true })
  await writeFile(
    join(agentsDir, 'screen-agent.md'),
    '---\nname: screen-agent\ndescription: Screen share acceptance\n---\nUse the screen fixture.\n'
  )
  h = await start({ mode: 'local', fake: FAKE, agentsDir })
  const page = h.page
  await h.context.addInitScript(displayHook)
  ws = await connect()
  const chat = await ws.rpc('chats:create', 'screen-agent', work)
  await page.goto(`${h.origin}/chat/${encodeURIComponent(chat.id)}`)
  await page.locator(tid('composer-input')).waitFor()
  const hook = (fn) => page.evaluate(fn)
  const calls = () => hook(() => window.__screen.calls())
  const live = () => hook(() => window.__screen.live())

  // The turn: three looks, held open after the last so the capture can be seen mid-turn.
  await page
    .locator(tid('composer-input'))
    .fill(scenario({ log, hold, reasons: ['See the error dialog', 'Check the toolbar', 'Look at the tray icon'] }))
  await page.click(tid('send-button'))
  const cards = page.locator(tid('screen-request'))
  const card = (n, status) => cards.nth(n - 1).and(page.locator(`[data-status="${status}"]`))

  // ---- 1 look 1: Share screen, then the 3 s countdown runs out on its own, and the agent gets a frame of at most 1920 ----
  await card(1, 'pending').waitFor()
  assert.match(await cards.nth(0).textContent(), /See the error dialog/)
  assert.equal(await page.getByRole('button', { name: 'Allow', exact: true }).count(), 0, 'nothing is held before the first pick')
  assert.equal(await calls(), 0, 'the picker opens only on the click')
  await page.getByRole('button', { name: 'Share screen' }).click()
  await page.getByRole('button', { name: 'Take now' }).waitFor()
  await page.getByRole('button', { name: 'Cancel' }).waitFor()
  assert.match(await cards.nth(0).textContent(), /switch to your app/)
  const counting = Date.now()
  const look1 = await lookLog('look1')
  assert.ok(Date.now() - counting > 2000, 'a whole screen waits out its countdown')
  assert.equal(look1.kind, 'image')
  assert.equal(look1.mimeType, 'image/png')
  assert.deepEqual([look1.width, look1.height], [1920, 1152], 'the 3000x1800 screen is scaled to a long edge of 1920')
  await card(1, 'shared').waitFor()
  assert.match(await cards.nth(0).locator(tid('screen-request-outcome')).textContent(), /Shared "RedApp" 1920×1152/)
  assert.equal(look1.text, 'Screen frame 1920×1152 of the whole screen.', 'the stub reports a monitor')
  assert.equal(await calls(), 1)
  assert.equal(await live(), 1)
  await page.locator(tid('screen-share-bar')).waitFor()
  pass('1 look 1: Share screen, a whole-screen share counts down, the bridge gets a PNG with a long edge of 1920')

  // ---- 2 look 2: Allow with no second picker; Take now skips the countdown ----
  await card(2, 'pending').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Share screen' }).count(), 0)
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await page.getByRole('button', { name: 'Take now' }).click()
  const look2 = await lookLog('look2')
  assert.equal(look2.kind, 'image')
  assert.ok(look2.width <= 1920 && look2.height <= 1920)
  await card(2, 'shared').waitFor()
  assert.equal(await calls(), 1, 'the second look reuses the open capture')
  assert.equal(await live(), 1)
  pass('2 look 2: Allow, no second getDisplayMedia call, Take now skips the countdown')

  // ---- 3 look 3: Deny returns the fixed sentence and keeps the capture ----
  await card(3, 'pending').waitFor()
  await cards.nth(2).getByRole('button', { name: 'Deny' }).click()
  const look3 = await lookLog('look3')
  assert.equal(look3.kind, 'text')
  assert.equal(look3.text, 'The user did not share their screen.')
  await card(3, 'denied').waitFor()
  assert.match(await cards.nth(2).locator(tid('screen-request-outcome')).textContent(), /Not shared/)
  assert.equal(await live(), 1, 'a Deny leaves the capture open for the next look')
  assert.equal(await calls(), 1)
  pass('3 look 3: Deny gives "The user did not share their screen."')

  // ---- 4 the turn ends: no live track, no Stop sharing bar ----
  await writeFile(hold, 'go')
  await until(async () => (await ws.rpc('chats:list')).find((c) => c.id === chat.id)?.inFlight === false, 'turn ended')
  await until(async () => (await live()) === 0, 'tracks stopped with the turn')
  await page.locator(tid('screen-share-bar')).waitFor({ state: 'detached' })
  pass('4 the turn ending stops every track and removes the Stop sharing bar')

  // ---- 5 stored: rows read Screen shared. / Screen not shared.; no frame anywhere in ZumiBot's data ----
  const stored = JSON.parse(await readFile(join(h.dataDir, 'chats', `${chat.id}.json`), 'utf8'))
  const rows = stored.filter((i) => i.type === 'tool' && i.name === TOOL)
  assert.deepEqual(
    rows.map((r) => r.result),
    ['Screen shared.', 'Screen shared.', 'Screen not shared.']
  )
  const looks = stored.filter((i) => i.type === 'screen-request')
  assert.deepEqual(
    looks.map((i) => i.request.status),
    ['shared', 'shared', 'denied']
  )
  assert.equal(stored.filter((i) => i.type === 'approval').length, 0, 'no CLI approval card for screen_look')
  const samples = [look1, look2].flatMap((l) => [l.head, l.sample])
  const leaks = []
  for await (const file of files(h.dataDir)) {
    const text = await readFile(file, 'latin1')
    if (/iVBORw0KGgo|\/9j\/4AAQ/.test(text) || samples.some((s) => text.includes(s))) leaks.push(file)
  }
  assert.deepEqual(leaks, [], 'no base64 frame in any file of the data dir')
  const printed = h.output.join('') + h.errors.join('\n')
  assert.ok(!samples.some((s) => printed.includes(s)), 'no frame in the server output')
  pass('5 stored rows read Screen shared. / Screen not shared.; no frame in chat JSON, the data dir or the server output')

  // ---- 6 the upload route: signed-out 401, hostile Origin 403, a settled look 409 ----
  const path = `/api/screen/${encodeURIComponent(chat.id)}/${looks[0].id}`
  const cookie = (await h.context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
  assert.equal(await postFrame(path, { Origin: h.origin }), 401, 'signed out')
  assert.equal(await postFrame(path, { Cookie: cookie, Origin: 'https://evil.example' }), 403, 'hostile Origin')
  assert.equal(await postFrame(path, { Cookie: cookie, Origin: h.origin }), 409, 'a look that is no longer waiting')
  pass('6 POST /api/screen: signed out 401, hostile Origin 403, a settled look 409')

  const bad = unexpectedErrors(h.errors, [])
  assert.deepEqual(bad, [], 'no unexpected console or server error')
  pass('7 no unexpected console or server error')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  ws?.socket.close()
  if (h) await h.stop().catch(() => {})
  await rm(root, { recursive: true, force: true })
  const left = (await ipcDirs()).filter((n) => !ipcBefore.has(n))
  if (left.length) {
    console.error(JSON.stringify({ leftoverIpcDirs: left }))
    process.exitCode = 1
  } else if (checks.length === 7 && !process.exitCode) {
    console.log(JSON.stringify({ result: 'PASS', checks: checks.length, leftovers: 0 }))
  }
}
