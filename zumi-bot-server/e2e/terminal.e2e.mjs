// End-to-end check of the terminals in the built server with a REAL pty (node-pty from backend/dist/node_modules), over /ws
// directly: no browser, no claude (a chat is made but never sent a message), so no login or quota is used.
// Usage: npm run e2e:terminal   (builds the server first; needs a node-pty binary for this machine, on Linux `npm rebuild node-pty`)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the server gets a throwaway HOME, agents dir, data dir and vault key file;
//  - only the mkdtemp dirs made here are ever deleted, in `finally`;
//  - the server (and with it every shell) started here is stopped in `finally`; overall timeout 2 min.
// Checks: open -> printf -> output; the shell starts in the chat's folder; resize -> `tput cols`; a second connection that
// attaches gets a snapshot holding the earlier output, then sees live output and can type; chats:archive ends the shell (the
// `terminal:changed` event, an empty list, and the shell process itself gone); no terminal text reached the server's log.
// Stored state read: none. Wire read: the `terminal:*` RPCs and the `terminal:output` / `terminal:changed` events.

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { SERVER, freePort } from './harness.mjs'

const PTY = fileURLToPath(new URL('../backend/dist/node_modules/node-pty', import.meta.url))
const AGENT = 'e2e-terminal-agent'
const OVERALL_TIMEOUT = 2 * 60_000
const T = 15_000

const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let root = null
let child = null
const sockets = []

/** One raw /ws connection: RPC calls by id, plus every event it receives. */
function connect(port, secret) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    // The upgrade must carry the server's own origin, or it is closed at once.
    headers: { cookie: `cb_local=${secret}`, origin: `http://127.0.0.1:${port}` }
  })
  sockets.push(ws)
  const events = []
  const waiting = new Map()
  let n = 0
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    if ('event' in m) events.push(m)
    else waiting.get(m.id)?.(m)
  })
  const c = {
    ws,
    events,
    call: (method, ...args) =>
      new Promise((resolve, reject) => {
        const id = ++n
        const timer = setTimeout(() => reject(new Error(`ASSERT FAILED: ${method} did not answer in ${T} ms`)), T)
        waiting.set(id, (m) => {
          clearTimeout(timer)
          if (m.ok) resolve(m.value)
          else reject(new Error(`${method}: ${m.error}`))
        })
        ws.send(JSON.stringify({ id, method, args }))
      }),
    /** Everything `terminal:output` carried for a terminal on this connection so far. */
    output: (id) =>
      events
        .filter((e) => e.event === 'terminal:output' && e.payload.id === id)
        .map((e) => e.payload.data)
        .join(''),
    async waitOutput(id, text, what) {
      const end = Date.now() + T
      while (Date.now() < end) {
        if (c.output(id).includes(text)) return
        await sleep(50)
      }
      throw new Error(
        `ASSERT FAILED: timed out waiting for ${what} (${JSON.stringify(text)}); got ${JSON.stringify(c.output(id).slice(-300))}`
      )
    },
    async waitEvent(name, pred, what) {
      const end = Date.now() + T
      while (Date.now() < end) {
        const hit = events.find((e) => e.event === name && pred(e.payload))
        if (hit) return hit.payload
        await sleep(50)
      }
      throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
    }
  }
  return new Promise((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () => resolve(c))
  })
}

async function stopServer() {
  const p = child
  child = null
  if (!p || p.exitCode !== null || p.signalCode !== null) return
  const exited = new Promise((r) => p.once('exit', r))
  p.kill('SIGTERM')
  await Promise.race([exited, sleep(12_000)])
  if (p.exitCode === null && p.signalCode === null) p.kill('SIGKILL')
}

async function main() {
  if (!existsSync(SERVER)) throw new Error(`${SERVER} is missing. Run 'npm run build:server' first.`)
  if (!existsSync(PTY)) throw new Error(`${PTY} is missing. Run 'npm run build:server' first (on Linux after 'npm rebuild node-pty').`)
  root = await mkdtemp(join(tmpdir(), 'zumibot-e2e-terminal-'))
  const dataDir = join(root, 'data')
  const agentsDir = join(root, 'agents')
  const home = join(root, 'home')
  const folder = await realpath(await mkdir(join(root, 'project'), { recursive: true }).then(() => join(root, 'project')))
  for (const d of [dataDir, agentsDir, home]) await mkdir(d, { recursive: true })
  await writeFile(
    join(agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Terminal e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )

  const port = await freePort()
  const secret = randomBytes(24).toString('hex')
  // The developer's own ZUMIBOT_* variables (a stray hook, a secret) stay out, as in the harness.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ZUMIBOT_'))),
    HOME: home,
    // The shell the test types into is bash whatever the developer's login shell is (fish or zsh would change the prompt and quoting).
    SHELL: '/bin/bash',
    NODE_ENV: 'test',
    ZUMIBOT_MODE: 'local',
    ZUMIBOT_DATA_DIR: dataDir,
    ZUMIBOT_AGENTS_DIR: agentsDir,
    ZUMIBOT_PORT: String(port),
    ZUMIBOT_LOCAL_SECRET: secret,
    ZUMIBOT_VAULT_KEY_FILE: join(root, 'vault-key', 'vault.key')
  }
  const log = []
  await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    child = p
    let buf = ''
    const timer = setTimeout(() => reject(new Error('server did not print LISTENING in 20 s')), 20_000)
    const take = (d) => {
      log.push(String(d))
      buf += d
      if (new RegExp(`LISTENING ${port}\\b`).test(buf)) {
        clearTimeout(timer)
        resolve()
      }
    }
    p.stdout.on('data', take)
    p.stderr.on('data', take)
    p.once('error', reject)
    p.once('exit', (code, sig) => reject(new Error(`server exited early (${code ?? sig}): ${log.join('').slice(-400)}`)))
  })

  const a = await connect(port, secret)
  const av = await a.call('terminal:availability')
  assert(av.available && av.enabled, `terminals are not available: ${JSON.stringify(av)}`)
  const chatId = (await a.call('chats:create', AGENT, folder)).id
  ok(`server on ${port}, terminals available, chat ${chatId} in ${folder}`)

  // 1. open, then a command whose result differs from its own echo: the marker only exists in the output
  const opened = await a.call('terminal:open', chatId, 80, 24)
  const id = opened.info.id
  assert(/^t_[0-9a-f]{10}$/.test(id) && opened.info.state === 'running', `bad record ${JSON.stringify(opened.info)}`)
  assert(opened.info.cwd === folder, `the shell's cwd is ${opened.info.cwd}, not the chat's folder`)
  await a.call('terminal:input', id, "printf 'e2e-%s-done\\n' ping\r")
  await a.waitOutput(id, 'e2e-ping-done', 'the printf output')
  ok('open, type a printf, its output arrives as terminal:output')

  // 2. the shell really sits in the chat's folder, and its pid is known for the end check
  await a.call('terminal:input', id, 'echo "cwd=$(pwd -P)" "pid=$$"\r')
  await a.waitOutput(id, `cwd=${folder} pid=`, 'the cwd line')
  const pid = Number(/pid=(\d+)/.exec(a.output(id).split(`cwd=${folder} `).at(-1) ?? '')?.[1])
  assert(Number.isInteger(pid) && pid > 1, 'no shell pid in the output')
  ok(`the shell runs in the chat's folder (pid ${pid})`)

  // 3. resize reaches the program on the pty
  await a.call('terminal:resize', id, 120, 40)
  await a.call('terminal:input', id, 'echo "cols=$(tput cols) lines=$(tput lines)"\r')
  await a.waitOutput(id, 'cols=120 lines=40', 'tput cols after the resize')
  assert((await a.call('terminal:list', chatId))[0]?.cols === 120, 'the record did not take the new size')
  ok('terminal:resize 120x40 -> tput cols prints 120, lines 40')

  // 4. a second connection attaches: the snapshot holds the earlier output, then it sees live output and can type
  const b = await connect(port, secret)
  const attached = await b.call('terminal:attach', id)
  assert(attached.info.id === id && attached.info.state === 'running', 'attach returned another record')
  assert(
    attached.snapshot.includes('e2e-ping-done') && attached.snapshot.includes('cols=120 lines=40'),
    `the snapshot lacks the earlier output: ${JSON.stringify(attached.snapshot.slice(-200))}`
  )
  await b.call('terminal:input', id, 'echo "two=$((20+22))"\r')
  await b.waitOutput(id, 'two=42', "the second connection's live output")
  await a.waitOutput(id, 'two=42', 'the first connection seeing the second one type')
  ok('a second connection attaches: snapshot has the earlier output, live output reaches both')

  // 5. archiving the chat ends the shell: the event, an empty list, and the process itself
  await a.call('chats:archive', chatId, true)
  for (const [name, c] of [
    ['first', a],
    ['second', b]
  ]) {
    const info = await c.waitEvent(
      'terminal:changed',
      (p) => p.info.id === id && p.info.state === 'ended',
      `${name} connection's terminal:changed (ended)`
    )
    assert(info.info.endedBy === 'archive', `ended by ${info.info.endedBy}, not archive`)
  }
  assert((await a.call('terminal:list', chatId)).length === 0, 'the ended shell is still listed after the archive')
  const gone = async () => {
    try {
      process.kill(pid, 0)
      return false
    } catch (e) {
      return e.code === 'ESRCH'
    }
  }
  const end = Date.now() + T
  while (Date.now() < end && !(await gone())) await sleep(100)
  assert(await gone(), `the shell (pid ${pid}) is still running after the archive`)
  ok('chats:archive ends the shell: terminal:changed endedBy archive on both connections, list empty, process gone')

  // 6. nothing a terminal printed reached the server's log
  const logged = log.join('')
  assert(!logged.includes('e2e-ping-done') && !logged.includes('two=42'), 'terminal output reached the server log')
  ok('no terminal output in the server log')
}

const overall = setTimeout(() => {
  console.error('FAILED: overall timeout')
  process.exit(1)
}, OVERALL_TIMEOUT)
overall.unref()

let failed = false
try {
  await main()
} catch (e) {
  failed = true
  console.error(`FAILED: ${e instanceof Error ? e.message : e}`)
} finally {
  for (const ws of sockets) ws.terminate()
  await stopServer()
  if (root) await rm(root, { recursive: true, force: true })
}
console.log(failed ? 'e2e:terminal FAILED' : 'e2e:terminal PASSED')
process.exit(failed ? 1 : 0)
