// End-to-end check of an agent using the tab beside Chrome's side panel, against the built server (local mode): the real
// extension, the real tab bridge, and a fake claude that plays a list of tab commands (fake-tab-claude.mjs). No CLI turn is sent.
// Usage: npm run e2e:webtab   (builds first)
//
// As in web-pick.e2e.mjs, a toolbar click cannot be driven and Playwright sees no side panels: the test's copy of the manifest
// holds the host access the click would grant, and the panel is a tab beside the page, so the page is kept in front.
// ZUMIBOT_E2E_CHROMIUM=<path> uses another Chromium; ZUMIBOT_E2E_SHOTS=<dir> keeps screenshots.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright-core'
import { start, unexpectedErrors } from './harness.mjs'

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'backend', 'tests', 'fixtures', 'fake-tab-claude.mjs')
const AGENT = 'e2e-tab-agent'
const T = 8_000
const run = promisify(execFile)
const tid = (id) => `[data-testid="${id}"]`
const shots = process.env.ZUMIBOT_E2E_SHOTS
const PASSWORD = 'PASSWORD-never-leaves'
const DOTS = 'DOTTED-never-leaves'
const BALANCE = 'Balance 98765.43'

let h = null
let ctx = null
let tmp = null
const sites = []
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

// A signed-in settings page with a strict policy. The phone is wrapped as React wraps a controlled field: an own `value` on the
// element, and a state that only an input event changes. `?session=` stands for a token in the address.
const settings = (elsewhere) => `<!doctype html><meta charset="utf-8"><title>My settings</title><link rel="stylesheet" href="/s.css">
<h1>My settings</h1><p>${BALANCE}</p>
<label>Phone <input id="phone" type="tel" value="+964 770 000 0000"></label>
<label>Password <input id="pw" type="password" value="${PASSWORD}"></label>
<label>Language <select id="lang"><option value="en">English</option><option value="ar">Arabic</option></select></label>
<p>Recovery key <span id="key">${DOTS}</span></p>
<button id="save">Save</button><button id="delete">Delete account</button>
<button id="next">Next</button><ul><li><span id="row">Row 1</span> <button id="open">Open</button></li></ul><button id="more">More</button><div id="late"></div>
<div id="box"></div><p id="said"></p>
<a href="/profile">Profile</a> <a href="${elsewhere}">Partner site</a>
<script src="/s.js"></script>`
const CSS = `body{margin:20px;font:16px sans-serif;background:#fff;color:#111}label{display:block;margin:10px 0}#key{-webkit-text-security:disc}`
const JS = `const phone=document.querySelector('#phone');let state=phone.value
const own=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')
let tracked=phone.value
Object.defineProperty(phone,'value',{configurable:true,get(){return own.get.call(this)},set(v){tracked=v;own.set.call(this,v)}})
phone.addEventListener('input',()=>{const v=own.get.call(phone);if(v!==tracked){tracked=v;state=v}})
document.querySelector('#save').onclick=()=>fetch('/save',{method:'POST',body:JSON.stringify({phone:state,lang:document.querySelector('#lang').value})})
document.querySelector('#delete').onclick=()=>{if(confirm('Delete your account?'))fetch('/delete',{method:'POST'})}
let row=1;document.querySelector('#next').onclick=()=>{document.querySelector('#row').textContent='Row '+(++row)}
document.querySelector('#open').onclick=()=>fetch('/open',{method:'POST',body:String(row)})
document.querySelector('#more').onclick=()=>{const l=document.querySelector('#late');l.innerHTML='<div class="spinner">Loading</div>';setTimeout(()=>{l.innerHTML='<button>Loaded late</button>'},1200)}
const inner=document.querySelector('#box').attachShadow({mode:'closed'});inner.innerHTML='<button>Inside</button>'
inner.querySelector('button').onclick=()=>{document.querySelector('#said').textContent='Inside was pressed'}`

async function serveSite(html) {
  const posts = []
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (req.method === 'POST') {
      let body = ''
      req.on('data', (d) => (body += d)).on('end', () => (posts.push({ path, body }), res.writeHead(204).end()))
      return
    }
    const [type, body] =
      path === '/s.css'
        ? ['text/css', CSS]
        : path === '/s.js'
          ? ['text/javascript', JS]
          : ['text/html', path === '/profile' ? '<title>Profile</title><h1>Profile page</h1><a href="/account">Settings</a>' : html]
    res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': "default-src 'self'" }).end(body)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const site = {
    url: `http://127.0.0.1:${server.address().port}`,
    host: `127.0.0.1:${server.address().port}`,
    posts,
    close: () => new Promise((r) => (server.closeAllConnections(), server.close(r)))
  }
  sites.push(site)
  return site
}

async function stop() {
  await ctx?.close().catch(() => {})
  await h?.stop().catch(() => {})
  for (const s of sites) await s.close().catch(() => {})
  if (tmp) await rm(tmp, { recursive: true, force: true })
}

async function filesWith(dir, words) {
  const found = []
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue
    const path = join(e.parentPath, e.name)
    const text = await readFile(path, 'latin1').catch(() => '')
    for (const w of words) if (text.includes(w)) found.push(`${w} in ${path}`)
  }
  return found
}

async function main() {
  tmp = await mkdtemp(join(tmpdir(), 'zumibot-e2e-webtab-'))
  if (shots) await mkdir(shots, { recursive: true })
  const other = await serveSite('<title>Partner</title><h1>Partner page</h1>')
  const site = await serveSite(settings(`${other.url}/in`))
  h = await start({ mode: 'local', fake: FAKE })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Side panel tab e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )

  // The extension as Settings serves it, paired.
  const app = h.page
  await app.goto(`${h.origin}/settings/chrome`)
  const zip = await app.context().request.get(new URL(await app.locator(tid('chrome-download')).getAttribute('href'), h.origin).href)
  await writeFile(join(tmp, 'ext.zip'), await zip.body())
  await run('unzip', ['-q', join(tmp, 'ext.zip'), '-d', tmp])
  const dir = join(tmp, 'zumibot-chrome-extension')
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  assert(
    manifest.permissions.join() === 'activeTab,scripting,sidePanel,storage' &&
      manifest.host_permissions === undefined &&
      !manifest.content_scripts,
    `the extension asks for more than it did: ${JSON.stringify(manifest.permissions)}`
  )
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, host_permissions: ['<all_urls>'] }))
  await app.locator(tid('chrome-pair')).click()
  const code = await app.locator(tid('chrome-code')).inputValue()
  ctx = await chromium.launchPersistentContext(join(tmp, 'profile'), {
    ...(process.env.ZUMIBOT_E2E_CHROMIUM ? { executablePath: process.env.ZUMIBOT_E2E_CHROMIUM } : { channel: 'chromium' }),
    headless: true,
    viewport: { width: 900, height: 700 },
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`]
  })
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker', { timeout: T }))
  const errors = []
  const panel = await ctx.newPage()
  panel.on('pageerror', (e) => errors.push(String(e)))
  panel.on('console', (m) => m.type() === 'error' && errors.push(`${m.text()} ${m.location().url}`))
  const frames = []
  panel.on('websocket', (ws) => ws.on('framesent', (f) => frames.push(String(f.payload))))
  await panel.setViewportSize({ width: 380, height: 760 })
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html`)
  const view = panel.frameLocator(tid('wp-frame'))
  await panel.locator(tid('wp-code')).fill(code)
  await panel.locator(tid('wp-connect')).click()
  await view.locator(tid('panel-new')).click()
  await view.locator(`${tid('panel-agent')}[data-agent="${AGENT}"]`).click()
  const chip = view.locator(tid('tab-chip'))
  await until('a chip that asks for the click', async () => (await chip.getAttribute('data-state').catch(() => '')) === 'ask')
  ok('beside a page Chrome does not open to us, the chip asks for the toolbar click')

  const page = await ctx.newPage()
  const cdp = await ctx.newCDPSession(page)
  await page.goto(`${site.url}/account?session=TOKEN_URL`)
  const chipOn = (host) => until(`the chip on ${host}`, async () => (await chip.textContent()).includes(host))
  await chipOn(site.host)

  // The panel stays behind the page, so its buttons are pressed by event: Playwright's own click waits for frames there.
  const press = (loc) => loc.dispatchEvent('click')
  let n = 0
  const send = async (steps) => {
    const log = join(tmp, `log-${++n}.jsonl`)
    await writeFile(log, '')
    const plan = Buffer.from(JSON.stringify({ log, steps })).toString('base64')
    await view.locator(tid('composer-input')).fill(`turn ${n} TAB_SCENARIO:${plan}`)
    await view.locator(tid('composer-input')).press('Enter')
    const read = async () =>
      (await readFile(log, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    return {
      read,
      at: (k) => until(`answer ${k} of turn ${n}`, async () => (await read())[k - 1], 20_000),
      done: async () => {
        const want = n
        await until(
          `the end of turn ${want}`,
          async () => (await view.locator(tid('agent-message')).getByText('Tab fixture complete.').count()) >= want,
          30_000
        )
        return read()
      }
    }
  }
  const cards = view.locator(tid('tab-request'))
  const card = async (count) => {
    await until(
      `card ${count}`,
      async () => (await cards.count()) === count && (await cards.last().getAttribute('data-status')) === 'pending'
    )
    return cards.last()
  }
  const allow = async (count) => press((await card(count)).locator(tid('tab-allow')))
  const status = (want) => until(`a card that is ${want}`, async () => (await cards.last().getAttribute('data-status')) === want)
  // The outline is in a closed shadow root, which only the debugger sees.
  const stopButton = async () => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true })
    const buttons = []
    const all = (node, inOurs) => {
      const ours = inOurs || (node.nodeName === 'DIV' && (node.attributes ?? []).includes('manual') && !!node.shadowRoots)
      if (ours && node.nodeName === 'BUTTON') buttons.push(node)
      for (const c of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) all(c, ours)
    }
    all(root, false)
    return buttons[0] ?? null
  }
  const outlined = (want) => until(want ? 'the outline' : 'no outline', async () => ((await stopButton()) !== null) === want)

  // 1. The request this was built for: clear the phone number and save.
  const first = await send([
    { op: 'observe' },
    { op: 'type', name: 'Password', text: 'x' },
    { op: 'click', name: 'Inside' },
    {
      op: 'steps',
      steps: [
        { op: 'type', name: 'Phone', text: '' },
        { op: 'select', name: 'Language', values: ['Arabic'] },
        { op: 'click', name: 'Save' }
      ]
    },
    { op: 'wait', ms: 1500 }
  ])
  const c1 = await card(1)
  assert((await c1.textContent()).includes(site.host), 'the card does not name the site')
  await new Promise((r) => setTimeout(r, 500))
  assert((await first.read()).length === 0 && !(await stopButton()), 'the page was used before Allow')
  assert(!frames.some((f) => f.includes('Balance') || f.includes('/account')), 'something of the page left before Allow')
  if (shots) {
    await panel.bringToFront()
    await panel.screenshot({ path: join(shots, 'card.png') })
    await page.bringToFront()
  }
  await allow(1)
  await first.at(1)
  await outlined(true)
  if (shots) await page.screenshot({ path: join(shots, 'outline.png') })
  const did = await first.done()
  await status('allowed')
  const page1 = did[0].text
  assert(page1.includes(BALANCE) && page1.includes('title "My settings" path "/account"'), `the page was not read: ${page1}`)
  assert(page1.includes('textbox "Phone" = "+964 770 000 0000"'), `the phone was not read: ${page1}`)
  assert(
    page1.includes('textbox "Password" = "(hidden)"') && page1.includes('Recovery key (hidden)'),
    `a hidden field is not marked: ${page1}`
  )
  assert(did[1].isError && did[1].text.startsWith('This field is protected.'), `a password field was filled: ${did[1].text}`)
  assert(
    did[2].text.startsWith('Clicked "Inside".') && did[2].text.includes('Inside was pressed'),
    `a closed shadow root is out of reach: ${did[2].text}`
  )
  assert(did[3].text.startsWith('Typed in "Phone".\nChose an option in "Language".\nClicked "Save".\nPage content'), did[3].text)
  const saved = await until('the save', () => site.posts.find((p) => p.path === '/save'))
  assert(saved.body === JSON.stringify({ phone: '', lang: 'ar' }), `the site got ${saved.body}`)
  await outlined(false)
  ok('one Allow, and the agent clears the phone number and saves; the outline goes with the reply')

  const secret = [PASSWORD, DOTS, 'TOKEN_URL']
  assert(!frames.some((f) => secret.some((s) => f.includes(s))), 'a hidden value left the browser')
  const stored = await filesWith(h.dataDir, [...secret, BALANCE, '+964 770'])
  assert(stored.length === 0, `the page's text was stored: ${stored.join(', ')}`)
  ok('hidden values never leave the browser, and nothing of the page is stored')

  // 2. The next message brings a new card; Deny is final for it.
  const second = await send([{ op: 'observe' }, { op: 'observe' }])
  await press((await card(2)).locator(tid('tab-deny')))
  assert(
    (await second.done()).every((a) => a.isError && a.text.includes('did not allow')),
    'Deny did not hold'
  )
  assert(!(await stopButton()), 'an outline after Deny')
  ok('the next message asks again, and Deny holds')

  // 3. ✕ leaves the tab out of one message.
  await press(view.locator(tid('tab-chip-off')))
  await until('the chip off', async () => (await chip.getAttribute('data-state')) === 'off')
  const third = await send([{ op: 'observe' }])
  assert((await third.done())[0].op === 'no-tab', 'a message without the tab gave it anyway')
  await until('the chip back on', async () => (await chip.getAttribute('data-state')) === 'on')
  ok('✕ leaves the tab out of that message only')

  // 4. Another tab in front after Send: the agent stays on the one the message came with.
  const fourth = await send([{ op: 'observe' }])
  await card(3)
  const aside = await ctx.newPage()
  await aside.goto(`${other.url}/aside`)
  await chipOn(other.host)
  await allow(3)
  assert((await fourth.done())[0].text.includes(BALANCE), 'the agent read another tab')
  await aside.close()
  await page.bringToFront()
  await chipOn(site.host)
  ok('the tab is the one at Send, also with another in front')

  // 5. Stop in the page, by a real click; the reply goes on.
  const fifth = await send([{ op: 'observe' }, { op: 'wait', ms: 9000 }, { op: 'observe' }])
  await allow(4)
  await fifth.at(1)
  const node = await until('the Stop button', stopButton)
  const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId })
  await page.mouse.click((model.content[0] + model.content[2]) / 2, (model.content[1] + model.content[5]) / 2)
  const stopped = await fifth.done()
  assert(stopped[1].isError && stopped[1].text.includes('stopped') && stopped[2].text.includes('stopped'), JSON.stringify(stopped.slice(1)))
  await outlined(false)
  ok('Stop in the page ends the use at once, and the reply goes on')

  // 6. Pages of the same site keep the use; another site ends it.
  const sixth = await send([
    { op: 'observe' },
    { op: 'click', name: 'Profile' },
    { op: 'observe' },
    { op: 'back' },
    { op: 'observe' },
    { op: 'click', name: 'Partner site' },
    { op: 'observe' }
  ])
  await allow(5)
  const trip = await sixth.done()
  assert(
    trip[1].text.includes('A new page opened.') && trip[1].text.includes('Profile page') && trip[2].text.includes('Profile page'),
    `no way to the next page: ${JSON.stringify(trip.slice(1, 3))}`
  )
  assert(!trip[3].isError && trip[4].text.includes(BALANCE), `no way back: ${JSON.stringify(trip.slice(3, 5))}`)
  assert(
    trip[5].isError && trip[5].text.startsWith('Clicked') && trip[5].text.includes('another site') && trip[6].text.includes('another site'),
    JSON.stringify(trip.slice(5))
  )
  assert(!JSON.stringify(trip).includes('Partner page'), 'the other site was read')
  assert(!(await stopButton()), 'an outline on the other site')
  ok('the use follows the site’s own pages and ends on another site')

  // 6b. One call is enough to see what an act led to, and a list that reuses its row is not pressed by mistake.
  await page.goto(`${site.url}/account`)
  await chipOn(site.host)
  const speed = await send([
    { op: 'observe' },
    { op: 'click', name: 'More' },
    {
      op: 'steps',
      steps: [
        { op: 'click', name: 'Next' },
        { op: 'click', name: 'Open' }
      ]
    },
    { op: 'click', name: 'Open' },
    {
      op: 'steps',
      steps: [
        { op: 'click', name: 'Profile' },
        { op: 'click', name: 'Save' }
      ]
    }
  ])
  await allow(6)
  const fast = await speed.done()
  assert(
    fast[1].text.includes('button "Loaded late"') && fast[1].time - fast[0].time < 2600,
    `the page was returned before it loaded: ${fast[1].text}`
  )
  assert(
    fast[2].isError && fast[2].text.startsWith('Clicked "Next".\nThat reference is out of date'),
    `a reused row was pressed: ${fast[2].text}`
  )
  assert(
    !fast[3].isError && fast[4].isError && fast[4].text.includes('A new page opened, so the remaining steps were not done.'),
    fast[4].text
  )
  assert(JSON.stringify(site.posts.filter((p) => p.path === '/open').map((p) => p.body)) === '["2"]', 'the wrong row was opened')
  ok('an act returns the settled page; a reused row and a new page stop the steps')

  // 7. The page's own question is the user's to answer.
  await page.goto(`${site.url}/account`)
  await chipOn(site.host)
  let dialog = null
  page.on('dialog', (d) => (dialog = d))
  const seventh = await send([{ op: 'observe' }, { op: 'click', name: 'Delete account' }])
  await allow(7)
  await until('the confirm box', () => dialog)
  const held = await seventh.at(2)
  assert(held.isError && held.text.includes('The page is waiting'), held.text)
  assert(!site.posts.some((p) => p.path === '/delete'), 'the account was deleted')
  await dialog.dismiss()
  await seventh.done()
  await outlined(false)
  ok('a confirm box waits for the user')

  // 8. The panel closed mid-use: the outline goes.
  const eighth = await send([{ op: 'observe' }, { op: 'wait', ms: 5000 }])
  await allow(8)
  await eighth.at(1)
  await outlined(true)
  await panel.close()
  await outlined(false)
  assert((await eighth.at(2)).text.includes('connection ended'), 'the server kept a use without its panel')
  ok('closing the panel ends the use')

  const odd = unexpectedErrors([...errors, ...h.errors], [])
  assert(odd.length === 0, `errors: ${odd.join(' | ')}`)
  ok('no console or server errors')
}

const timer = setTimeout(() => {
  console.error('E2E TIMEOUT')
  void stop().finally(() => process.exit(1))
}, 110_000)
try {
  await main()
  console.log(`PASS web-tab.e2e (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await stop()
}
