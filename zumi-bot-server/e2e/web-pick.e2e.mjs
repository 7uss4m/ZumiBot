// End-to-end check of the Chrome extension against the built server (local mode) and the FAKE claude: no real CLI turn is sent.
// Usage: npm run e2e:webpick   (builds first)
//
// The extension under test is the zip Settings offers, unzipped, in Playwright's own Chromium (branded Chrome no longer loads
// one from the command line). Two things cannot be driven: a click on the toolbar icon and Chrome's permission prompt. So the
// test's copy of the manifest holds the host access both would grant, and the click's trace (`arm`) is written the way
// background.ts writes it. Everything after that is the real thing: the picker in the page, the capture, the framed panel page
// with its own cookie and socket, the server. The connection is made once more with third-party cookies blocked.
//
// Playwright's Chromium comes from `npx playwright-core install chromium`; ZUMIBOT_E2E_CHROMIUM=<path> uses another one.
// ZUMIBOT_E2E_SHOTS=<dir> keeps screenshots of the panel, the picker and Settings.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-web-agent'
const T = 8_000
const run = promisify(execFile)
const tid = (id) => `[data-testid="${id}"]`
const shots = process.env.ZUMIBOT_E2E_SHOTS

let h = null
let ctx = null
let site = null
let tmp = null
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
async function until(what, read, ms = T) {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

// A page with what a signed-in one holds: tokens in addresses and attributes, a typed value, other people's data beside the
// element. Its policy refuses inline styles and scripts that are not its own, as a strict site's does.
const SID = 's-e2e-webpick'
const L = (o) => JSON.stringify(o)
const ask = { command: 'echo hi' }
const askScript = [
  L({ type: 'system', subtype: 'init', session_id: SID }),
  L({
    type: 'assistant',
    session_id: SID,
    message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: ask }] }
  }),
  L({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: ask, tool_use_id: 't1' } }),
  '#WAIT_RESPONSE r1',
  L({ type: 'assistant', session_id: SID, message: { role: 'assistant', content: [{ type: 'text', text: 'step done' }] } }),
  L({ type: 'result', subtype: 'success', is_error: false, result: 'step done', session_id: SID, total_cost_usd: 0 }),
  ''
].join('\n')

const PAGE = `<!doctype html><meta charset="utf-8"><title>Private title</title>
<link rel="stylesheet" href="/s.css">
<p id="balance">Balance: 12345.67</p>
<a id="pay" class="cta big" href="/elsewhere?session=TOKEN_HREF" data-user="TOKEN_DATA" onclick="TOKEN_CLICK">Pay now</a>
<form id="form"><input id="card" name="card" value="TOKEN_VALUE" placeholder="Card"><input type="hidden" name="csrf" value="TOKEN_CSRF"></form>
<button id="off" disabled>Disabled</button>
<iframe id="frame" src="/frame"></iframe>
<x-card id="shadow"></x-card>
<script src="/s.js"></script>`
const CSS = `body{margin:20px;font:16px sans-serif;background:#fff}
#pay{display:inline-block;width:120px;height:40px;background:rgb(0,128,0) url("/bg.png?sig=TOKEN_CSS");color:#fff}
iframe{display:block;width:200px;height:60px;border:0}`
const JS = `window.clicks=[];document.addEventListener('click',e=>window.clicks.push(e.target.id),true);
document.querySelector('x-card').attachShadow({mode:'closed'}).innerHTML='<button class="inside">Inside</button>'`

async function serveSite() {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    const [type, body] =
      path === '/s.css' ? ['text/css', CSS] : path === '/s.js' ? ['text/javascript', JS] : ['text/html', path === '/frame' ? 'frame' : PAGE]
    res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'self'" })
    res.end(body)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r)))
  }
}

async function stop() {
  await ctx?.close().catch(() => {})
  await h?.stop().catch(() => {})
  await site?.close().catch(() => {})
  if (tmp) await rm(tmp, { recursive: true, force: true })
}

async function main() {
  tmp = await mkdtemp(join(tmpdir(), 'zumibot-e2e-webpick-'))
  if (shots) await mkdir(shots, { recursive: true })
  site = await serveSite()
  const stdinOut = join(tmp, 'stdin.txt')
  h = await start({ mode: 'local', fake: true, env: { FAKE_STDIN_OUT: stdinOut } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Chrome extension e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )

  // 1. Settings: the download and a code.
  const app = h.page
  await app.goto(`${h.origin}/settings/chrome`)
  const zip = await app.context().request.get(new URL(await app.locator(tid('chrome-download')).getAttribute('href'), h.origin).href)
  assert(zip.ok() && zip.headers()['content-type'] === 'application/zip', 'Settings does not serve the extension as a zip')
  await writeFile(join(tmp, 'ext.zip'), await zip.body())
  await run('unzip', ['-q', join(tmp, 'ext.zip'), '-d', tmp])
  const dir = join(tmp, 'zumibot-chrome-extension')
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  assert(
    manifest.host_permissions === undefined && !JSON.stringify(manifest).includes('<all_urls>'),
    'the extension asks for standing access'
  )
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, host_permissions: ['<all_urls>'] }))
  await app.locator(tid('chrome-pair')).click()
  const code = await app.locator(tid('chrome-code')).inputValue()
  if (shots) await app.screenshot({ path: join(shots, 'settings.png') })
  ok('Settings serves the extension and makes a code')

  // 2. The extension, paired through its panel (opened as a tab: Playwright does not see side panels).
  const open = async (name, prefs) => {
    const profile = join(tmp, name)
    if (prefs) {
      await mkdir(join(profile, 'Default'), { recursive: true })
      await writeFile(join(profile, 'Default', 'Preferences'), JSON.stringify(prefs))
    }
    ctx = await chromium.launchPersistentContext(profile, {
      ...(process.env.ZUMIBOT_E2E_CHROMIUM ? { executablePath: process.env.ZUMIBOT_E2E_CHROMIUM } : { channel: 'chromium' }),
      headless: true,
      viewport: { width: 900, height: 700 },
      args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`]
    })
    const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: T }))
    const id = new URL(worker.url()).host
    assert(id === 'jnhknboapbhcdphbfnnleokopjcplmkf', `the extension's id is not the fixed one: ${id}`)
    const panel = await ctx.newPage()
    panel.on('pageerror', (e) => panelErrors.push(String(e)))
    panel.on('console', (m) => m.type() === 'error' && panelErrors.push(`${m.text()} ${m.location().url}`))
    await panel.setViewportSize({ width: 380, height: 760 })
    await panel.goto(`chrome-extension://${id}/panel.html`)
    return { worker, panel, view: panel.frameLocator(tid('wp-frame')) }
  }
  const panelErrors = []
  const blocked = await open('blocked', { profile: { cookie_controls_mode: 1, block_third_party_cookies: true } })
  await blocked.panel.locator(tid('wp-code')).fill(code)
  if (shots) await blocked.panel.screenshot({ path: join(shots, 'connect.png') })
  await blocked.panel.locator(tid('wp-connect')).click()
  await blocked.view.locator(tid('panel-home')).waitFor({ timeout: T })
  await blocked.view.locator(tid('panel-new')).click()
  await blocked.view.locator(`${tid('panel-agent')}[data-agent="${AGENT}"]`).waitFor({ timeout: T })
  assert((await blocked.panel.locator(tid('wp-update')).count()) === 0, 'an extension that is up to date asks for an update')
  await ctx.close()
  ok('the panel opens with third-party cookies blocked')

  // From here on the extension says it is an older build than the one the server offers.
  assert(/^\d+\.\d+\.\d+ \([0-9a-f]{12}\)$/.test(manifest.version_name), `no build in the manifest: ${manifest.version_name}`)
  const older = { ...manifest, host_permissions: ['<all_urls>'], version_name: '0.0.1 (000000000000)' }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(older))

  await app.goto(`${h.origin}/settings/chrome`)
  await app.locator(tid('chrome-pair')).click()
  const { worker, panel, view } = await open('profile')
  const frames = []
  panel.on('websocket', (ws) => ws.on('framesent', (f) => frames.push(String(f.payload))))
  await panel.locator(tid('wp-code')).fill(await app.locator(tid('chrome-code')).inputValue())
  await panel.locator(tid('wp-connect')).click()
  await view.locator(tid('panel-home')).waitFor({ timeout: T })
  await panel.locator(tid('wp-update')).waitFor({ timeout: T })
  assert((await panel.locator(tid('wp-update-get')).getAttribute('href')) === `${h.origin}/settings/chrome`, 'the notice links elsewhere')
  if (shots) await panel.screenshot({ path: join(shots, 'update.png') })
  await panel.locator(tid('wp-update-skip')).click()
  await panel.reload()
  await view.locator(tid('panel-home')).waitFor({ timeout: T })
  assert((await panel.locator(tid('wp-update')).count()) === 0, 'a refused update is offered again')
  ok('an older extension offers the new one, once')
  await until('both browsers in Settings', async () => (await app.locator(tid('chrome-browser')).count()) === 2)
  assert((await app.locator(tid('chrome-code')).count()) === 0, 'a used code is still shown')
  ok('the extension pairs, and Settings shows it without a reload')

  // The look-and-feel switches: one choice for the app and the panel, whose framed page has a storage of its own.
  const flakes = view.locator('canvas.snow-layer')
  await until('snow in the panel', async () => (await flakes.count()) === 1)
  await app.goto(`${h.origin}/settings/general`)
  await app.locator(tid('snow')).uncheck()
  await until('the panel without snow', async () => (await flakes.count()) === 0)
  await view.locator(tid('panel-settings-open')).click()
  assert(!(await view.locator(tid('snow')).isChecked()), 'the panel shows snow as on')
  assert(!(await view.locator(tid('undo-send-switch')).isChecked()), "the app's Undo send choice did not reach the panel")
  if (shots) await panel.screenshot({ path: join(shots, 'panel-settings.png') })
  await view.locator(tid('time-left-switch')).uncheck()
  await until('the app to follow the panel', async () => !(await app.locator(tid('time-left-switch')).isChecked()))
  await view.locator(tid('panel-back')).click()
  await view.locator(tid('panel-home')).waitFor({ timeout: T })
  await app.goto(`${h.origin}/settings/chrome`)
  ok('the panel follows the switches of the app, and changes them')

  // 3. Picking on the page.
  const page = await ctx.newPage()
  await page.goto(`${site.url}/account?session=TOKEN_URL#TOKEN_HASH`)
  const arm = async () => {
    await page.bringToFront()
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
      await chrome.storage.session.set({ arm: { tabId: tab.id, windowId: tab.windowId, at: Date.now(), now: true } })
    })
    await view.locator(tid('panel-picking')).waitFor({ timeout: T, state: 'attached' })
    await until('the picker in the page', () => page.evaluate(() => document.documentElement.lastElementChild.localName === 'div'))
  }
  const cards = view.locator(tid('draft-pick'))
  const pick = async (selector, n) => {
    await arm()
    const b = await page.locator(selector).boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    if (shots && selector === '#pay') await page.screenshot({ path: join(shots, 'picker.png') })
    // Held as a person does, so the release comes after the pick is read.
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { delay: 120 })
    await until(`pick ${n}`, async () => (await cards.count()) === n)
  }
  // In front: Playwright waits for frames before a click, and a tab behind gets few.
  const card = view.locator(tid('pick-local'))
  const show = async (i) => {
    await panel.bringToFront()
    const name = cards.nth(i).locator(tid('pick-open'))
    if ((await name.getAttribute('aria-expanded')) !== 'true') await name.click()
  }
  const sentOf = async (i) => {
    await show(i)
    return card.locator(tid('pick-sent')).textContent()
  }

  // Picked with no chat open: it waits, and goes into the chat that is started next.
  await arm()
  const box = await page.locator('#pay').boundingBox()
  await page.mouse.move(box.x + 60, box.y + 20)
  await page.mouse.click(box.x + 60, box.y + 20, { delay: 120 })
  await view.locator(tid('panel-waiting')).waitFor({ timeout: T, state: 'attached' })
  await panel.bringToFront()
  if (shots) await panel.screenshot({ path: join(shots, 'list.png') })
  await view.locator(tid('panel-new')).click()
  await view.locator(`${tid('panel-agent')}[data-agent="${AGENT}"]`).click()
  await until('the waiting pick in the new chat', async () => (await cards.count()) === 1)
  assert(page.url().includes('/account'), 'the click followed the link')
  await cards.locator(tid('draft-pick-remove')).click()
  await until('an empty box', async () => (await cards.count()) === 0)
  ok('a pick made on the list goes into the next chat')

  await pick('#pay', 1)
  assert(page.url().includes('/account'), 'the click followed the link')
  assert((await page.evaluate(() => window.clicks.length)) === 0, 'the page saw the click')
  assert(await page.evaluate(() => document.documentElement.lastElementChild.localName === 'body'), 'the outline is still in the page')
  const pay = await sentOf(0)
  assert(pay.includes('Pay now') && pay.includes('#pay'), `the element was not read: ${pay}`)
  assert(!/TOKEN|12345|Private/.test(pay), `more than the element would be sent: ${pay}`)
  const picture = await card.locator('img').evaluate((img) => {
    const c = document.createElement('canvas')
    c.width = img.naturalWidth
    c.height = img.naturalHeight
    const g = c.getContext('2d')
    g.drawImage(img, 0, 0)
    return { w: c.width, h: c.height, corner: [...g.getImageData(2, c.height - 3, 1, 1).data] }
  })
  assert(picture.w === 120 && picture.h === 40, `the crop is not the element: ${JSON.stringify(picture)}`)
  assert(picture.corner.join() === '0,128,0,255', `the outline is in the picture: ${picture.corner}`)
  ok('a click picks one element, its picture alone, and no private data')

  await pick('#off', 2)
  assert((await sentOf(1)).includes('<button'), 'a disabled button was not picked')
  await pick('#frame', 3)
  assert((await sentOf(2)).includes('<iframe'), 'a frame was not picked')
  await pick('#shadow', 4)
  assert((await sentOf(3)).includes('inside'), 'an element in a closed shadow root was not picked')
  await pick('#form', 5)
  assert(!/TOKEN/.test(await sentOf(4)), 'a typed or hidden value would be sent')
  ok('disabled buttons, frames and shadow roots can be picked; typed values stay')
  await panel.bringToFront()
  for (let i = 0; i < 4; i++) await cards.last().locator(tid('draft-pick-remove')).click()

  await arm()
  await page.keyboard.press('Escape')
  await view.locator(tid('panel-picking')).waitFor({ timeout: T, state: 'detached' })
  assert((await cards.count()) === 1, 'Esc picked something')
  await page.locator('#balance').click()
  assert((await page.evaluate(() => window.clicks.join())) === 'balance', 'the page does not get its clicks back')
  ok('Esc leaves the page as it was')

  // 4. The switches, a second pick as a reference without its picture, looking at the list with a draft, and the send.
  await show(0)
  if (shots) await panel.screenshot({ path: join(shots, 'pick.png') })
  await card.locator(tid('pick-words')).uncheck()
  assert(!(await sentOf(0)).includes('Pay now'), 'Words off still sends words')
  await card.locator(tid('pick-words')).check()
  await pick('#balance', 2)
  await show(1)
  await card.locator(tid('pick-words')).uncheck()
  await card.locator(tid('pick-picture')).uncheck()
  await cards.nth(1).locator(tid('pick-role')).click()
  await view.locator(tid('composer-input')).fill('Fix this')
  await view.locator(tid('panel-back')).click()
  await view.locator(tid('panel-chat')).first().click()
  assert((await cards.count()) === 2, 'the list lost the picks')
  assert(!frames.some((f) => f.includes('webpick:record') || f.includes('Pay now')), 'something of the page left the browser before Send')
  await view.locator(tid('composer-input')).press('Enter')
  await view.locator(tid('user-message')).getByText('Fix this').waitFor({ timeout: T })
  await view.locator(tid('agent-message')).last().waitFor({ timeout: T })
  assert(
    frames.some((f) => f.includes('webpick:record')),
    'the picks did not go over the panel’s socket'
  )
  if (shots) await panel.screenshot({ path: join(shots, 'chat.png') })
  const stdin = await readFile(stdinOut, 'utf8')
  assert(stdin.includes('<picked_elements>') && stdin.includes("in the user's own browser"), 'the agent did not get the picks')
  assert(stdin.includes('image left out by the user'), 'the agent is not told the picture was left out')
  assert((stdin.match(/"type":"image"/g) ?? []).length === 1, 'the agent did not get exactly the one picture')
  assert(!/TOKEN|12345/.test(stdin), 'private data reached the agent')
  ok('the message starts a chat, and the agent gets the elements and nothing else')

  // 5. A step approved in the panel; the same chat in the app.
  await writeFile(h.script, askScript)
  await view.locator(tid('composer-input')).fill('run it')
  await view.locator(tid('composer-input')).press('Enter')
  await view.locator(tid('approval-allow-once')).waitFor({ timeout: T })
  if (shots) await panel.screenshot({ path: join(shots, 'approve.png') })
  await view.locator(tid('approval-allow-once')).click()
  await view.locator(tid('agent-message')).getByText('step done').waitFor({ timeout: T })
  ok('a step is approved in the panel')

  // 6. A server that restarts: the panel signs itself in again, on the chat it showed, with the draft.
  await view.locator(tid('composer-input')).fill('half written')
  await h.restartServer()
  await until(
    'the panel to sign in again',
    async () => {
      const box = view.locator(tid('composer-input'))
      return (await box.count()) === 1 && ((await box.textContent()) || (await box.inputValue().catch(() => ''))).includes('half written')
    },
    15_000
  )
  await view.locator(tid('agent-message')).getByText('step done').waitFor({ timeout: T })
  ok('a restarted server gets the panel back, with its chat and draft')

  // 7. Removed in Settings: the open panel goes at once and the extension forgets its token.
  await app.goto(`${h.origin}/settings/chrome`)
  await until('the browsers', async () => (await app.locator(tid('chrome-browser')).count()) === 2)
  for (let left = 1; left >= 0; left--) {
    await app.locator(tid('chrome-remove')).first().click()
    await app.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
    await until('one browser less', async () => (await app.locator(tid('chrome-browser')).count()) === left)
  }
  await panel.locator(tid('wp-gone')).waitFor({ timeout: T })
  await until('the token to be forgotten', () => worker.evaluate(async () => !(await chrome.storage.local.get('server')).server))
  ok('a removed browser is out at once')

  // The restart and the removal: the page and the shell ask, and are told to sign in again.
  const odd = unexpectedErrors(panelErrors, [
    /\/panel\/ticket$/,
    /401 .*\/api\/webpick\/open$/,
    /WebSocket connection to 'ws:[^']*\/panel\/ws' failed/
  ])
  assert(odd.length === 0, `panel errors: ${odd.join(' | ')}`)
  // The app's own tab was open over the restart.
  const stray = unexpectedErrors(h.errors, [/WebSocket connection to 'ws:[^']*\/ws' failed.*ERR_CONNECTION_REFUSED/])
  assert(stray.length === 0, `unexpected errors: ${stray.join(' | ')}`)
  ok('no console or server errors')
}

const timer = setTimeout(() => {
  console.error('E2E TIMEOUT')
  void stop().finally(() => process.exit(1))
}, 100_000)
try {
  await main()
  console.log(`PASS web-pick.e2e (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await stop()
}
