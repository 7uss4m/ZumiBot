// Desktop e2e for Live listening ("Hey Zumi"): the real unpacked shell, its real wake page, wake process and sherpa-onnx model,
// fed by Chromium's fake microphone playing a fixture WAV, against the fake claude and a fake OpenRouter.
// Usage: npm run e2e:wake -w zumibot   (root build, then this against the unpacked shell, so the server's dev hooks apply:
// they are ignored under NODE_ENV=production, which only a packaged shell sets). Packaged mode is described below.
//
// Two runs, each with its own tmp dirs and Electron:
//  1. hey-zumi.wav ("... Hey Zumi, ask work assistant to set a meeting ..."): the island opens by itself, its page sends the clip
//     to the server with X-ZumiBot-Voice-Wake, the fake OpenRouter transcribes it as "Hey Zumi, ask work assistant to set a
//     meeting", a voice chat is made on that agent with the request alone ("set a meeting"), and the island popup shows it.
//  2. look-alike.wav (a sentence the spotter does not take for the phrase): no island window and no transcription call in 15 s.
//
// Packaged mode (`npm run e2e:wake:packaged -w zumibot`, or --packaged): the same two cases against dist/linux-unpacked/zumibot
// (electron-builder --linux --dir; never installed). Packaged proves what the unpacked run cannot: the utility process forked
// from app.asar, the wake page, its worklet and CSP loaded from inside the asar, sherpa-onnx and the model read from
// resources/. The server's dev hooks are off there (NODE_ENV=production), so there is no fake OpenRouter: the shell side is
// asserted (Live listening reaches `listening`; a wake opens the island, which is sent `start` and then a clip), and the
// server's own transcription call goes through a proxy that refuses it, so no audio and no key leave the machine and the
// proxy's CONNECT line is the proof that the clip reached the server's transcription call.
//
// Hard rules (as in local.e2e.mjs): tmp XDG_CONFIG_HOME (userData follows it), tmp ZUMIBOT_DATA_DIR, tmp HOME, the fake claude
// (no real CLI turn, login or quota); the windows open on a throwaway X display (throwawayDisplay.mjs), never on the developer's
// desktop; only the Electron started here (and its server child) is ever killed.
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { startThrowawayDisplay } from './throwawayDisplay.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PACKAGED = process.argv.includes('--packaged') || process.env.ZUMIBOT_E2E_WAKE_PACKAGED === '1'
const EXE = process.env.ZUMIBOT_E2E_EXECUTABLE ?? fileURLToPath(new URL('../dist/linux-unpacked/zumibot', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../tests/fixtures/wake/', import.meta.url))
const FAKE_CLAUDE = fileURLToPath(new URL('../../zumi-bot-server/backend/tests/fixtures/fake-claude.mjs', import.meta.url))
const BASIC = fileURLToPath(new URL('../../zumi-bot-server/backend/tests/fixtures/stream/basic.jsonl', import.meta.url))
const OVERALL_TIMEOUT = 240_000
const AGENT = 'work-assistant'
const KEY = 'e2e-dummy-key'
const TX_PATH = '/api/v1/audio/transcriptions'
const HEARD = 'Hey Zumi, ask work assistant to set a meeting'
const QUIET_MS = 15_000
const KIND = PACKAGED ? 'packaged' : 'unpacked'

const assert = (c, m) => {
  if (!c) throw new Error(`ASSERT: ${m}`)
}
const ok = (m) => console.log(`PASS ${m}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const isIsland = (url) => /^https?:\/\/[^/]+\/island$/.test(url)
async function waitUntil(fn, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}
async function waitForWindow(app, test, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // The main window's own page is the server rail; the server's page is a view in it, listed by the context's pages.
    const found = [...new Set([...app.windows(), ...app.context().pages()])].find((p) => !p.isClosed() && test(p))
    if (found) return found
    await sleep(100)
  }
  throw new Error('timed out waiting for a window')
}
const islandWindows = (app) =>
  app.evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => /^https?:\/\/[^/]+\/island$/.test(w.webContents.getURL())).length
  )
const freePort = async () => {
  const probe = createNetServer()
  await new Promise((r) => probe.listen(0, '127.0.0.1', r))
  const { port } = probe.address()
  await new Promise((r) => probe.close(r))
  return port
}
/** Direct children of a pid, from /proc (Linux only). */
const childPids = async (pid) =>
  (await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8').catch(() => '')).trim().split(/\s+/).filter(Boolean).map(Number)

/** A fake OpenRouter: records every request and answers transcriptions from a queue; any other path is a 404. */
async function startFakeOpenRouter() {
  const port = await freePort()
  const got = []
  const queue = []
  const server = createHttpServer((req, res) => {
    req.resume()
    req.on('end', () => {
      got.push({ method: req.method, path: req.url })
      const a = req.method === 'POST' && req.url === TX_PATH ? (queue.shift() ?? { text: 'UNQUEUED' }) : { status: 404 }
      res.writeHead(a.status ?? 200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(a.status ? { error: { message: 'fake failure' } } : { text: a.text }))
    })
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  return { origin: `http://127.0.0.1:${port}`, server, got, queue }
}

/** A forward proxy that refuses every CONNECT and records its target (host:port only): packaged mode's stand-in for the network. */
async function startRefusingProxy() {
  const port = await freePort()
  const connects = []
  const server = createHttpServer((req, res) => {
    res.writeHead(403)
    res.end()
  })
  server.on('connect', (req, socket) => {
    connects.push(req.url)
    socket.on('error', () => {})
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  await new Promise((r) => server.listen(port, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${port}`, server, connects }
}

let session = null // the throwaway X session
let xRoot = null // its temp dir
let current = null // what the running case must clean up: { app, electronPid, serverPid, tmp, fake }
const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  cleanup().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)

async function cleanupCase(c) {
  if (!c) return
  // A failure before the server pid was found: its server.mjs children are still ours to kill.
  const stray = []
  if (c.electronPid && alive(c.electronPid)) {
    for (const k of await childPids(c.electronPid)) {
      if ((await readFile(`/proc/${k}/cmdline`, 'utf8').catch(() => '')).includes('server.mjs')) stray.push(k)
    }
  }
  await Promise.race([c.app?.close().catch(() => {}), new Promise((r) => setTimeout(r, 10_000).unref())])
  for (const pid of [c.serverPid, ...stray, c.electronPid]) {
    if (pid && alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  for (const f of [c.fake, c.proxy]) {
    if (!f) continue
    f.server.closeAllConnections()
    await new Promise((r) => f.server.close(r))
  }
  await rm(c.tmp, { recursive: true, force: true }).catch(() => {})
}
async function cleanup() {
  const c = current
  current = null
  await cleanupCase(c)
  await session?.stop().catch(() => {})
  if (xRoot) await rm(xRoot, { recursive: true, force: true }).catch(() => {})
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    console.error(`FAIL ${sig}`)
    clearTimeout(timer)
    cleanup().finally(() => process.exit(1))
  })
}

/** Starts the unpacked shell with Live listening on and `wav` as the fake mic; returns the case with the app page. */
async function launch(wav, label) {
  const tmp = await mkdtemp(join(tmpdir(), `zumibot-e2e-wake-${label}-`))
  const c = { app: null, electronPid: null, serverPid: null, tmp, fake: null, proxy: null, errors: [] }
  current = c
  const home = join(tmp, 'home')
  const xdgConfig = join(tmp, 'config')
  const dataDir = join(tmp, 'data')
  const agentsDir = join(tmp, 'agents')
  const userData = join(xdgConfig, 'ZumiBot')
  for (const d of [home, dataDir, agentsDir, userData]) await mkdir(d, { recursive: true })
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Wake e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )

  // The fake claude behind settings.json's claudePath, and a voice key that only the fake OpenRouter ever sees.
  const script = join(tmp, 'script.jsonl')
  await copyFile(BASIC, script)
  const claude = join(tmp, 'claude')
  await writeFile(claude, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CLAUDE}" "$@"\n`)
  await chmod(claude, 0o755)
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ claudePath: claude }))
  await writeFile(join(dataDir, 'voice.json'), JSON.stringify({ enabled: true, key: KEY }), { mode: 0o600 })
  if (PACKAGED) c.proxy = await startRefusingProxy()
  else c.fake = await startFakeOpenRouter()

  // Local mode on a fixed port, no agent picked (so the island exists only while a wake or request needs it), Live listening on.
  const port = await freePort()
  await writeFile(join(userData, 'server.json'), JSON.stringify({ kind: 'local', port }), { mode: 0o600 })
  await writeFile(
    join(userData, 'island.json'),
    JSON.stringify({ v: 1, startAtLogin: false, top: null, agents: {}, voiceHotkey: null, liveListening: true }),
    { mode: 0o600 }
  )

  // This tool's own environment may carry these; the shell must not see them.
  const env = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig,
    ZUMIBOT_DATA_DIR: dataDir,
    ZUMIBOT_AGENTS_DIR: agentsDir,
    ...(PACKAGED
      ? // Node 24 (the server's) sends fetch through HTTPS_PROXY only with NODE_USE_ENV_PROXY; loopback stays direct.
        { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: c.proxy.url, HTTP_PROXY: c.proxy.url, NO_PROXY: '127.0.0.1,localhost,::1' }
      : { ZUMIBOT_TEST_VOICE_URL: c.fake.origin }),
    ZUMIBOT_VAULT_KEY_FILE: join(tmp, 'vault-key', 'vault.key'),
    FAKE_STDOUT_FILE: script
  }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'XDG_DATA_HOME', 'NODE_ENV']) delete env[k]
  for (const k of Object.keys(env)) if (k.startsWith('ZUMIBOT_BROWSER_') || k === 'ZUMIBOT_WAKE_DEBUG') delete env[k]
  if (PACKAGED) for (const k of ['https_proxy', 'http_proxy', 'no_proxy', 'ALL_PROXY', 'all_proxy']) delete env[k]
  Object.assign(env, session.env)
  for (const k of ['WAYLAND_DISPLAY', 'XAUTHORITY', 'SESSION_MANAGER', 'GDK_BACKEND', 'ELECTRON_OZONE_PLATFORM_HINT']) delete env[k]

  const micFlags = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`]
  c.app = await _electron.launch({
    ...(PACKAGED ? { executablePath: EXE, args: micFlags } : { args: [ROOT, ...micFlags] }),
    env,
    timeout: 30_000
  })
  c.electronPid = c.app.process().pid
  c.app.process().stderr?.on('data', (d) => c.errors.push(String(d).trim()))
  // What the shell sends the island about a wake (phase names and clip size only, never the audio), recorded from the first
  // moment: the island window is made only when a wake needs it.
  await c.app.evaluate(({ app: a }) => {
    globalThis.__wakeSent = []
    a.on('web-contents-created', (_e, wc) => {
      const send = wc.send.bind(wc)
      wc.send = (channel, ...args) => {
        if (channel === 'island:wake') {
          const e = args[0]
          globalThis.__wakeSent.push(e?.phase === 'clip' ? `clip:${e.wav?.byteLength ?? 0}` : String(e?.phase))
        }
        return send(channel, ...args)
      }
    })
  })
  assert((await c.app.evaluate(({ app: a }) => a.getPath('userData'))) === userData, 'userData is not the tmp dir')
  const packaged = await c.app.evaluate(({ app: a }) => a.isPackaged)
  assert(packaged === PACKAGED, PACKAGED ? 'the shell is not packaged' : 'the shell is packaged: the server dev hooks would be off')

  c.page = await waitForWindow(c.app, (p) => /^https?:/.test(p.url()) && !isIsland(p.url()))
  await c.page.waitForSelector('[data-testid="new-agent"]', { timeout: 40_000 })
  for (const k of await childPids(c.electronPid)) {
    if ((await readFile(`/proc/${k}/cmdline`, 'utf8').catch(() => '')).includes('server.mjs')) c.serverPid = k
  }
  assert(c.serverPid, 'no server child')
  c.dataDir = dataDir
  return c
}

/** The shell's own word on Live listening, read through the app page's bridge. */
const wakeStatus = (c) => c.page.evaluate(async () => (await window.zumibotDesktop.island.get()).wakeStatus)

async function waitListening(c) {
  let last = null
  await waitUntil(
    async () => (last = await wakeStatus(c).catch(() => null)) === 'listening',
    60_000,
    'Live listening to be listening'
  ).catch((e) => {
    throw new Error(`${e.message} (status ${last}; stderr ${c.errors.slice(-5).join(' | ')})`)
  })
}

const wakeSent = (c) => c.app.evaluate(() => globalThis.__wakeSent)

/** Runs `code` in the hidden wake page's own world (its top-level `open`, `start` ... are reachable there). */
const inWakePage = (c, code) =>
  c.app.evaluate(({ webContents }, src) => {
    const wc = webContents.getAllWebContents().find((w) => /\/wake\.html$/.test(w.getURL()))
    if (!wc) throw new Error('no wake page')
    return wc.executeJavaScript(src)
  }, code)

/** Packaged mode: the wake page and the wake process run from inside app.asar, the engine from resources/. */
async function assertPackagedLayout(c) {
  const info = await c.app.evaluate(({ app: a, webContents }) => ({
    resources: process.resourcesPath,
    appPath: a.getAppPath(),
    pages: webContents
      .getAllWebContents()
      .map((w) => w.getURL())
      .filter((u) => /wake\.html$/.test(u)),
    utility: a.getAppMetrics().filter((m) => m.type === 'Utility' && m.name === 'zumibot-wake').length
  }))
  assert(info.appPath.endsWith('resources/app.asar'), `app path is ${info.appPath}`)
  assert(
    info.pages.length === 1 && info.pages[0].includes('/app.asar/out/main/pages/wake.html'),
    `wake page: ${JSON.stringify(info.pages)}`
  )
  assert(info.utility === 1, `expected one zumibot-wake utility process, found ${info.utility}`)
  for (const f of ['sherpa-onnx/sherpa-onnx-wasm-nodejs.wasm', 'wake/tokens.txt', 'sherpa-onnx/NOTICE', 'wake/NOTICE'])
    assert((await readFile(join(info.resources, f)).catch(() => null)) !== null, `resources/${f} is missing`)
  return info
}

/**
 * The page reopens the mic when its tracks have ended while the device group stayed the same (an unplug and replug), and
 * re-runs a start that a devicechange interrupted. Runs against the real page and Chromium's fake device.
 */
async function checkDeviceChange(c) {
  const state = `(() => ({ gum: window.__gum, live: open ? open.stream.getAudioTracks().every((t) => t.readyState === 'live') : null, stream: open ? open.stream.id : null }))()`
  await inWakePage(
    c,
    `(() => { window.__gum = 0; const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (...a) => { window.__gum++; return g(...a) } })()`
  )
  const before = await inWakePage(c, state)
  assert(before.live === true, 'the wake page has no live mic before the check')
  // 1. Same group, ended tracks: stop() ends the tracks without an `ended` event, as a replugged device leaves them.
  await inWakePage(
    c,
    `(() => { for (const t of open.stream.getTracks()) t.stop(); navigator.mediaDevices.dispatchEvent(new Event('devicechange')) })()`
  )
  let after = null
  await waitUntil(
    async () => (after = await inWakePage(c, state)).gum === 1 && after.live === true && after.stream !== before.stream,
    15_000,
    'a devicechange with ended tracks to reopen the mic'
  )
  ok('a devicechange with every track ended reopens the mic (same device group)')
  // 2. A devicechange while start() is still awaiting is remembered and start runs once more when it is done.
  await inWakePage(c, `(() => { void start(); navigator.mediaDevices.dispatchEvent(new Event('devicechange')) })()`)
  await waitUntil(async () => (await inWakePage(c, state)).gum === 3, 15_000, 'a devicechange during start() to run it again')
  await sleep(1500)
  const last = await inWakePage(c, state)
  assert(last.gum === 3 && last.live === true, `after the re-run: ${JSON.stringify(last)} (a loop would keep counting)`)
  ok('a devicechange during start() is not dropped: exactly one more start ran, and the mic is live')
}

async function quit(c) {
  const exited = new Promise((resolve) => c.app.process().once('exit', resolve))
  await c.app.evaluate(({ app: a }) => a.quit())
  await Promise.race([exited, new Promise((_, rej) => setTimeout(() => rej(new Error('Electron did not exit after Quit')), 20_000))])
  for (let i = 0; i < 100 && alive(c.serverPid); i++) await sleep(100)
  assert(!alive(c.serverPid), `server pid ${c.serverPid} still alive after Quit`)
}

try {
  xRoot = await mkdtemp(join(tmpdir(), 'zumibot-e2e-wake-x-'))
  session = await startThrowawayDisplay(xRoot, { avoid: process.env.DISPLAY })
  ok(`throwaway X display ${session.display} with its own session bus and window manager (real desktop untouched)`)

  // ---------- 1. "Hey Zumi, ask work assistant to set a meeting": the island runs the request ----------
  {
    const c = await launch(join(FIXTURES, 'hey-zumi.wav'), 'hey')
    ok(`launched the ${KIND} shell with the fake mic on hey-zumi.wav and Live listening on`)
    assert((await islandWindows(c.app)) === 0, 'an island window exists before any wake')
    // The fake answers the first transcription; later ones (the clip loops) are UNQUEUED and so no wake.
    c.fake?.queue.push({ text: HEARD })
    const island = await waitForWindow(c.app, (p) => isIsland(p.url()), 90_000)
    ok('a wake opened the island by itself (no agent picked, no shortcut)')
    if (PACKAGED) {
      // The server's dev hooks are off: only the shell side is known. The island was sent `start` and then, once the request
      // ended, a clip; the page then posted it to the server, whose transcription call hit the refusing proxy.
      await waitUntil(async () => (await wakeSent(c)).some((x) => x.startsWith('clip:')), 60_000, 'the island to be sent the clip')
      const sent = await wakeSent(c)
      const first = sent.findIndex((x) => x === 'start')
      const clip = sent.findIndex((x) => x.startsWith('clip:'))
      assert(first === 0 && clip > first, `island:wake order: ${JSON.stringify(sent.slice(0, 6))} ...`)
      const bytes = Number(sent[clip].split(':')[1])
      assert(bytes > 44 && bytes < 2_000_000, `the clip is ${bytes} bytes`)
      ok(`the island was sent start, then a ${bytes}-byte clip (${sent.length} island:wake events in all)`)
      // The server's update check also goes through the proxy (and is refused), so only openrouter.ai is the transcription call.
      await waitUntil(() => c.proxy.connects.includes('openrouter.ai:443'), 30_000, "the server's transcription call to reach the proxy")
      ok("the clip reached the server's transcription call (refused at the proxy: nothing left the machine)")
      const logged = c.errors.join('\n')
      for (const secret of [KEY, 'Hey Zumi']) assert(!logged.includes(secret), `the shell's stderr holds ${JSON.stringify(secret)}`)
      ok('no key and no transcript in the shell stderr')
      await quit(c)
      ok('Quit ended Electron and the server')
      await cleanupCase(c)
      current = null
    } else {
      const popup = island.locator('[data-testid="island-popup"]')
      await popup.waitFor({ timeout: 60_000 })
      assert(
        (await popup.getAttribute('data-agent-name')) === AGENT,
        `the popup is for ${await popup.getAttribute('data-agent-name')}, not ${AGENT}`
      )
      await waitUntil(async () => ((await popup.textContent()) ?? '').includes('set a meeting'), 30_000, 'the popup to show the request')
      const text = (await popup.textContent()) ?? ''
      assert(!/hey zumi/i.test(text), `the popup shows the wake phrase: ${JSON.stringify(text)}`)
      ok('the island popup shows the new chat with the request "set a meeting", without "Hey Zumi"')

      const chats = JSON.parse(await readFile(join(c.dataDir, 'chats.json'), 'utf8')).chats
      const voice = chats.filter((x) => x.voice === true)
      assert(voice.length === 1 && voice[0].agentName === AGENT, `voice chats: ${JSON.stringify(voice.map((x) => [x.title, x.agentName]))}`)
      const heard = c.fake.got.filter((g) => g.path === TX_PATH)
      assert(
        heard.length >= 1 && c.fake.got.every((g) => g.path === TX_PATH),
        `what reached the fake: ${JSON.stringify(c.fake.got.map((g) => g.path))}`
      )
      ok(`one voice chat on ${AGENT}; the clip reached the fake transcription route (${heard.length} call${heard.length === 1 ? '' : 's'})`)

      // The key and what was said never reach a log.
      const logged = c.errors.join('\n')
      for (const secret of [KEY, 'set a meeting', 'Hey Zumi'])
        assert(!logged.includes(secret), `the shell's stderr holds ${JSON.stringify(secret)}`)
      ok('no key and no transcript in the shell stderr')
      await quit(c)
      ok('Quit ended Electron and the server')
      await cleanupCase(c)
      current = null
    }
  }

  // ---------- 2. a look-alike sentence: nothing happens ----------
  {
    const c = await launch(join(FIXTURES, 'look-alike.wav'), 'alike')
    ok(`launched the ${KIND} shell with the fake mic on look-alike.wav and Live listening on`)
    // A quiet pass would prove nothing if the listener never ran.
    await waitListening(c)
    ok('Live listening is listening')
    if (PACKAGED) {
      const info = await assertPackagedLayout(c)
      ok(`packaged layout: wake page from ${info.appPath}, one zumibot-wake utility process, engine and model under ${info.resources}`)
    }
    const end = Date.now() + QUIET_MS
    while (Date.now() < end) {
      assert((await islandWindows(c.app)) === 0, 'an island window opened on a look-alike sentence')
      await sleep(250)
    }
    assert(!c.fake || c.fake.got.length === 0, `the fake got calls on a look-alike sentence: ${JSON.stringify(c.fake?.got)}`)
    assert(
      !c.proxy?.connects.includes('openrouter.ai:443'),
      `a transcription call on a look-alike sentence: ${JSON.stringify(c.proxy?.connects)}`
    )
    assert(!(await wakeSent(c)).length, `the island was sent wake events on a look-alike sentence: ${JSON.stringify(await wakeSent(c))}`)
    assert((await wakeStatus(c)) === 'listening', 'Live listening stopped during the quiet run')
    ok(`no island window and no transcription call in ${QUIET_MS / 1000} s of the look-alike sentence, still listening`)
    await checkDeviceChange(c)
    assert((await wakeStatus(c)) === 'listening', 'Live listening stopped after the device changes')
    ok('still listening after the simulated device changes')
    await quit(c)
    await cleanupCase(c)
    current = null
  }
  console.log('E2E PASS')
} catch (err) {
  console.error(`E2E FAIL: ${err.message}`)
  console.error('Main diagnostics:', current?.errors.join(' | '))
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await cleanup()
}
