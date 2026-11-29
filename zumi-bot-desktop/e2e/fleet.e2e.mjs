// Desktop e2e of the fleet view: one window, two real servers. A is the shell's own Local server (home, first in the
// list); B is a VPS-mode server this test starts on loopback (http on 127.0.0.1 is allowed only for the unpacked shell).
// Usage: npm run e2e:fleet   (root build, then this against the unpacked shell)
//
// Hard rules: every process gets a tmp HOME, XDG_CONFIG_HOME, ZUMIBOT_DATA_DIR and ZUMIBOT_VAULT_KEY_FILE, so the real
// ~/.config/ZumiBot, ~/.local/share/zumibot and vault key are never touched; only the Electron started here (with its
// Local server child) and server B are ever stopped. The windows open on a throwaway X display (throwawayDisplay.mjs).
// Cards come from the fake claude (a can_use_tool control_request plus #WAIT_RESPONSE in its script, read when a run
// starts) in ZUMIBOT_PERMISSION_MODE=manual, as e2e:inbox makes them, so no real CLI call is made.
//
// Two facts this suite leans on: Playwright's keyboard (CDP input) never reaches the shell's before-input-event, so
// Ctrl+digit and zoom keys are sent with webContents.sendInputEvent from the main process; and the answer gate wants real
// input on home's view within 3 s, which a Playwright mouse click on the view's page is (Electron's input-event sees it).
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { freePort, signIn, start } from '../../zumi-bot-server/e2e/harness.mjs'
import { startThrowawayDisplay } from './throwawayDisplay.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FAKE = fileURLToPath(new URL('../../zumi-bot-server/backend/tests/fixtures/fake-claude.mjs', import.meta.url))
const OVERALL_TIMEOUT = 300_000
const T = 15_000
const A = 'aaaaaaaa'
const B = 'bbbbbbbb'
const AGENT = 'e2e-fleet-agent'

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
async function waitUntil(fn, ms = T, what = 'condition') {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}
async function childPids(pid) {
  try {
    return (await readFile(`/proc/${pid}/task/${pid}/children`, 'utf8')).trim().split(/\s+/).filter(Boolean).map(Number)
  } catch {
    return []
  }
}
const allPages = (electronApp) => [...new Set([...electronApp.windows(), ...electronApp.context().pages()])]
async function waitForPage(electronApp, test, ms = 30_000, what = 'a page') {
  let found = null
  await waitUntil(() => (found = allPages(electronApp).find((p) => !p.isClosed() && test(p.url()))), ms, what)
  return found
}
const tid = (id) => `[data-testid="${id}"]`

// ---------- the fake claude's script (as in e2e:inbox) ----------
const SID = '6c2e1f0a-4b7d-4e93-9a15-c8d7e6f5a401'
const line = (o) => JSON.stringify(o)
const cardScript = (requestId) =>
  [
    line({ type: 'system', subtype: 'init', session_id: SID, model: 'claude-haiku-5-5', permissionMode: 'default' }),
    line({
      type: 'control_request',
      request_id: requestId,
      request: {
        subtype: 'can_use_tool',
        tool_name: 'Bash',
        input: { command: `echo ${requestId}` },
        description: 'e2e card',
        decision_reason: 'needs approval',
        tool_use_id: `toolu_${requestId}`
      }
    }),
    `#WAIT_RESPONSE ${requestId}`,
    line({
      type: 'assistant',
      message: {
        model: 'claude-haiku-5-5',
        id: `msg_${randomUUID()}`,
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        stop_reason: null,
        usage: { input_tokens: 2, output_tokens: 2 }
      },
      parent_tool_use_id: null,
      session_id: SID,
      uuid: randomUUID()
    }),
    line({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: SID, uuid: randomUUID() })
  ].join('\n') + '\n'

const tmp = await mkdtemp(join(tmpdir(), 'zumibot-e2e-fleet-'))
const home = join(tmp, 'home')
const xdgConfig = join(tmp, 'config')
const userData = join(xdgConfig, 'ZumiBot')
const dataA = join(tmp, 'data-a')
const agentsDir = join(tmp, 'agents')
const folder = join(tmp, 'work')
const scriptA = join(tmp, 'script-a.jsonl')
const responsesA = join(tmp, 'responses-a.jsonl')
const responsesB = join(tmp, 'responses-b.jsonl')
const errors = [] // Electron's stderr, by line
const pageErrors = []
let app = null
let electronPid = null
let serverPid = null
let b = null // server B's harness
let session = null
const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  cleanup().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)

async function cleanup() {
  const stray = []
  if (electronPid && alive(electronPid)) {
    for (const k of await childPids(electronPid)) {
      if ((await readFile(`/proc/${k}/cmdline`, 'utf8').catch(() => '')).includes('server.mjs')) stray.push(k)
    }
  }
  for (const pid of [serverPid, ...stray, electronPid]) {
    if (pid && alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  if (b) {
    const h = b
    b = null
    await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
  }
  await session?.stop().catch(() => {})
  await rm(tmp, { recursive: true, force: true }).catch(() => {})
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    console.error(`FAIL ${sig}`)
    clearTimeout(timer)
    cleanup().finally(() => process.exit(1))
  })
}

// ---------- main-process helpers: the frame and its views ----------
const frameState = () =>
  app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/pages/rail.html'))
    if (!w) return null
    const [width, height] = w.getContentSize()
    return {
      content: { width, height },
      railZoom: w.webContents.getZoomFactor(),
      views: w.contentView.children.map((c) => ({ url: c.webContents.getURL(), visible: c.getVisible(), bounds: c.getBounds() }))
    }
  })
/** Keys as the OS would send them (before-input-event sees these; Playwright's keyboard does not). */
const sendKeys = (urlPrefix, keyCode, modifiers = []) =>
  app.evaluate(
    ({ BrowserWindow }, { urlPrefix, keyCode, modifiers }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/pages/rail.html'))
      const v = w.contentView.children.find((c) => c.webContents.getURL().startsWith(urlPrefix))
      if (!v) throw new Error(`no view on ${urlPrefix}`)
      v.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
      v.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
    },
    { urlPrefix, keyCode, modifiers }
  )
const visibleUrl = async () => (await frameState()).views.find((v) => v.visible)?.url ?? ''

// ---------- server calls from inside a view's page (its cookie rides along) ----------
// chats:send settles only when its turn ends, so it is started in the page and left there; its socket stays open.
const rpc = (page, method, args, wait = true) =>
  page.evaluate(
    async ({ method, args, wait }) => {
      const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
      await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = () => rej(new Error('the socket did not open')))))
      const done = new Promise((res, rej) => {
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data)
          if (m.id === 1) (m.ok ? res(m.value) : rej(new Error(m.error)), ws.close())
        }
      })
      ws.send(JSON.stringify({ id: 1, method, args }))
      if (wait) return await done
      ;(window.__e2eSends ??= []).push(done.catch((e) => String(e)))
      return null
    },
    { method, args, wait }
  )
const responseTo = async (file, id) => {
  const lines = (await readFile(file, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  return lines.find((l) => l.response?.request_id === id)?.response?.response ?? null
}
const chatsOf = async (dataDir) => (await readFile(join(dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats
const idle = async (dataDir, id) => {
  const m = (await chatsOf(dataDir)).find((c) => c.id === id)
  return Boolean(m) && !m.inFlight
}

// ---------- rail ----------
const railIcons = (rail) =>
  rail.locator(tid('rail-icon')).evaluateAll((els) =>
    els.map((e) => ({
      id: e.dataset.id,
      letters: e.querySelector('.letters')?.textContent ?? '',
      count: e.querySelector('.badge.count')?.textContent ?? null,
      pressed: e.getAttribute('aria-pressed')
    }))
  )
const iconOf = async (rail, id) => (await railIcons(rail)).find((i) => i.id === id)

async function launch(env) {
  app = await _electron.launch({ args: [ROOT], env, timeout: 30_000 })
  electronPid = app.process().pid
  app.process().stderr?.on('data', (d) =>
    errors.push(
      ...String(d)
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
    )
  )
}
async function findServerPid() {
  let pid = null
  await waitUntil(
    async () => {
      for (const k of await childPids(electronPid)) {
        if ((await readFile(`/proc/${k}/cmdline`, 'utf8').catch(() => '')).includes('server.mjs')) pid = k
      }
      return pid !== null
    },
    30_000,
    'the Local server child'
  )
  return pid
}
const watch = (p) => p.on('pageerror', (e) => pageErrors.push(`${p.url()}: ${e.message}`))

try {
  for (const d of [home, userData, dataA, agentsDir, folder]) await mkdir(d, { recursive: true })
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Fleet e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  // A's fake claude, as the harness sets B's up: a shim named in settings.json, the script from FAKE_STDOUT_FILE.
  const shim = join(tmp, 'claude')
  await writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`)
  await chmod(shim, 0o755)
  await writeFile(join(dataA, 'settings.json'), JSON.stringify({ claudePath: shim }))
  // As the harness seeds B's: no first-start connectors switch-over (a probe of the home folder).
  await writeFile(join(dataA, 'connectors.json'), JSON.stringify({ v: 1, agents: {}, migration: 'kept' }), { mode: 0o600 })
  await writeFile(scriptA, cardScript('req-a0'))

  // Server B: VPS mode with password and 2FA set up, its own temp data dir, HOME and vault key (the harness's).
  b = await start({
    mode: 'vps',
    fake: true,
    agentsDir,
    signIn: false,
    env: { XDG_CONFIG_HOME: join(tmp, 'config-b'), FAKE_RESPONSES_FILE: responsesB }
  })
  const originB = b.origin
  const portA = await freePort()
  const originA = `http://127.0.0.1:${portA}`
  await writeFile(
    join(userData, 'server.json'),
    JSON.stringify({
      v: 2,
      servers: [
        { id: A, label: 'This PC', kind: 'local', port: portA },
        { id: B, label: 'Mac', kind: 'vps', url: originB }
      ],
      selected: A
    }),
    { mode: 0o600 }
  )

  // The developer's own ZUMIBOT_* variables (a stray test hook, a secret) must reach neither the shell nor the Local
  // server it starts with this env; server B's harness strips them the same way.
  const inherited = { ...process.env }
  for (const key of Object.keys(inherited))
    if (key.startsWith('ZUMIBOT_') || key === 'ELECTRON_RUN_AS_NODE' || key === 'XDG_DATA_HOME') delete inherited[key]
  const env = {
    ...inherited,
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig,
    ZUMIBOT_DATA_DIR: dataA,
    ZUMIBOT_AGENTS_DIR: agentsDir,
    // A ZUMIBOT_VAULT_KEY_FILE of this tool's own environment would name the developer's real key.
    ZUMIBOT_VAULT_KEY_FILE: join(tmp, 'vault-key-a', 'vault.key'),
    // Read by the Local server's devEnv (the unpacked shell does not set NODE_ENV=production), and by A's fake claude.
    ZUMIBOT_PERMISSION_MODE: 'manual',
    FAKE_STDOUT_FILE: scriptA,
    FAKE_RESPONSES_FILE: responsesA
  }
  session = await startThrowawayDisplay(tmp, { avoid: process.env.DISPLAY })
  Object.assign(env, session.env)
  for (const k of ['WAYLAND_DISPLAY', 'XAUTHORITY', 'SESSION_MANAGER', 'GDK_BACKEND', 'ELECTRON_OZONE_PLATFORM_HINT']) delete env[k]
  console.log(`NOTE throwaway X display ${session.display}; server B on ${originB}`)
  await launch(env)
  // The lock sends an off-origin navigation to the system browser: never on this machine.
  await app.evaluate(({ shell }) => {
    globalThis.__external = []
    shell.openExternal = async (u) => void globalThis.__external.push(u)
  })

  const rail = await waitForPage(app, (u) => u.endsWith('/pages/rail.html'), 30_000, 'the rail page')
  const pageA = await waitForPage(app, (u) => u.startsWith(originA), 60_000, "A's page")
  const pageB = await waitForPage(app, (u) => u.startsWith(originB), 30_000, "B's page")
  watch(pageA)
  watch(pageB)
  await pageA.waitForSelector(tid('new-agent'), { timeout: 40_000 })
  serverPid = await findServerPid()
  await waitUntil(() => new URL(pageB.url()).pathname === '/login', T, 'B to show its sign-in page')

  // 1. Two icons, This PC first and selected.
  await waitUntil(async () => (await railIcons(rail)).length === 2, T, 'two rail icons')
  const icons = await railIcons(rail)
  assert(
    icons[0].id === A &&
      icons[0].letters === 'TP' &&
      icons[0].pressed === 'true' &&
      icons[1].id === B &&
      icons[1].letters === 'Ma' &&
      icons[1].pressed === 'false',
    `rail icons ${JSON.stringify(icons)}`
  )
  const f1 = await frameState()
  assert(
    f1.views.length === 2 && f1.views.every((v) => v.bounds.x === 56) && f1.views.find((v) => v.url.startsWith(originA)).visible,
    `views beside the rail, A shown: ${JSON.stringify(f1)}`
  )
  ok('1. the rail shows TP and Ma, the first selected; both views sit beside it')

  // 2. Ctrl+2 shows B (signed in there while it shows); Ctrl+1 comes back to the same A document.
  await pageA.evaluate(() => (window.__mark = 1))
  await sendKeys(originA, '2', ['control'])
  await waitUntil(async () => (await visibleUrl()).startsWith(originB), T, "Ctrl+2 to show B's view")
  assert((await iconOf(rail, B)).pressed === 'true', 'the rail does not mark B selected')
  await signIn(pageB, originB, b.creds)
  await pageB.waitForURL(`${originB}/`, { timeout: T })
  await pageB.waitForSelector(tid('rail-inbox'), { timeout: 30_000 })
  await sendKeys(originB, '1', ['control'])
  await waitUntil(async () => (await visibleUrl()).startsWith(originA), T, "Ctrl+1 to show A's view")
  assert((await pageA.evaluate(() => window.__mark)) === 1, "A's page reloaded across the switch")
  ok('2. Ctrl+2 shows B, Ctrl+1 shows A again with window.__mark kept (no reload)')

  // 3. A card waiting on B shows in A's Inbox under a "Mac" chip; B's rail icon counts it.
  const chatB = (await rpc(pageB, 'chats:create', [AGENT, folder])).id
  await writeFile(b.script, cardScript('req-b1'))
  await rpc(pageB, 'chats:send', [chatB, 'Run it on the Mac', []], false)
  await pageA.click(tid('rail-inbox'))
  await pageA.locator(tid('inbox-page')).waitFor({ timeout: T })
  const foreignB = pageA.locator(`${tid('inbox-card')}[data-key^="${B}/${chatB}:"]`)
  await waitUntil(async () => (await foreignB.count()) === 1, T, "B's card in A's Inbox")
  const chip = await foreignB.locator(tid('inbox-server')).textContent()
  assert(chip === 'Mac', `the card's server chip reads ${JSON.stringify(chip)}`)
  await waitUntil(async () => (await iconOf(rail, B)).count === '1', T, "B's rail icon to show 1")
  ok("3. B's card shows in A's Inbox with the \"Mac\" chip; B's rail icon shows 1")

  // 4. One on A too: B's own Inbox shows only its own card, never A's.
  const chatA = (await rpc(pageA, 'chats:create', [AGENT, folder])).id
  await writeFile(scriptA, cardScript('req-a1'))
  await rpc(pageA, 'chats:send', [chatA, 'Run it here', []], false)
  const ownA = pageA.locator(`${tid('inbox-card')}[data-key^="${chatA}:"]`)
  await waitUntil(async () => (await ownA.count()) === 1, T, "A's own card in A's Inbox")
  await waitUntil(async () => (await iconOf(rail, A)).count === '1', T, "A's rail icon to show 1 (its report reached the shell)")
  const keyA = await ownA.getAttribute('data-key')
  await sendKeys(originA, '2', ['control'])
  await waitUntil(async () => (await visibleUrl()).startsWith(originB), T, "Ctrl+2 to show B's view")
  await pageB.click(tid('rail-inbox'))
  await pageB.locator(tid('inbox-page')).waitFor({ timeout: T })
  await waitUntil(async () => (await pageB.locator(tid('inbox-card')).count()) === 1, T, "B's own card in B's Inbox")
  await sleep(1000) // A's report has long reached the shell; anything relayed to B would be on the page by now
  const bKeys = await pageB.locator(tid('inbox-card')).evaluateAll((els) => els.map((e) => e.dataset.key))
  assert(bKeys.length === 1 && bKeys[0].startsWith(`${chatB}:`), `B's Inbox holds ${JSON.stringify(bKeys)}`)
  assert((await pageB.locator(tid('inbox-server')).count()) === 0, "a foreign chip shows on B's page")
  assert((await pageB.locator(`[data-key*="${chatA}"]`).count()) === 0, "A's card reached B's page")
  ok("4. B's Inbox shows only its own card; A's waiting card never reaches B's page")

  // Carry-forward: a navigation the lock refuses (off-origin, from page script) never commits, so B's card comes back.
  await pageB.evaluate(() => (window.__doc = 'b-doc'))
  await pageB.evaluate(() => (location.href = 'https://example.invalid/'))
  await waitUntil(
    async () => (await app.evaluate(() => globalThis.__external)).includes('https://example.invalid/'),
    T,
    'the lock to refuse'
  )
  await sleep(500)
  await waitUntil(async () => (await foreignB.count()) === 1, T, "B's card back in A's Inbox after the refused navigation")
  assert((await pageB.evaluate(() => window.__doc)) === 'b-doc', 'B left its document')
  await waitUntil(async () => (await iconOf(rail, B)).count === '1', T, "B's rail icon to keep its count")
  ok("blocked navigation: B's page stays, its card still shows on A and its icon keeps 1")
  // Playwright still counts that navigation as pending (no CDP event ends it) and would hold every later action on B's
  // page for it, so B reloads: a real navigation, after which its card comes back from the new document's report.
  await pageB.reload({ waitUntil: 'domcontentloaded' })
  await pageB.locator(tid('inbox-page')).waitFor({ timeout: 30_000 })
  await waitUntil(async () => (await foreignB.count()) === 1, T, "B's card back in A's Inbox after B reloaded")

  // 5. Allow once on B's card, from A's Inbox: it lands on B.
  await sendKeys(originB, '1', ['control'])
  await waitUntil(async () => (await visibleUrl()).startsWith(originA), T, "Ctrl+1 to show A's view")
  // The gate is on in this run: home's page script alone, with no real input on its view in the last 3 s, is refused.
  const keyB1 = (await foreignB.getAttribute('data-key')).slice(B.length + 1)
  await sleep(3100)
  const noInput = await pageA.evaluate(
    ({ B, keyB1 }) => window.zumibotDesktop.fleet.answer(B, keyB1, { kind: 'card', reply: 'allow-once' }),
    { B, keyB1 }
  )
  assert(noInput?.ok === false && noInput.error === 'Not allowed.', `home's answer with no input got ${JSON.stringify(noInput)}`)
  assert(!(await responseTo(responsesB, 'req-b1')), 'an answer with no input reached B')
  await foreignB.locator(tid('approval-allow-once')).click() // a real mouse click on home's view: the gate's input
  const answered = pageA.locator(tid('inbox-answered'))
  await answered.first().waitFor({ timeout: T })
  const answeredText = ((await answered.first().textContent()) ?? '').trim()
  assert(answeredText.startsWith('✓ Allowed once'), `the answered line reads ${JSON.stringify(answeredText)}`)
  assert(
    (await pageA.locator(tid('inbox-error')).count()) === 0,
    `an error shows: ${await pageA.locator(tid('inbox-error')).allTextContents()}`
  )
  await waitUntil(async () => (await responseTo(responsesB, 'req-b1'))?.behavior === 'allow', T, "B's fake to get allow for req-b1")
  await waitUntil(() => idle(b.dataDir, chatB), T, "B's turn to end")
  await waitUntil(async () => (await iconOf(rail, B)).count === null, T, "B's rail badge to clear")
  await waitUntil(async () => (await pageB.locator(tid('inbox-card')).count()) === 0, T, "B's card to leave B's Inbox")
  await waitUntil(async () => (await foreignB.count()) === 0 && (await answered.count()) === 0, T, "B's card and its line to leave A")
  ok("5. Allow once from A's Inbox lands on B: B's card leaves, the answered line showed on A, B's badge clears")

  // 6. B is not home: its page's answer to A is refused, whatever it sends.
  const refused = await pageB.evaluate(
    ({ A, keyA }) => window.zumibotDesktop.fleet.answer(A, keyA, { kind: 'card', reply: 'allow-once' }),
    { A, keyA }
  )
  assert(refused?.ok === false && refused.error === 'Not allowed.', `B's answer to A got ${JSON.stringify(refused)}`)
  assert(!(await responseTo(responsesA, 'req-a1')), "A's card was answered")
  ok("6. fleet.answer from B's page resolves {ok:false, error:'Not allowed.'}")

  // Carry-forward: one zoom factor for the server views; the rail is not meant to follow it.
  await sendKeys(originA, '=', ['control'])
  await waitUntil(
    () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.contentView.children.some((c) => c.webContents.getZoomFactor() > 1))
      ),
    T,
    'the zoom to change'
  )
  const zoomAfterView = await frameState()

  // 7. The manager (the rail's +) moves Mac to the top: B becomes home and gets the merged Inbox.
  const chatB2 = (await rpc(pageB, 'chats:create', [AGENT, folder])).id
  await writeFile(b.script, cardScript('req-b2'))
  await rpc(pageB, 'chats:send', [chatB2, 'One more on the Mac', []], false)
  const foreignB2 = pageA.locator(`${tid('inbox-card')}[data-key^="${B}/${chatB2}:"]`)
  await waitUntil(async () => (await foreignB2.count()) === 1, T, "B's second card in A's Inbox")
  await rail.click(tid('rail-add'))
  const manager = await waitForPage(app, (u) => u.endsWith('/pages/picker.html'), T, 'the manager')
  watch(manager)
  await manager.waitForSelector(`${tid('server-list')} li`)
  await sleep(300) // the manager has finished loading: its zoom is set on did-finish-load
  const zoomWithManager = await frameState()
  const viewZoom = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .flatMap((w) => w.contentView.children)
      .map((c) => c.webContents.getZoomFactor())
  )
  // The manager is a file: page like the rail, and Chromium keeps zoom per host: the rail must not follow it.
  assert(
    viewZoom.every((z) => z === 1.1) && zoomAfterView.railZoom === 1 && zoomWithManager.railZoom === 1,
    `zoom: views ${JSON.stringify(viewZoom)}; rail ${zoomAfterView.railZoom} after a view zoomed, ${zoomWithManager.railZoom} with the manager open`
  )
  ok('zoom: Ctrl+= sets 1.1 on every server view and the manager; the rail stays at 1, the manager open too')
  await sendKeys('file:', '0', ['control']) // the manager's view: zoom back to 1 for the rest of the run
  await waitUntil(
    () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((w) => w.contentView.children.every((c) => c.webContents.getZoomFactor() === 1))
      ),
    T,
    'the zoom to go back to 1'
  )
  await manager.getByRole('button', { name: 'Move up Mac', exact: true }).click()
  await waitUntil(async () => (await manager.evaluate(() => window.zumibotPages.servers())).servers[0]?.id === B, T, 'Mac to be first')
  const rows = (await manager.evaluate(() => window.zumibotPages.servers())).servers
  assert(rows[0].home && rows[0].label === 'Mac' && !rows[1].home, `manager rows ${JSON.stringify(rows)}`)
  assert(((await manager.locator('li .tag').first().textContent()) ?? '') === 'Home', 'the top row is not marked Home')
  await waitUntil(async () => (await railIcons(rail))[0]?.id === B, T, 'the rail to put Ma first')
  await waitUntil(async () => (await pageA.locator(tid('inbox-server')).count()) === 0, T, "B's card to leave A's Inbox")
  await manager.click('#done')
  await waitUntil(() => manager.isClosed() || !allPages(app).includes(manager), T, 'the manager to close')
  await sendKeys(originA, '1', ['control']) // Ctrl+1 is the first server now: B
  await waitUntil(async () => (await visibleUrl()).startsWith(originB), T, "Ctrl+1 to show B's view")
  const foreignA = pageB.locator(`${tid('inbox-card')}[data-key^="${A}/${chatA}:"]`)
  await waitUntil(async () => (await foreignA.count()) === 1, T, "A's card in B's Inbox")
  const chipA = await foreignA.locator(tid('inbox-server')).textContent()
  assert(chipA === 'This PC', `A's card chip on B reads ${JSON.stringify(chipA)}`)
  assert((await pageA.locator(`${tid('inbox-card')}[data-key^="${B}/"]`).count()) === 0, "A's Inbox still shows B's card")
  // B is home and selected now: its Inbox answers A's card in place, and its own the usual way.
  await foreignA.locator(tid('approval-allow-once')).click()
  await waitUntil(async () => (await responseTo(responsesA, 'req-a1'))?.behavior === 'allow', T, "A's fake to get allow for req-a1")
  await waitUntil(() => idle(dataA, chatA), T, "A's turn to end")
  const ownB2 = pageB.locator(`${tid('inbox-card')}[data-key^="${chatB2}:"]`)
  await ownB2.locator(tid('approval-allow-once')).click()
  await waitUntil(async () => (await responseTo(responsesB, 'req-b2'))?.behavior === 'allow', T, "B's fake to get allow for req-b2")
  await waitUntil(() => idle(b.dataDir, chatB2), T, "B's second turn to end")
  ok("7. moving Mac to the top: B's Inbox shows A's card with chip \"This PC\" (and answers it), A's no longer shows B's")

  // 8. Removing Mac leaves one server: no rail, the view fills the window, Settings says Switch server….
  await rail.click(tid('rail-add'))
  const manager2 = await waitForPage(app, (u) => u.endsWith('/pages/picker.html'), T, 'the manager')
  await manager2.waitForSelector(`${tid('server-list')} li`)
  await manager2.getByRole('button', { name: 'Remove Mac', exact: true }).click()
  await waitUntil(async () => (await manager2.evaluate(() => window.zumibotPages.servers())).servers.length === 1, T, 'one server left')
  await manager2.click('#done')
  await waitUntil(async () => (await frameState()).views.length === 1, T, 'one view left')
  const one = await frameState()
  const v = one.views[0]
  assert(
    v.url.startsWith(originA) &&
      v.visible &&
      v.bounds.x === 0 &&
      v.bounds.y === 0 &&
      v.bounds.width === one.content.width &&
      v.bounds.height === one.content.height,
    `the last view does not fill the window: ${JSON.stringify(one)}`
  )
  assert(pageB.isClosed() || !allPages(app).includes(pageB), "B's page is still open")
  const saved = JSON.parse(await readFile(join(userData, 'server.json'), 'utf8'))
  assert(saved.servers.length === 1 && saved.servers[0].id === A && saved.selected === A, `server.json ${JSON.stringify(saved)}`)
  await pageA.click(tid('settings-open'))
  await pageA.click(tid('settings-nav-sync'))
  const switchButton = pageA.locator(tid('switch-server'))
  await waitUntil(async () => ((await switchButton.textContent()) ?? '') === 'Switch server…', T, 'Settings to read "Switch server…"')
  ok('8. removing Mac leaves one server: no rail, the view fills the window, Settings reads "Switch server…"')

  // 9. Quit ends Electron and the Local server, nothing else: B is still up until this test stops it.
  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await app.evaluate(({ app: a }) => a.quit())
  await Promise.race([exited, sleep(20_000).then(() => Promise.reject(new Error('Electron did not exit after Quit')))])
  for (let i = 0; i < 100 && alive(serverPid); i++) await sleep(100)
  assert(!alive(serverPid), `the Local server ${serverPid} is still alive after Quit`)
  serverPid = null // dead: cleanup must never SIGKILL whatever process reuses its pid
  assert(alive(b.server.pid), 'server B ended with the app')
  const bAnswers = await fetch(`${originB}/login`).then((r) => r.status)
  assert(bAnswers === 200, `server B answers ${bAnswers} after Quit`)
  ok('9. Quit ended Electron and the Local server; server B is still up (stopped by the test)')
  app = null
  await Promise.race([b.stop().catch(() => {}), sleep(30_000)])
  b = null

  // 10. Removing Local while a reply runs (a turn held on its card): the dialog's button is "Stop & Remove", and Remove
  // stops the server and leaves the first-run manager. A second launch, on the one-Local list step 8 saved.
  await writeFile(scriptA, cardScript('req-a2'))
  await launch(env)
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (...args) => {
      const opts = args.find((a) => a && Array.isArray(a.buttons))
      globalThis.__asked.push({ message: opts?.message, buttons: opts?.buttons })
      return { response: 1, checkboxChecked: false }
    }
  })
  const pageA2 = await waitForPage(app, (u) => u.startsWith(originA), 60_000, "A's page")
  watch(pageA2)
  await pageA2.waitForSelector(tid('new-agent'), { timeout: 40_000 })
  serverPid = await findServerPid()
  const chatA2 = (await rpc(pageA2, 'chats:create', [AGENT, folder])).id
  await rpc(pageA2, 'chats:send', [chatA2, 'Hold on here', []], false)
  await waitUntil(async () => (await pageA2.locator(tid('rail-inbox-count')).count()) === 1, T, "A's card to wait")
  await sendKeys(originA, 'S', ['control', 'shift'])
  const manager3 = await waitForPage(app, (u) => u.endsWith('/pages/picker.html'), T, 'the manager')
  await manager3.waitForSelector(`${tid('server-list')} li`)
  await manager3.getByRole('button', { name: 'Remove This PC', exact: true }).click()
  await waitUntil(async () => (await app.evaluate(() => globalThis.__asked.length)) > 0, T, 'the remove dialog')
  const asked = await app.evaluate(() => globalThis.__asked)
  assert(
    asked.length === 1 && JSON.stringify(asked[0].buttons) === JSON.stringify(['Cancel', 'Stop & Remove']),
    `the remove dialog asked ${JSON.stringify(asked)}`
  )
  for (let i = 0; i < 150 && alive(serverPid); i++) await sleep(100)
  assert(!alive(serverPid), 'the Local server is still alive after Stop & Remove')
  serverPid = null
  await waitUntil(
    async () => ((await manager3.locator('#title').textContent()) ?? '') === 'Connect to a server',
    T,
    'the first-run manager'
  )
  const empty = await frameState()
  assert(
    empty.views.length === 1 &&
      empty.views[0].url.endsWith('/pages/picker.html') &&
      empty.views[0].bounds.x === 0 &&
      empty.views[0].bounds.width === empty.content.width,
    `the first-run manager does not fill the window: ${JSON.stringify(empty)}`
  )
  const savedEmpty = JSON.parse(await readFile(join(userData, 'server.json'), 'utf8'))
  assert(savedEmpty.servers.length === 0 && savedEmpty.selected === null, `server.json ${JSON.stringify(savedEmpty)}`)
  const exited2 = new Promise((resolve) => app.process().once('exit', resolve))
  await app.evaluate(({ app: a }) => a.quit())
  await Promise.race([exited2, sleep(20_000).then(() => Promise.reject(new Error('Electron did not exit after Quit (no server)')))])
  app = null
  ok('10. removing Local with a reply running asks "Stop & Remove"; Remove stops the server and leaves the first-run manager')

  // Chromium logs once that a window type atom is not in its cache (as in e2e:desktop). Lines, so a real error sharing a
  // chunk with it still counts.
  const atomNotCached = /ERROR:ui\/gfx\/x\/atom_cache\.cc:\d+\] Add _NET_WM_WINDOW_TYPE_TOOLBAR to kAtomsToCache$/
  // The throwaway session bus runs an xdg-desktop-portal with no FileChooser backend, and Chromium probes it at start;
  // whether the probe finds the portal up depends on timing (the shell's own portal read can start it first). Chromium
  // falls back to its GTK file dialog; nothing here opens one, and the real desktop's portal has the interface.
  const noPortalFileChooser =
    /ERROR:dbus\/object_proxy\.cc:\d+\] Failed to call method: org\.freedesktop\.DBus\.Properties\.Get: object_path= \/org\/freedesktop\/portal\/desktop: org\.freedesktop\.DBus\.Error\.InvalidArgs: No such interface “org\.freedesktop\.portal\.FileChooser”$/
  const bad = errors.filter((e) => /error|exception/i.test(e) && !atomNotCached.test(e) && !noPortalFileChooser.test(e))
  assert(bad.length === 0, `main stderr: ${bad.join(' | ')}`)
  // Seen once with two views in a scratch run (not an "error" line, so the filter above lets it by): shown, not hidden.
  for (const e of errors.filter((l) => /rejected by interface/.test(l))) console.log(`NOTE main stderr: ${e}`)
  assert(pageErrors.length === 0, `page errors: ${pageErrors.join(' | ')}`)
  console.log('E2E PASS')
} catch (err) {
  console.error(`E2E FAIL: ${err.message}`)
  console.error('Main stderr:', errors.join(' | '))
  if (pageErrors.length) console.error('Page errors:', pageErrors.join(' | '))
  if (b) console.error('Server B errors:', b.errors.join(' | ').slice(0, 3000))
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await Promise.race([app?.close().catch(() => {}), new Promise((r) => setTimeout(r, 10_000).unref())])
  await cleanup()
}
