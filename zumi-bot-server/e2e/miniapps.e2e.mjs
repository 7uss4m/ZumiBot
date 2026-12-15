// Live Mini-Apps in a real browser (npm run e2e:miniapps): the built server in Local mode and headless Chrome, no model.
// Unit tests never load the frame, so they could not see that a srcdoc frame inherits the app page's `script-src 'self'`
// and runs no widget script. Doc: docs/architecture/mini-apps.md (Frame page, Errors back to the agent, Turn into app).
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, label, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn().catch(() => null)
    if (value) return value
    await sleep(100)
  }
  throw Error(`Timed out: ${label}`)
}
const pass = (name) => console.log(`PASS ${name}`)

const app = (id, title, format, code) => ({
  id,
  title,
  format,
  code,
  chatId: null,
  messageId: null,
  cwd: null,
  trust: {},
  createdAt: 1,
  updatedAt: 1,
  lastOpenedAt: null
})
const HTML = `<h1 id="t">static</h1><a id="l" href="https://example.com/x">card</a>
<script>
  document.getElementById('t').textContent = 'script ran';
  window.zumi.data.get().then(function (f) { document.getElementById('t').textContent = 'rows ' + f.value.rows.length; });
  window.zumi.data.onChange(function (f) { document.getElementById('t').textContent = 'rows ' + f.value.rows.length; });
</script>`
const JSX = `import React from 'react'
export default function App() {
  const [n, setN] = React.useState(0)
  return <button id="b" onClick={() => setN(n + 1)}>clicked {n}</button>
}`
const BROKEN = `<p>broken</p><script>null.nope()</script>`

const AGENT = 'e2e-miniapps-agent'
const agentsDir = await mkdtemp(join(tmpdir(), 'zumibot-e2e-miniapps-agents-'))
await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Mini-Apps e2e agent.\n---\nYou are a test agent.\n`)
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

const h = await start({ fake: true, agentsDir })
try {
  await mkdir(join(h.dataDir, 'miniapps-data'), { recursive: true })
  await writeFile(
    join(h.dataDir, 'miniapps.json'),
    JSON.stringify([app('html-app', 'Feed', 'html', HTML), app('jsx-app', 'Counter', 'jsx', JSX), app('bad-app', 'Broken', 'html', BROKEN)])
  )
  await writeFile(join(h.dataDir, 'miniapps-data', 'html-app.json'), JSON.stringify({ value: { rows: [1, 2] }, updatedAt: 5 }))
  const page = h.page
  const frame = async () => {
    const el = await page.waitForSelector('[data-testid="miniapp-iframe"]', { timeout: 20000 })
    return el.contentFrame()
  }

  // An inline script runs and reads the data feed: the bug this suite exists for.
  await page.goto(`${h.origin}/apps/html-app`)
  let f = await frame()
  await until(async () => (await f.textContent('#t')) === 'rows 2', 'html widget script ran and read the feed')
  assert.equal(await f.getAttribute('base', 'target'), '_blank')
  pass('html widget runs its script and reads the feed')

  // React (jsx) compiles, mounts and handles a click.
  await page.goto(`${h.origin}/apps/jsx-app`)
  f = await frame()
  await until(async () => (await f.textContent('#b'))?.includes('clicked 0'), 'jsx widget mounted')
  await f.click('#b')
  await until(async () => (await f.textContent('#b'))?.includes('clicked 1'), 'jsx click handled')
  pass('jsx widget mounts and handles a click')

  // A runtime error is saved on the app for the agent (miniapps_get's lastError).
  await page.goto(`${h.origin}/apps/bad-app`)
  await frame()
  const saved = await until(async () => {
    const apps = JSON.parse(await readFile(join(h.dataDir, 'miniapps.json'), 'utf8'))
    return apps.find((a) => a.id === 'bad-app')?.lastError
  }, 'error reported')
  assert.match(saved.message, /TypeError|null/)
  pass('runtime error reaches the stored app')

  // The frame page itself: served without a session, under the widget CSP.
  const framePage = await fetch(`${h.origin}/miniapp-frame`)
  assert.equal(framePage.status, 200)
  assert.match(framePage.headers.get('content-security-policy') ?? '', /script-src 'unsafe-inline'/)
  pass('frame page has its own CSP')

  // Turn into app: hidden in a chat without data, shown once a message holds a table; a click sends the set prompt.
  await page.goto(h.origin)
  await until(async () => (await rpc(page, 'agents:list')).some((a) => a.name === AGENT), 'agent listed')
  const chatId = (await rpc(page, 'chats:create', AGENT, null)).id
  const itemsOf = async () => JSON.parse(await readFile(join(h.dataDir, 'chats', `${chatId}.json`), 'utf8'))
  const replies = async (n) => (await itemsOf()).filter((i) => i.type === 'assistant').length >= n
  await rpc(page, 'chats:send', chatId, 'hello')
  await until(() => replies(1), 'first reply')
  await page.goto(`${h.origin}/chat/${encodeURIComponent(chatId)}`)
  await page.locator('[data-testid="chat-title"]').waitFor({ timeout: 20000 })
  assert.equal(await page.locator('[data-testid="turn-into-app"]').count(), 0)
  await rpc(page, 'chats:send', chatId, '| Item | Cost |\n| --- | --- |\n| Rent | 900 |\n| Food | 300 |')
  await until(() => replies(2), 'second reply')
  const button = page.locator('[data-testid="turn-into-app"]')
  await button.waitFor({ timeout: 20000 })
  await until(async () => !(await button.isDisabled()), 'button enabled after the reply')
  await button.click()
  await until(
    async () => (await itemsOf()).some((i) => i.type === 'user' && i.text.startsWith('Turn this chat into a Mini-App.')),
    'prompt sent'
  )
  pass('Turn into app shows for a chat with data and sends the set prompt')

  const errors = unexpectedErrors(h.errors, [/Cannot read properties of null|null\.nope|reading 'nope'/])
  assert.deepEqual(errors, [])
  pass('no unexpected page errors')
} finally {
  await h.stop()
  await rm(agentsDir, { recursive: true, force: true })
}
