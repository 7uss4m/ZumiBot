// End-to-end check of website embeds (docs/architecture/website-embed.md) in the built server against the FAKE claude: no real
// CLI turn is ever sent, so no login or quota is used. Usage: npm run e2e:embed   (builds first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives each server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the servers, the test site and Chrome started here are stopped in `finally`; overall timeout 4 min.
// The embed is made over a raw /ws RPC (as Settings does). A visitor is plain `fetch` with an allowed `Origin` (Node may set it),
// reading the reply over the SSE stream. The widget runs for real in headless Chrome on a test page at http://localhost:<port>
// (the dev hook ZUMIBOT_TEST_EMBED_HTTP=1 allows that origin); its shadow root is closed, so it is driven by position and keyboard,
// and its effect is read from the server's history route. The per-IP window (20 / 10 min) is stepped around with a distinct
// X-Forwarded-For per message, which the server trusts from a loopback peer.
//
// Steps: public routes and origin rules, a visitor turn over SSE, the owner's Support reply and hand back, the 30-message cap
// copy, the widget on a page, then a Local-mode server where every embed route is a 404.
// The owner's side is read through chats:list over /ws; no file in the data dir is read.

import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort, start, unexpectedErrors } from './harness.mjs'

const BASIC = fileURLToPath(new URL('../backend/tests/fixtures/stream/basic.jsonl', import.meta.url))
const AGENT = 'e2e-embed-agent'
const PREFIX = 'zumibot-e2e-embed-'
const OVERALL_TIMEOUT = 4 * 60_000
const T = 20_000
// EMBED_COPY.cap, EMBED_COPY.humanAsked and the 30-message default (shared/src/embeds.ts): repeated here on purpose, so a
// changed word fails this suite as well as the unit tests.
const CAP_COPY = "The assistant isn't available right now. Please try again later."
const DAILY_MESSAGES = 30

let h = null
let local = null
let site = null
let visitorPage = null
const made = [] // every mkdtemp dir made here
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const newVisitorId = () => randomBytes(16).toString('base64url') // 22 url-safe chars

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

// Every harness this run starts, from the moment its start is called: the overall timeout may fire while one is still starting
// (step 8's Local server), and a harness that is not in a variable yet would be left running.
const harnesses = []
const launch = (opts) => {
  const p = start(opts)
  harnesses.push(p)
  return p
}
const stopped = new Set()

async function stopHarness(cur) {
  if (!cur || stopped.has(cur)) return
  stopped.add(cur)
  const pid = cur.server.pid
  await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

// One raw RPC over a fresh /ws socket from the owner's page, so the auth cookie rides along.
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

// The next turns of the fake claude reply with `word` instead of "pong".
const replyWith = async (word) => writeFile(h.script, (await readFile(BASIC, 'utf8')).replaceAll('pong', word))

/** A visitor's call: the public routes need no cookie, only the page's Origin. `ip` becomes the visitor's address (X-Forwarded-For). */
function visitor(base, key) {
  const call = (method, route, { origin, query = '', body, ip } = {}) =>
    fetch(`${base}/api/embed/${route}?k=${key}${query}`, {
      method,
      headers: {
        ...(origin ? { Origin: origin } : {}),
        ...(ip ? { 'X-Forwarded-For': ip } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    })
  return {
    call,
    post: (origin, visitorId, text, ip) =>
      call('POST', 'messages', { origin, ip, body: { k: key, visitorId, text, clientId: randomBytes(8).toString('hex') } }),
    history: async (origin, visitorId) => (await (await call('GET', 'history', { origin, query: `&visitorId=${visitorId}` })).json()).items,
    /** An open SSE stream; `events` fills as they arrive. */
    async stream(origin, visitorId) {
      const ctl = new AbortController()
      const res = await fetch(`${base}/api/embed/stream?k=${key}&visitorId=${visitorId}`, {
        headers: { Origin: origin, Accept: 'text/event-stream' },
        signal: ctl.signal
      })
      const events = []
      void (async () => {
        let buf = ''
        const dec = new TextDecoder()
        try {
          for await (const chunk of res.body) {
            buf += dec.decode(chunk, { stream: true })
            let cut
            while ((cut = buf.indexOf('\n\n')) >= 0) {
              const block = buf.slice(0, cut)
              buf = buf.slice(cut + 2)
              const ev = /^event: (.+)$/m.exec(block)?.[1]
              const data = /^data: (.+)$/m.exec(block)?.[1]
              if (ev) events.push({ event: ev, data: data ? JSON.parse(data) : null })
            }
          }
        } catch {
          /* aborted */
        }
      })()
      return { res, events, close: () => ctl.abort() }
    }
  }
}

const items = (s, role) => s.events.filter((e) => e.event === 'item' && e.data.role === role).map((e) => e.data)

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${n}-`))), made.at(-1))
  const folder = await mk('folder')
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  await writeFile(join(folder, 'faq.md'), '# FAQ\nOpening hours: 9 to 5.\n')
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Embed e2e agent.\ncolor: green\nmodel: haiku\n---\nAnswer from the docs.\n`
  )

  h = await launch({ mode: 'vps', fake: true, dataDir, agentsDir, env: { ZUMIBOT_TEST_EMBED_HTTP: '1' } })
  const page = h.page
  const base = h.origin
  const sitePort = await freePort()
  const SITE = `http://localhost:${sitePort}`
  const EVIL = 'https://evil.example'

  // 1. the owner makes an embed over RPC, as Settings › Website does
  const status = await rpc(page, 'embeds:status')
  assert(status.mode === 'vps', `the VPS server says mode ${status.mode}`)
  const embed = await rpc(page, 'embeds:save', null, {
    name: 'acme-docs',
    agent: AGENT,
    folder,
    origins: [SITE],
    enabled: true,
    dailyCapUsd: 5,
    visitorDailyCapUsd: 5,
    title: 'Docs helper'
  })
  const key = embed.publicKey
  assert(/^pk_[A-Za-z0-9_-]{22}$/.test(key), `the public key has the wrong shape: ${key}`)
  assert(
    embed.scriptTag.includes(`${base}/embed.js`) && embed.scriptTag.includes(`data-embed="${key}"`),
    `the script tag is wrong: ${embed.scriptTag}`
  )
  ok('embeds:save made an embed with a pk_ key and a script tag')

  // 2. public routes and the origin rules
  const v = visitor(base, key)
  let r = await v.call('GET', 'config', { origin: SITE })
  assert(r.status === 200, `config from the allowed origin answered ${r.status}`)
  assert(r.headers.get('access-control-allow-origin') === SITE, 'config does not echo the allowed origin')
  const cfg = await r.json()
  assert(cfg.title === 'Docs helper' && cfg.open === true && /^#[0-9a-f]{6}$/.test(cfg.accent), `config is wrong: ${JSON.stringify(cfg)}`)
  r = await v.call('GET', 'config', { origin: EVIL })
  assert(
    r.status === 404 && r.headers.get('access-control-allow-origin') === null,
    `a wrong origin got ${r.status} (CORS: ${r.headers.get('access-control-allow-origin')})`
  )
  r = await v.call('GET', 'config', {})
  assert(r.status === 404, `no Origin got ${r.status}`)
  r = await fetch(`${base}/api/embed/config?k=pk_${'x'.repeat(22)}`, { headers: { Origin: SITE } })
  assert(r.status === 404, `an unknown key got ${r.status}`)
  const A = newVisitorId()
  r = await v.post(EVIL, A, 'hello from the wrong site')
  assert(r.status === 404, `a message from a wrong origin got ${r.status}`)
  r = await fetch(`${base}/embed.js`)
  assert(
    r.status === 200 &&
      /javascript/.test(r.headers.get('content-type') ?? '') &&
      r.headers.get('cross-origin-resource-policy') === 'cross-origin',
    'embed.js is not served cross-site'
  )
  assert((await r.text()).length > 1000, 'embed.js is empty')
  ok('config answers the allowed origin (CORS echo) and 404s a wrong origin, no Origin and an unknown key; embed.js loads cross-site')

  // 3. a visitor message gets a reply over SSE
  const sA = await v.stream(SITE, A)
  assert(sA.res.status === 200 && /event-stream/.test(sA.res.headers.get('content-type') ?? ''), `the stream answered ${sA.res.status}`)
  await replyWith('answer-one')
  r = await v.post(SITE, A, 'What are your opening hours?', '10.1.0.1')
  assert(r.status === 202, `the visitor message answered ${r.status}`)
  await waitFor(() => sA.events.some((e) => e.event === 'typing'), T, 'the typing event')
  await waitFor(() => items(sA, 'agent').some((i) => i.text.includes('answer-one')), T, 'the agent reply on the stream')
  await waitFor(() => sA.events.some((e) => e.event === 'idle'), T, 'the idle event')
  assert(items(sA, 'visitor').length <= 1, 'the visitor line was sent twice')
  assert(
    (await v.history(SITE, A)).some((i) => i.role === 'agent' && i.text.includes('answer-one')),
    'history lacks the reply'
  )
  // the owner sees one website chat for it, and no approval card was ever raised
  const chats = await rpc(page, 'chats:list')
  const chatA = chats.find((c) => c.embed?.visitorId === A)
  assert(chatA && chatA.embed.embedId === embed.id && chatA.agentName === AGENT, 'the owner has no website chat for visitor A')
  assert(chatA.title.startsWith('acme-docs · visitor ') && chatA.title.endsWith(A.slice(0, 4)), `the chat title is ${chatA.title}`)
  ok('a visitor message runs a turn: typing, the final reply and idle arrive over SSE; the owner has the chat')

  // 4. the owner answers as Support team, then hands back
  assert((await rpc(page, 'chats:send', chatA.id, 'This is Sam from the team.')) === 'sent', 'the owner reply was not sent')
  await waitFor(
    () => items(sA, 'support').some((i) => i.text === 'This is Sam from the team.'),
    T,
    'the support reply on the visitor stream'
  )
  assert((await rpc(page, 'chats:list')).find((c) => c.id === chatA.id).embed.human !== undefined, 'the chat is not in human mode')
  const agentBefore = items(sA, 'agent').length
  r = await v.post(SITE, A, 'Thanks, is it done?', '10.1.0.2')
  assert(r.status === 202, `a message in human mode answered ${r.status}`)
  await sleep(2500)
  assert(items(sA, 'agent').length === agentBefore, 'the agent answered while a person was in')
  ok('the owner reply reaches the visitor as a support item; the agent stays quiet while a person is in')
  await rpc(page, 'chats:handBack', chatA.id)
  await replyWith('answer-two')
  r = await v.post(SITE, A, 'One more question', '10.1.0.3')
  assert(r.status === 202, `a message after hand back answered ${r.status}`)
  await waitFor(() => items(sA, 'agent').some((i) => i.text.includes('answer-two')), T, 'the agent reply after hand back')
  assert((await rpc(page, 'chats:list')).find((c) => c.id === chatA.id).embed.human === undefined, 'the chat is still in human mode')
  sA.close()
  ok('after hand back the agent answers again')

  // 5. the message cap: 30 accepted messages of one visitor, the 31st gets the cap copy
  await replyWith('cap-pong')
  const B = newVisitorId()
  const sB = await v.stream(SITE, B)
  for (let n = 1; n <= DAILY_MESSAGES; n++) {
    r = await v.post(SITE, B, `message ${n}`, `10.2.0.${n}`)
    assert(r.status === 202, `message ${n} of the cap run answered ${r.status}: ${await r.text()}`)
    await waitFor(() => items(sB, 'agent').length >= n, T, `reply ${n} of the cap run`)
  }
  r = await v.post(SITE, B, 'message 31', '10.2.0.31')
  const capBody = await r.json()
  assert(r.status === 429 && capBody.error === CAP_COPY, `the 31st message answered ${r.status} ${JSON.stringify(capBody)}`)
  assert(typeof capBody.until === 'number' && capBody.until > Date.now(), 'the cap answer has no time it frees up')
  assert(r.headers.get('access-control-allow-origin') === SITE, 'the cap answer has no CORS header, so the widget could not read it')
  sB.close()
  ok(`the ${DAILY_MESSAGES} messages of one visitor ran; the 31st answers 429 with the cap copy and an until time`)

  // 6. the widget, for real, on a test page: bubble, input, reply
  site = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(`<!doctype html><html><body style="font-family:sans-serif"><h1>Acme test site</h1>${embed.scriptTag}</body></html>`)
  })
  await new Promise((resolve, reject) => (site.once('error', reject), site.listen(sitePort, '127.0.0.1', resolve)))
  await replyWith('widget-answer')
  visitorPage = await h.browser.newPage({ viewport: { width: 1000, height: 800 } })
  const pageErrors = []
  visitorPage.on('console', (m) => m.type() === 'error' && pageErrors.push(m.text()))
  visitorPage.on('pageerror', (e) => pageErrors.push(String(e)))
  await visitorPage.goto(`${SITE}/`)
  // The widget draws in a closed shadow root: wait for its host, then click the bubble (bottom right) and type.
  await visitorPage.waitForFunction(() => document.body.lastElementChild?.tagName !== 'SCRIPT' && document.body.children.length > 2, null, {
    timeout: T
  })
  await sleep(1200) // config + first history
  await visitorPage.mouse.click(1000 - 50, 800 - 50)
  await sleep(700)
  await visitorPage.keyboard.type('Does the widget work?')
  await visitorPage.keyboard.press('Enter')
  const widgetId = await visitorPage.evaluate(() => localStorage.getItem('zumibot-embed-visitor'))
  assert(widgetId && /^[A-Za-z0-9_-]{22}$/.test(widgetId), `the widget kept no visitor id: ${widgetId}`)
  await waitFor(
    async () => {
      const got = await v.history(SITE, widgetId)
      return (
        got.some((i) => i.role === 'visitor' && i.text === 'Does the widget work?') &&
        got.some((i) => i.role === 'agent' && i.text.includes('widget-answer'))
      )
    },
    T,
    "the widget visitor's message and the agent reply in their history"
  )
  assert(pageErrors.length === 0, `the test page logged errors:\n${pageErrors.join('\n')}`)
  assert(
    (await rpc(page, 'chats:list')).some((c) => c.embed?.visitorId === widgetId),
    'the owner has no chat for the widget visitor'
  )
  await visitorPage.close()
  visitorPage = null
  ok('the widget loads on a test page, its bubble opens, a typed message runs a turn and the reply is in the visitor history')

  // 7. nothing unexpected, and no log line holds a full key or visitor id
  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  const logged = h.output.join('')
  for (const secret of [key, A, B, widgetId])
    assert(!logged.includes(secret), `the server log holds a full key or visitor id (${secret.slice(0, 4)}...)`)
  ok('no unexpected console or server errors, and no log line holds a full key or visitor id')

  // 8. a Local-mode server serves no embed route at all
  site.close()
  site = null
  await stopHarness(h)
  h = null
  local = await launch({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_EMBED_HTTP: '1' } })
  const lbase = local.origin
  for (const [path, init] of [
    ['/embed.js', {}],
    [`/api/embed/config?k=${key}`, { headers: { Origin: SITE } }],
    [`/api/embed/history?k=${key}&visitorId=${A}`, { headers: { Origin: SITE } }],
    [
      `/api/embed/messages?k=${key}`,
      {
        method: 'POST',
        headers: { Origin: SITE, 'Content-Type': 'application/json' },
        body: JSON.stringify({ k: key, visitorId: A, text: 'hi', clientId: 'x' })
      }
    ]
  ]) {
    const lr = await fetch(`${lbase}${path}`, init)
    assert(lr.status === 404, `Local mode answered ${path.split('?')[0]} with ${lr.status}`)
    assert((await lr.text()).includes('Not found'), `Local mode's ${path.split('?')[0]} answer is not the embed 404`)
  }
  const lstatus = await rpc(local.page, 'embeds:status')
  assert(lstatus.mode === 'local', `the Local server says mode ${lstatus.mode}`)
  const refused = await rpc(local.page, 'embeds:save', null, {
    name: 'nope',
    agent: AGENT,
    folder,
    origins: ['https://example.com'],
    enabled: true,
    dailyCapUsd: 5
  }).then(
    () => null,
    (e) => e.message
  )
  assert(refused !== null && /Needs a VPS or Tailscale-served server/.test(refused), `Local mode's save said: ${refused}`)
  const lbad = unexpectedErrors(local.errors, [])
  assert(lbad.length === 0, `unexpected Local-mode errors:\n${lbad.join('\n')}`)
  ok('on a Local-mode server /embed.js and /api/embed/* are 404 and embeds:save says it needs a VPS')
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void cleanup().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

// Once, whoever asks first (the timeout or the end of main): a second call gets the same run, never a second teardown.
let cleaning = null
function cleanup() {
  cleaning ??= (async () => {
    site?.close()
    await visitorPage?.close().catch(() => {})
    // A start still in flight finishes first, so its server and browser are stopped too.
    for (const r of await Promise.allSettled(harnesses)) if (r.status === 'fulfilled') await stopHarness(r.value)
    h = local = null
    for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
  })()
  return cleaning
}

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await cleanup()
}
console.log(failed ? 'e2e:embed FAILED' : 'e2e:embed passed')
process.exit(failed ? 1 : 0)
