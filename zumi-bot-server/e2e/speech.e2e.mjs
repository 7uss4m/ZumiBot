// End-to-end check of Read aloud (text to speech) in the built server + web UI (local mode) against the FAKE claude and a
// fake OpenRouter speech endpoint: no real CLI turn and no OpenRouter call is ever made, so no login, quota or key is used.
// Usage: npm run e2e:speech   (builds first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here are ever deleted, in `finally`;
//  - the server, Chrome and the fake speech server started here are stopped in `finally`; overall timeout 3 min.
// The fake answers /api/v1/audio/speech with a short silent WAV (Chrome sniffs it, whatever the type says), or with a
// status queued by a step, and records every request.
//
// DOM hooks relied on (data-testid): speak-button (+ data-phase), more-actions-button, read-aloud-button, agent-message, message-actions, new-chat-agent,
//   new-chat-agent-option (+ data-agent-name), new-chat-folder, new-chat-choose-folder, composer-input, send-button,
//   voice-speech, voice-speech-voice, voice-speech-enabled.
// Stored state written: <dataDir>/voice.json (before start). Read: the same file after a settings change.

import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort, pickOption, start, unexpectedErrors } from './harness.mjs'

const PREFIX = 'zumibot-e2e-speech-'
const OVERALL_TIMEOUT = 3 * 60_000
const T = 15_000
const AGENT = 'sp'
const KEY = 'e2e-dummy-key'
const SPEECH_PATH = '/api/v1/audio/speech'

let h = null
let fake = null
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

/** `ms` of 16-bit mono silence at 8 kHz. */
function silentWav(ms) {
  const samples = Math.round((8000 * ms) / 1000)
  const b = Buffer.alloc(44 + samples * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + samples * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(8000, 24)
  b.writeUInt32LE(16000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples * 2, 40)
  return b
}

async function startFakeOpenRouter() {
  const port = await freePort()
  const got = []
  const queue = [] // {status} answers come first; empty = a 1.5 s clip
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      let body = null
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        /* recorded as null */
      }
      got.push({ method: req.method, path: req.url, auth: req.headers.authorization, body })
      const next = queue.shift()
      if (req.url !== SPEECH_PATH || next?.status) {
        res.writeHead(next?.status ?? 404, { 'Content-Type': 'application/json' })
        return res.end('{"error":{"message":"nope"}}')
      }
      const wav = silentWav(1500)
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': wav.length })
      res.end(wav)
    })
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  return { server, got, queue, origin: `http://127.0.0.1:${port}` }
}

async function stop() {
  if (h) {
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
  if (fake) {
    const f = fake
    fake = null
    f.server.closeAllConnections()
    await new Promise((r) => f.server.close(r))
  }
}

const speak = (page) => page.locator(`${tid('agent-message')} ${tid('speak-button')}`).last()
// The toolbar's button is there only while its reply loads, plays or failed: gone = idle.
const phase = async (page) => ((await speak(page).count()) === 0 ? 'idle' : speak(page).getAttribute('data-phase'))
async function openMore(page) {
  await page.locator(tid('agent-message')).last().hover()
  await page
    .locator(`${tid('agent-message')} ${tid('more-actions-button')}`)
    .last()
    .click()
  await page.locator(tid('more-actions-menu')).waitFor({ timeout: T })
}
async function readAloud(page) {
  await openMore(page)
  await page.click(tid('read-aloud-button'))
}
/** The toolbar's buttons all sit on one line. */
const oneRow = (page) =>
  page
    .locator(tid('message-actions'))
    .last()
    .evaluate((el) => new Set([...el.querySelectorAll(':scope > .msg-action')].map((b) => b.offsetTop)).size === 1)
const waitPhase = (page, want, timeout = T) => waitFor(async () => (await phase(page)) === want, timeout, `the play button to be ${want}`)

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const pickDir = await mk('folder')
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Speech e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  // The mic is off: reading aloud needs only the key.
  await writeFile(join(dataDir, 'voice.json'), JSON.stringify({ enabled: false, key: KEY }), { mode: 0o600 })
  fake = await startFakeOpenRouter()
  h = await start({
    fake: true,
    dataDir,
    agentsDir,
    chromeArgs: ['--autoplay-policy=no-user-gesture-required'],
    env: { ZUMIBOT_TEST_VOICE_URL: fake.origin, ZUMIBOT_TEST_PICK_FOLDER: pickDir }
  })
  const page = h.page
  await page.reload()

  // ---------- a chat with one reply ----------
  await page.locator(tid('new-chat-agent')).waitFor({ timeout: 30_000 })
  await page.click(tid('new-chat-agent'))
  await page.click(`${tid('new-chat-agent-option')}[data-agent-name="${AGENT}"]`)
  await page.click(tid('new-chat-folder'))
  await page.click(tid('new-chat-choose-folder'))
  await waitFor(async () => (await page.locator(tid('new-chat-folder')).getAttribute('data-tip')) === pickDir, T, 'the folder')
  await page.locator(tid('composer-input')).click()
  await page.keyboard.type('read me')
  await page.click(tid('send-button'))
  await page.waitForURL(/\/chat\//, { timeout: T })
  await page.locator('.bubble.assistant').first().waitFor({ timeout: 30_000 })
  const chatUrl = page.url()
  await openMore(page)
  await page.locator(tid('read-aloud-button')).waitFor({ timeout: T })
  assert((await speak(page).count()) === 0, 'an idle reply has a speak button on its toolbar')
  assert(await oneRow(page), 'the idle toolbar wraps')
  await page.keyboard.press('Escape')
  await page.locator(tid('more-actions-menu')).waitFor({ state: 'detached', timeout: T })
  ok('Read aloud is in the More menu with the mic off, not on the toolbar, which fits one row')

  // ---------- 1. play: the request, then playing, then idle at the end ----------
  await readAloud(page)
  await waitFor(async () => fake.got.length === 1, T, 'the speech request')
  const r = fake.got[0]
  assert(r.method === 'POST' && r.path === SPEECH_PATH, `the request was ${r.method} ${r.path}`)
  assert(r.auth === `Bearer ${KEY}`, 'the key was not sent as a bearer token')
  assert(
    r.body?.model === 'elevenlabs/eleven-flash-v2.5' && r.body.voice === 'george' && r.body.response_format === 'mp3' && r.body.speed === 1,
    `the body was ${JSON.stringify({ ...r.body, input: undefined })}`
  )
  assert(r.body.provider?.zdr === true, 'zdr was not asked for')
  const shown = (await page.locator('.bubble.assistant').last().innerText()).trim()
  assert(
    typeof r.body.input === 'string' && r.body.input.length > 0 && shown.includes(r.body.input.split('\n')[0]),
    `input ${JSON.stringify(r.body.input)} is not the reply ${JSON.stringify(shown)}`
  )
  await waitPhase(page, 'playing')
  assert(await oneRow(page), 'the toolbar wraps while playing')
  await waitPhase(page, 'idle', 10_000)
  ok('1 play: one POST with the default voice, model, mp3 and zdr; playing, then idle when the clip ends')

  // ---------- 2. again: from memory, and a press while playing stops it ----------
  await readAloud(page)
  await waitPhase(page, 'playing')
  assert(fake.got.length === 1, `the second play was fetched again (${fake.got.length} requests)`)
  await speak(page).click()
  await waitPhase(page, 'idle')
  ok('2 a second play comes from memory, and pressing it while playing stops it')

  // ---------- 3. settings: the section, a new voice saved, the preview uses it ----------
  await page.goto(new URL('/settings/voice', chatUrl).href)
  await page.locator(tid('voice-speech')).waitFor({ timeout: T })
  await pickOption(page.locator(tid('voice-speech-voice')), 'sarah')
  await waitFor(async () => JSON.parse(await readFile(join(dataDir, 'voice.json'), 'utf8')).speech?.voice === 'sarah', T, 'sarah saved')
  await page.locator(`${tid('voice-speech')} ${tid('speak-button')}`).click()
  await waitFor(async () => fake.got.length === 2, T, 'the preview request')
  assert(fake.got[1].body?.voice === 'sarah', `the preview used ${fake.got[1].body?.voice}`)
  ok('3 Settings shows Read replies aloud; a new voice is saved and the preview reads with it')

  // ---------- 4. an upstream failure turns the button to error ----------
  await page.goto(chatUrl)
  await page.locator('.bubble.assistant').first().waitFor({ timeout: 30_000 })
  fake.queue.push({ status: 500 })
  await readAloud(page) // a new voice: not in memory
  await waitPhase(page, 'error')
  const tip = await speak(page).getAttribute('data-tip')
  assert(tip === "OpenRouter couldn't read this reply.", `the error tip was ${JSON.stringify(tip)}`)
  ok('4 an upstream 500 shows the error state with its reason')

  // ---------- 5. switched off: no Read aloud ----------
  const st = await page.evaluate(async () => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('no socket')))))
    try {
      return await new Promise((res, rej) => {
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data)
          if (m.id === 1) m.ok ? res(m.value) : rej(new Error(m.error))
        }
        ws.send(JSON.stringify({ id: 1, method: 'voice:set', args: [{ speech: { enabled: false } }] }))
      })
    } finally {
      ws.close()
    }
  })
  assert(st.speechOn === false, `speechOn is ${st.speechOn}`)
  await waitFor(async () => (await speak(page).count()) === 0, T, 'the failed button to go')
  await openMore(page)
  assert((await page.locator(tid('read-aloud-button')).count()) === 0, 'Read aloud is still in the menu')
  ok('5 switching Read aloud off takes it out of the menu live')

  assert(!h.errors.some((e) => e.includes(KEY)), 'the key reached a log line')
  const bad = unexpectedErrors(h.errors, [
    /^server stderr: speech: HTTP 500 \(\d+ chars\)$/,
    /^console: Failed to load resource: the server responded with a status of 502 \(Bad Gateway\)$/
  ])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors; the key is in no log line')
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:speech FAILED' : 'e2e:speech passed')
process.exit(failed ? 1 : 0)
