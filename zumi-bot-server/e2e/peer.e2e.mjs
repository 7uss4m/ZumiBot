// End-to-end check of peer asks (docs/architecture/peer-asks.md): two built servers in VPS mode on two loopback ports, each with
// the FAKE claude (backend/tests/fixtures/fake-claude.mjs), so no real CLI call is made and no login or quota is used.
// Usage: npm run e2e:peer (builds first)
//
// Server A has the asking agent, server B the owner agent `helper`. Both run with ZUMIBOT_TEST_PEER_HTTP=1, the dev hook that lets
// the peer client reach a loopback http address (a real pairing needs https; the hook is ignored under NODE_ENV=production).
// The asks are real: A's script has an #MCP_CALL line, so A's fake starts the zumibot_agents bridge from the --mcp-config the server
// passed and calls `ask` with `@helper@b`; A's server calls B's /api/peer/ routes over loopback, and B runs `helper` in its own
// fake, which reads its own script, <FAKE_STDOUT_DIR>/helper.jsonl.
//
// Steps:
//  1. B makes a pair code (peers:invite, a server of the user's own) and A pairs with it (peers:add); the code works once.
//  2. A's agent asks @helper@b and B's reply comes back to A's ask card.
//  3. B marks A as not its own and holds replies: the Send reply card appears on B, the asker's card waits, Send releases the
//     reply; a second ask is Declined and A gets the fixed sentence.
//  4. Stop in A's chat stops B's turn.
//  5. B removes the inbound peer: A's next ask is refused, A's peer reads revoked; the peer routes answer 401 with one body.
//
// Hard rules enforced here:
//  - nothing in ~/.claude, the real data dir or the real vault is touched: the harness gives each server a throwaway HOME, agents
//    dir, data dir and vault key file;
//  - only the mkdtemp dirs created here (plus the harness's own temp roots) are ever deleted, in `finally`;
//  - both servers and both Chromes are stopped in `finally`; overall timeout 5 min.
//
// DOM hooks relied on (data-testid): new-chat-agent, new-chat-agent-option (+ data-agent-name), new-chat-folder,
//   new-chat-choose-folder, composer-input, send-button (data-tip "Stop" while a turn runs), ask-card (+ data-status), ask-status,
//   ask-reply-toggle, ask-reply, ask-open-peer, ask-server, agent-row (+ data-agent-name), peer-reply-card (+ data-state),
//   peer-reply-send, peer-reply-decline.
// Stored state read: <dataDir>/chats.json, <dataDir>/chats/<id>.json, <dataDir>/peers.json.

import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-claude.mjs', import.meta.url))
const ASKER = 'e2e-peer-asker'
const OWNER = 'helper'
const LABEL = 'b' // what A calls B
const HANDLE = `@${OWNER}@${LABEL}`
const PREFIX = 'zumibot-e2e-peer-'
const OVERALL_TIMEOUT = 5 * 60_000
const T = 15_000
const ASK_TOOL = 'mcp__zumibot_agents__ask'
// Verbatim from backend/src/core/asks/askPrompt.ts (REFUSAL.peerDeclined, REFUSAL.peerRefused).
const DECLINED = `The owner of the server ${LABEL} declined to send the reply.`
const REFUSED = `The server ${LABEL} refused this ask. Its owner has not shared that agent with you.`

const t0 = Date.now()
const ok = (m) => console.log(`PASS ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const made = [] // every mkdtemp dir made here
const servers = [] // every server started here, for `finally`

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

async function stopAll() {
  const all = servers.splice(0)
  await Promise.all(
    all.map(async (h) => {
      const pid = h.server.pid
      await Promise.race([h.stop().catch(() => {}), sleep(30_000)])
      try {
        process.kill(pid, 0)
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    })
  )
}

// ---------- the fake claude's scripts ----------
const line = (o) => JSON.stringify(o)
const init = (sid) => line({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-haiku-5-5', permissionMode: 'default' })
const say = (sid, text) =>
  line({
    type: 'assistant',
    message: {
      model: 'claude-haiku-5-5',
      id: `msg_${randomUUID()}`,
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text }],
      stop_reason: null,
      usage: { input_tokens: 2, output_tokens: 2 }
    },
    parent_tool_use_id: null,
    session_id: sid,
    uuid: randomUUID()
  })
const result = (sid, text) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, uuid: randomUUID() })
// An ask as the manual-mode CLI makes it: tool_use, a can_use_tool request (req-<id>) it waits on, the call, the result.
const askCall = (agent, message, id) =>
  `#MCP_CALL ${line({ server: 'zumibot_agents', tool: 'ask', args: { agent, message }, id, permission: `req-${id}` })}`
const SID_A = '0a1b2c3d-4e5f-4a60-8172-93a4b5c6d7e8'
const SID_B = '1b2c3d4e-5f60-4b71-8283-a4b5c6d7e8f9'

const agentFile = (name, description) => `---\nname: ${name}\ndescription: ${description}\nmodel: haiku\n---\nYou are a test agent.\n`

/** One server under test: its harness, its fake's script dir and the helpers that read its stored state. */
async function boot(name, agentName, description, extraEnv = {}) {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}${name}-${n}-`))), made.at(-1))
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const scripts = await mk('scripts')
  const logs = await mk('logs')
  await writeFile(join(agentsDir, `${agentName}.md`), agentFile(agentName, description))
  const invocations = join(logs, 'invocations.jsonl')
  const mcpResults = join(logs, 'mcp-results.jsonl')
  const h = await start({
    mode: 'vps',
    fake: FAKE,
    dataDir,
    agentsDir,
    env: {
      ZUMIBOT_TEST_PEER_HTTP: '1',
      FAKE_STDOUT_DIR: scripts,
      FAKE_INVOCATIONS_OUT: invocations,
      FAKE_MCP_RESULTS_OUT: mcpResults,
      ...extraEnv
    }
  })
  servers.push(h)
  const page = h.page
  // One raw RPC over a fresh /ws socket from the page, so the auth cookie rides along.
  const rpc = (method, ...args) =>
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
  const jsonl = async (file) =>
    (await readFile(file, 'utf8').catch(() => ''))
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l))
  const s = {
    name,
    h,
    page,
    dataDir,
    rpc,
    script: (agent, ...lines) => writeFile(join(scripts, `${agent}.jsonl`), lines.flat().join('\n') + '\n'),
    chats: async () => (await readFile(join(dataDir, 'chats.json'), 'utf8').then(JSON.parse)).chats,
    items: async (id) => readFile(join(dataDir, 'chats', `${id}.json`), 'utf8').then(JSON.parse, () => []),
    meta: async (id) => (await s.chats()).find((c) => c.id === id),
    peersFile: async () => JSON.parse(await readFile(join(dataDir, 'peers.json'), 'utf8')),
    invocations: async () => (await jsonl(invocations)).map((r) => r.args),
    mcpResults: () => jsonl(mcpResults)
  }
  return s
}

const argOf = (args, flag) => args[args.indexOf(flag) + 1]
const composer = (page) => page.locator(tid('composer-input'))
const cards = (page) => page.locator(tid('ask-card'))
const statusOf = (card) => card.getAttribute('data-status').catch(() => null)
const textOf = async (loc) => ((await loc.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim()

async function pickFolder(page, dir) {
  await page.click(tid('new-chat-folder'))
  await page.click(tid('new-chat-choose-folder'))
  await waitFor(async () => (await page.locator(tid('new-chat-folder')).getAttribute('data-tip')) === dir, T, 'the folder to be set')
}

async function openedChat(page, not = []) {
  let id = null
  await waitFor(
    async () => {
      const m = /\/chat\/([^/?#]+)$/.exec(new URL(page.url()).pathname)
      id = m ? decodeURIComponent(m[1]) : null
      return id !== null && !not.includes(id)
    },
    T,
    'a new chat to open'
  )
  return id
}

async function typeAndSend(page, message) {
  await composer(page).click()
  await page.keyboard.type(message)
  await page.click(tid('send-button'))
}

async function idle(s, ids, what) {
  await waitFor(
    async () => {
      for (const id of ids) {
        const m = await s.meta(id)
        if (!m || m.inFlight) return false
      }
      return true
    },
    T,
    what
  )
}

/** The ask card at `index` reads `status`. */
async function cardIs(page, index, status) {
  const card = cards(page).nth(index)
  await waitFor(
    async () => (await statusOf(card)) === status,
    T,
    `ask card ${index + 1} to read "${status}" (it reads ${JSON.stringify(await statusOf(card))})`
  )
  return card
}

/** The chats B made for peers, oldest first. */
const peerChats = async (b) => (await b.chats()).filter((c) => c.asked?.peer)

async function main() {
  const folder = await (async () => (made.push(await mkdtemp(join(tmpdir(), `${PREFIX}folder-`))), made.at(-1)))()
  const [a, b] = await Promise.all([
    boot('a', ASKER, 'Asks the helper on the other server.', { ZUMIBOT_TEST_PICK_FOLDER: folder }),
    boot('b', OWNER, 'Looks things up on the other server.')
  ])
  assert(a.h.origin !== b.h.origin, 'the two servers share an origin')

  // ---- 1. pair: B makes a code, A uses it ----
  const invite = await b.rpc('peers:invite', { agents: [OWNER], auto: false, mine: true })
  assert(
    typeof invite.code === 'string' && invite.code.startsWith(`${b.h.origin}#`),
    `the pair code is ${JSON.stringify(invite.code).slice(0, 40)}`
  )
  const secret = invite.code.split('#')[1]
  const paired = await a.rpc('peers:add', invite.code, LABEL, true)
  assert(paired.ok === true, `A could not pair: ${JSON.stringify(paired)}`)
  const again = await a.rpc('peers:add', invite.code, 'b2', true)
  assert(typeof again.error === 'string', 'a pair code worked twice')
  const aView = await a.rpc('peers:list')
  const bView = await b.rpc('peers:list')
  assert(
    aView.outbound.length === 1 && aView.outbound[0].label === LABEL && aView.outbound[0].url === b.h.origin,
    `A's outbound is ${JSON.stringify(aView.outbound)}`
  )
  await waitFor(async () => (await a.rpc('peers:list')).outbound[0].agents.some((x) => x.name === OWNER), T, `B's agent in A's list`)
  assert(bView.ownerAllowed === true && bView.inbound.length === 1, `B's inbound is ${JSON.stringify(bView.inbound)}`)
  const inbound = bView.inbound[0]
  assert(
    inbound.mine === true && inbound.sendWithoutOk === true && inbound.agents.join() === OWNER,
    `B's inbound peer is ${JSON.stringify(inbound)}`
  )
  for (const [s, file] of [
    [a, 'A'],
    [b, 'B']
  ]) {
    const mode = (await stat(join(s.dataDir, 'peers.json'))).mode & 0o777
    assert(mode === 0o600, `${file}'s peers.json has mode ${mode.toString(8)}`)
  }
  const aFile = await a.peersFile()
  assert(typeof aFile.outbound[0].sealed === 'string' && !('token' in aFile.outbound[0]), "A's peers.json holds the token in the clear")
  assert(!JSON.stringify(await b.peersFile()).includes(secret), "B's peers.json holds the pair code's secret")
  ok(
    `1 B's code paired A (label "${LABEL}", ${aView.outbound[0].url}); a second use was refused; both peers.json are 0600 with the token sealed`
  )

  // ---- 2. A's agent asks @helper@b; the reply comes back ----
  const MSG1 = 'Check the weather on your side'
  const REPLY1 = 'It is sunny on B'
  await a.script(ASKER, init(SID_A), askCall(HANDLE, MSG1, 'toolu_peer1'), say(SID_A, 'Done 1'), result(SID_A, 'Done 1'))
  await b.script(OWNER, init(SID_B), say(SID_B, REPLY1), result(SID_B, REPLY1))
  const pageA = a.page
  await pageA.locator(tid('new-chat-agent')).waitFor({ timeout: 30_000 })
  await pageA.click(tid('new-chat-agent'))
  await pageA.click(`${tid('new-chat-agent-option')}[data-agent-name="${ASKER}"]`)
  await pickFolder(pageA, folder)
  await typeAndSend(pageA, 'Please ask the helper on b')
  const aChat1 = await openedChat(pageA)
  const card1 = await cardIs(pageA, 0, 'done')
  assert(
    (await textOf(card1.locator(tid('ask-server')))) === LABEL,
    `the card's server chip reads ${await textOf(card1.locator(tid('ask-server')))}`
  )
  await card1.locator(tid('ask-reply-toggle')).click()
  await waitFor(async () => (await textOf(card1.locator(tid('ask-reply')))).includes(REPLY1), T, "B's reply in the card")
  const [tool1] = (await a.items(aChat1)).filter((i) => i.type === 'tool' && i.name === ASK_TOOL)
  assert(tool1 && !tool1.isError && tool1.result?.includes(REPLY1), `A's tool result is ${JSON.stringify(tool1)}`)
  const [bChat1] = await peerChats(b)
  assert(
    bChat1 && bChat1.agentName === OWNER && bChat1.asked.peer.mine === true && bChat1.asked.by === ASKER,
    `B's peer chat is ${JSON.stringify(bChat1?.asked)}`
  )
  assert(bChat1.cwd.startsWith(join(b.dataDir, 'peer-chats')), `B's chat runs in ${bChat1.cwd}, not in its scratch folder`)
  const bUsers = (await b.items(bChat1.id)).filter((i) => i.type === 'user')
  assert(bUsers.length === 1 && bUsers[0].text === MSG1 && bUsers[0].from === ASKER, `B's chat holds ${JSON.stringify(bUsers)}`)
  const aRun = (await a.invocations()).find((args) => argOf(args, '--agent') === ASKER)
  const aSystem = argOf(aRun, '--append-system-prompt') ?? ''
  assert(aSystem.includes(`${OWNER}@${LABEL}`), "the roster in A's prompt does not list the peer agent")
  ok(
    `2 A's ask to ${HANDLE} ran helper on B (scratch folder, one message from ${ASKER}) and the reply came back to A's card and tool result`
  )

  // ---- 3. B marks A as not its own and holds replies: the card appears, Send releases it, Decline is a fixed sentence ----
  const upd = await b.rpc('peers:updateInbound', inbound.id, { mine: false, sendWithoutOk: false })
  assert(upd.inbound[0].mine === false && upd.inbound[0].sendWithoutOk === false, `B's peer reads ${JSON.stringify(upd.inbound[0])}`)
  const MSG2 = 'What is the capital of the moon'
  const REPLY2 = 'There is none'
  await a.script(ASKER, init(SID_A), askCall(HANDLE, MSG2, 'toolu_peer2'), say(SID_A, 'Done 2'), result(SID_A, 'Done 2'))
  await b.script(OWNER, init(SID_B), say(SID_B, REPLY2), result(SID_B, REPLY2))
  // A new chat of A: its own chatKey, so B makes a second chat (the first one's source chat id was shared, this one's is not).
  await pageA.locator(`${tid('agent-row')}[data-agent-name="${ASKER}"]`).click()
  await pickFolder(pageA, folder)
  await typeAndSend(pageA, 'Ask the helper once more')
  const aChat2 = await openedChat(pageA, [aChat1])
  let bChat2 = null
  await waitFor(async () => (bChat2 = (await peerChats(b)).find((c) => c.id !== bChat1.id) ?? null) !== null, T, "B's second peer chat")
  assert(
    bChat2.asked.peer.mine === false && bChat2.asked.from === '' && bChat2.asked.fromTitle === '',
    `B's chat names the asker's chat: ${JSON.stringify(bChat2.asked)}`
  )
  assert(
    bChat2.title.startsWith(`@${ASKER}@`) && bChat2.title.includes(MSG2.slice(0, 20)),
    `B's chat is titled ${JSON.stringify(bChat2.title)}`
  )
  const held = async () => (await b.items(bChat2.id)).find((i) => i.type === 'peerReply')
  await waitFor(async () => (await held())?.state === 'pending', T, 'the held reply item on B')
  assert((await held()).text === REPLY2, `the held text is ${JSON.stringify(await held())}`)
  const card2 = await cardIs(pageA, 0, 'waiting')
  assert(
    ((await textOf(card2.locator(tid('ask-status')))) ?? '').includes(`Waiting for you on ${LABEL}`),
    `A's card reads ${await textOf(card2.locator(tid('ask-status')))}`
  )
  // A's own switch for B is "mine", so a running card links to B's chat (the link needs the live push, so it is gone once the ask ends).
  await waitFor(async () => (await card2.locator(tid('ask-open-peer')).count()) === 1, T, 'the "Open on b" link on the running card')
  assert(
    (await card2.locator(tid('ask-open-peer')).getAttribute('href')) === `${b.h.origin}/chat/${bChat2.id}`,
    'the "Open on b" link points elsewhere'
  )
  assert((await card2.locator(tid('ask-reply-toggle')).count()) === 0, "A's card shows a reply before B's owner sent it")
  const pageB = b.page
  await pageB.goto(`${b.h.origin}/chat/${bChat2.id}`)
  const heldCard = pageB.locator(`${tid('peer-reply-card')}[data-state="pending"]`)
  await heldCard.waitFor({ timeout: T })
  assert(
    (await textOf(heldCard)).includes(`Send reply to`) && (await textOf(heldCard)).includes(REPLY2),
    `B's card reads ${await textOf(heldCard)}`
  )
  await heldCard.locator(tid('peer-reply-send')).click()
  await cardIs(pageA, 0, 'done')
  await waitFor(async () => (await held())?.state === 'sent', T, 'the held reply to read sent')
  const [tool2] = (await a.items(aChat2)).filter((i) => i.type === 'tool' && i.name === ASK_TOOL)
  assert(tool2 && !tool2.isError && tool2.result?.includes(REPLY2), `A's tool result after Send is ${JSON.stringify(tool2)}`)
  ok(
    `3a a not-mine peer's reply was held: "Send reply to" card on B, A's card waited ("Waiting for you on ${LABEL}"), Send released it to A`
  )

  // The same chat, a second ask: Decline.
  const MSG3 = 'And the capital of Mars?'
  await a.script(ASKER, init(SID_A), askCall(HANDLE, MSG3, 'toolu_peer3'), say(SID_A, 'Done 3'), result(SID_A, 'Done 3'))
  await b.script(OWNER, init(SID_B), say(SID_B, 'Olympus'), result(SID_B, 'Olympus'))
  await typeAndSend(pageA, 'Ask about Mars')
  await waitFor(
    async () => (await b.items(bChat2.id)).filter((i) => i.type === 'peerReply' && i.state === 'pending').length === 1,
    T,
    'the second held reply'
  )
  await cardIs(pageA, 1, 'waiting')
  const heldCard2 = pageB.locator(`${tid('peer-reply-card')}[data-state="pending"]`)
  await heldCard2.waitFor({ timeout: T })
  await heldCard2.locator(tid('peer-reply-decline')).click()
  await cardIs(pageA, 1, 'failed')
  const tool3 = (await a.items(aChat2)).filter((i) => i.type === 'tool' && i.name === ASK_TOOL)[1]
  assert(tool3?.isError === true && tool3.result === DECLINED, `A's tool result after Decline is ${JSON.stringify(tool3)}`)
  assert(
    (await b.items(bChat2.id)).filter((i) => i.type === 'peerReply').at(-1).state === 'declined',
    'the declined card is not recorded as declined'
  )
  ok(`3b Decline ended A's ask with "${DECLINED}"`)

  // ---- 4. Stop in A's chat stops B ----
  const never = join(folder, 'never-created')
  await a.script(
    ASKER,
    init(SID_A),
    askCall(HANDLE, 'Think for a long time', 'toolu_peer4'),
    say(SID_A, 'Never shown'),
    result(SID_A, 'Never shown')
  )
  await b.script(OWNER, init(SID_B), `#WAIT_FILE ${never}`, say(SID_B, 'Never said'), result(SID_B, 'Never said'))
  await typeAndSend(pageA, 'Ask it to think')
  await cardIs(pageA, 2, 'working')
  await waitFor(async () => (await b.meta(bChat2.id))?.inFlight === true, T, "B's turn to run")
  const stopButton = pageA.locator(tid('send-button'))
  await waitFor(async () => (await stopButton.getAttribute('data-tip')) === 'Stop', T, 'the Stop button')
  await stopButton.click()
  await idle(a, [aChat2], "A's chat to stop")
  await idle(b, [bChat2.id], "B's chat to stop")
  await cardIs(pageA, 2, 'stopped')
  const bLast = (await b.items(bChat2.id)).at(-1)
  assert(bLast?.type === 'notice' && bLast.kind === 'stopped', `B's chat ends with ${JSON.stringify(bLast)}`)
  assert(!(await pageA.locator(tid('agent-message'), { hasText: 'Never shown' }).count()), 'A went on after Stop')
  ok("4 Stop in A's chat stopped B's turn: B's chat ends \"Stopped.\", A's card reads stopped, neither runs")

  // ---- 5. B removes the inbound peer: A's next ask is refused ----
  const gone = await b.rpc('peers:removeInbound', inbound.id)
  assert(gone.inbound.length === 0, `B still lists ${JSON.stringify(gone.inbound)}`)
  await a.script(ASKER, init(SID_A), askCall(HANDLE, 'Are you there?', 'toolu_peer5'), say(SID_A, 'Refused'), result(SID_A, 'Refused'))
  const runsBefore = (await peerChats(b)).length
  await typeAndSend(pageA, 'Ask once more')
  await cardIs(pageA, 3, 'failed')
  const tool5 = (await a.items(aChat2)).filter((i) => i.type === 'tool' && i.name === ASK_TOOL)[3]
  assert(tool5?.isError === true && tool5.result === REFUSED, `A's tool result after the removal is ${JSON.stringify(tool5)}`)
  await waitFor(async () => (await a.rpc('peers:list')).outbound[0].state === 'revoked', T, "A's peer to read revoked")
  assert((await peerChats(b)).length === runsBefore, 'B made a chat for a revoked peer')
  // Failed calls count against the IP (the refused asks above did too), so a 429 with Retry-After is waited out, never read as a pass.
  const peerFetch = async (path, headers = {}) => {
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${b.h.origin}${path}`, { headers })
      if (r.status !== 429) return { status: r.status, body: await r.text() }
      await sleep((Number(r.headers.get('retry-after')) || 1) * 1000 + 200)
    }
    throw new Error(`ASSERT FAILED: ${path} stayed at 429`)
  }
  const bearer = { Authorization: `Bearer ${'A'.repeat(43)}` }
  const noToken = await peerFetch('/api/peer/agents?v=1')
  const badToken = await peerFetch('/api/peer/agents?v=1', bearer)
  assert(
    noToken.status === 401 && badToken.status === 401 && noToken.body === badToken.body && noToken.body === '{"error":"Unauthorized"}',
    `peer routes answer ${noToken.status} ${noToken.body} / ${badToken.status} ${badToken.body}`
  )
  // The peer API reaches nothing else: it has no chats route.
  const chatsRoute = await peerFetch('/api/peer/chats', bearer)
  assert(chatsRoute.status === 401 || chatsRoute.status === 404, `/api/peer/chats answers ${chatsRoute.status}`)
  ok(`5 B removed the inbound peer: A's ask got "${REFUSED}", A's peer reads revoked, the peer routes answer 401 with one body`)

  // ---- no secret in any log, no stray errors ----
  for (const s of [a, b]) {
    const out = s.h.output.join('')
    assert(!out.includes(secret), `${s.name}'s output holds the pair code's secret`)
    const bad = unexpectedErrors(s.h.errors, [/Failed to load resource: the server responded with a status of 40[14]/])
    assert(bad.length === 0, `${s.name}: unexpected errors: ${bad.join(' | ')}`)
  }
  ok("no pair secret in either server's output, no console or server errors")
}

const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stopAll().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
} finally {
  await stopAll()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:peer FAILED' : 'e2e:peer passed')
process.exit(failed ? 1 : 0)
