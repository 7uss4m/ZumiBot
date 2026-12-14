// Live share links for Mini-Apps in a real browser (npm run e2e:miniapp-share): the built server in Local mode and headless Chrome
// against the FAKE claude (it answers the security review, known by its system prompt). Doc: docs/architecture/mini-app-share.md.
//
// The owner reviews and shares a pinned app over RPC (the dialog has unit tests). A second browser context with no session opens
// the link: it sees the data, sees a setData change within one poll (30 s), gets `Not available in a shared app` from zumi.ask,
// and after Revoke the next poll shows the expired text. The poll is not shortened: the page's script is built into the server.
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './harness.mjs'

const T = 45_000
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return
    await sleep(250)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

const HTML = `<h1 id="t">loading</h1><button id="ask">ask</button><p id="out"></p>
<script>
  function show(f) { document.getElementById('t').textContent = 'rows ' + (f && f.value ? f.value.rows.join(',') : 'none'); }
  window.zumi.data.get().then(show);
  window.zumi.data.onChange(show);
  document.getElementById('ask').onclick = function () {
    Promise.resolve().then(function () { return window.zumi.ask('hi'); }).then(
      function () { document.getElementById('out').textContent = 'ANSWERED'; },
      function (e) { document.getElementById('out').textContent = 'ERR ' + e.message; });
  };
</script>`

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

let h = null
let guestCtx = null
async function main() {
  const dataDir = await mkdtemp(join(tmpdir(), 'zumibot-e2e-miniapp-share-'))
  await mkdir(join(dataDir, 'miniapps-data'), { recursive: true })
  await writeFile(
    join(dataDir, 'miniapps.json'),
    JSON.stringify([
      {
        id: 'feed',
        title: 'Feed',
        format: 'html',
        code: HTML,
        chatId: null,
        messageId: null,
        cwd: null,
        trust: {},
        createdAt: 1,
        updatedAt: 1,
        lastOpenedAt: null
      }
    ])
  )
  await writeFile(join(dataDir, 'miniapps-data', 'feed.json'), JSON.stringify({ value: { rows: [1, 2] }, updatedAt: 5 }))
  h = await start({ fake: true, dataDir })
  const page = h.page
  await page.goto(`${h.origin}/apps/feed`)

  const review = await rpc(page, 'miniapps:reviewShare', 'feed')
  assert(!('error' in review.ai) && review.ai.summary.length > 0, `the fake review did not answer: ${JSON.stringify(review.ai)}`)
  const theme = { tokens: {}, dark: false }
  const link = await rpc(page, 'miniapps:share', 'feed', { reviewId: review.reviewId, ttl: '1h', theme })
  assert(/^[A-Za-z0-9_-]{43}$/.test(link.token), 'the token is not 43 base64url characters')
  ok('review (fake claude) then share makes a link')

  guestCtx = await h.browser.newContext()
  const guest = await guestCtx.newPage()
  await guest.goto(`${h.origin}/share/app/${link.token}`)
  const app = guest.frameLocator('#app')
  await app.locator('#t').filter({ hasText: 'rows 1,2' }).waitFor({ timeout: 20_000 })
  assert((await guest.locator('#status').textContent()).startsWith('Read-only'), 'the status bar does not say Read-only')
  ok('a logged-out visitor sees the data')

  await app.locator('#ask').click()
  await app.locator('#out').filter({ hasText: 'ERR Not available in a shared app' }).waitFor({ timeout: 15_000 })
  ok('zumi.ask is refused with "Not available in a shared app"')

  await rpc(page, 'miniapps:setData', 'feed', { rows: [1, 2, 3] })
  await app.locator('#t').filter({ hasText: 'rows 1,2,3' }).waitFor({ timeout: T })
  ok('new data shows within one poll')

  await rpc(page, 'miniapps:revokeShare', link.id)
  await waitFor(
    async () => (await guest.locator('#status').textContent()).includes('This link has expired or was revoked.'),
    T,
    'the expired text'
  )
  const again = await guestCtx.newPage()
  const res = await again.goto(`${h.origin}/share/app/${link.token}`)
  assert(res?.status() === 404, `the revoked link answered ${res?.status()}`)
  ok('revoke: the next poll shows the expired text and the link is a 404')
}

try {
  await main()
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  await Promise.race([guestCtx?.close().catch(() => {}), sleep(5000)])
  if (h) {
    const pid = h.server.pid
    await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
  process.exit(process.exitCode ?? 0)
}
