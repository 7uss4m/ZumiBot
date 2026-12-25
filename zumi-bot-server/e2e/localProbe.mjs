// Real CLI gate for local Messages API servers, through ZumiBot's own relay (`--direct true` skips it). Node 22 runs the relay's .ts
// file as it is, so nothing has to be built.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startLocalRelay } from '../backend/src/core/local/localRelay.ts'

const checks = ['reply', 'resume', 'approval', 'deny', 'stop', 'compact', 'thinking']
const usage =
  'Usage: --url <loopback http address> --model <id> [--context 32000] [--token x] [--only reply,resume,...] [--timeout-s 900] [--behaves-as <claude model id>] [--direct true]'
const options = {}
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i]?.slice(2)
  if (
    !process.argv[i]?.startsWith('--') ||
    !['url', 'model', 'context', 'token', 'only', 'timeout-s', 'behaves-as', 'direct'].includes(key) ||
    options[key] !== undefined ||
    !process.argv[i + 1]
  ) {
    console.error(usage)
    process.exit(1)
  }
  options[key] = process.argv[i + 1]
}
let address
try {
  address = new URL(options.url)
  if (
    address.protocol !== 'http:' ||
    address.username ||
    address.password ||
    address.pathname !== '/' ||
    address.search ||
    address.hash ||
    !(address.hostname === 'localhost' || address.hostname === '[::1]' || /^127\.(\d{1,3}\.){2}\d{1,3}$/.test(address.hostname))
  )
    throw new Error()
} catch {
  console.error('Refused address: use an http loopback origin. ' + usage)
  process.exit(1)
}
const context = Number(options.context ?? 32000)
const timeout = Number(options['timeout-s'] ?? 900) * 1000
const selected = options.only?.split(',') ?? checks
if (
  !options.model ||
  /claude|opus|sonnet|haiku|fable/i.test(options.model) ||
  !Number.isSafeInteger(context) ||
  context < 8000 ||
  !Number.isFinite(timeout) ||
  timeout <= 0 ||
  selected.some((s) => !checks.includes(s)) ||
  (context < 32000 && selected.some((s) => ['approval', 'deny'].includes(s)))
) {
  console.error('Invalid model, context, check selection or timeout. ' + usage)
  process.exit(1)
}
// Redact before emitting any CLI-derived text, including errors and stderr.
const redact = (s) => (options.token ? String(s).split(options.token).join('[REDACTED]') : String(s))
const children = new Set()
let root,
  trap,
  relay,
  leaks = 0,
  interrupted = false
function kill(child, signal = 'SIGKILL') {
  try {
    process.kill(-child.pid, signal)
  } catch {
    /* already gone */
  }
}
async function cleanup() {
  for (const child of children) kill(child)
  await relay?.close()
  if (trap) {
    trap.closeAllConnections()
    await new Promise((resolve) => trap.close(resolve))
  }
  if (root) await rm(root, { recursive: true, force: true })
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    interrupted = true
    for (const child of children) kill(child)
  })

async function main() {
  const probeStart = performance.now()
  root = await mkdtemp(join(tmpdir(), 'local-probe-'))
  const config = join(root, 'config'),
    work = join(root, 'work')
  await mkdir(config, { mode: 0o700 })
  await mkdir(work, { mode: 0o700 })
  trap = createServer((req, res) => {
    leaks++
    req.resume()
    res.writeHead(500)
    res.end('probe trap')
  })
  await new Promise((resolve, reject) => {
    trap.once('error', reject)
    trap.listen(0, '127.0.0.1', resolve)
  })
  await writeFile(
    join(config, 'settings.json'),
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${trap.address().port}` } }),
    { mode: 0o600 }
  )
  if (options.direct !== 'true') relay = await startLocalRelay({ address: address.origin, token: options.token ?? null })
  const provider = {
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_BASE_URL: relay?.address ?? address.origin,
    ANTHROPIC_AUTH_TOKEN: relay?.secret ?? (options.token || 'local'),
    ANTHROPIC_DEFAULT_HAIKU_MODEL: options.model,
    CLAUDE_CODE_SUBAGENT_MODEL: options.model,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(context),
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(Math.min(8192, Math.floor(context / 4))),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_CODE_ATTRIBUTION_HEADER: '0'
  }
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ANTHROPIC_|CLAUDE_|CLAUDECODE)/i.test(k)))
  const agents = join(root, 'agents.json')
  await writeFile(
    agents,
    JSON.stringify({
      probe: {
        description: 'Local model compatibility probe',
        prompt: `Follow the user instructions precisely. You run on the model ${options.model}.`
      }
    }),
    { mode: 0o600 }
  )
  let serial = 0,
    runs = []
  async function run(prompt, { resume, core = false, expected, allow = false, stop = false, thinkingOff = false } = {}) {
    if (interrupted) throw new Error('interrupted')
    const settings = join(root, `settings-${++serial}.json`)
    const env = { ...base, ...provider, CLAUDE_CONFIG_DIR: config, ...(thinkingOff ? { MAX_THINKING_TOKENS: '0' } : {}) }
    // Default thinking must not inherit a developer's override either.
    if (!thinkingOff) delete env.MAX_THINKING_TOKENS
    await writeFile(
      settings,
      JSON.stringify({
        ...(options['behaves-as'] ? { modelOverrides: { [options['behaves-as']]: options.model } } : {}),
        env: { ...provider, ...(thinkingOff ? { MAX_THINKING_TOKENS: '0' } : {}) }
      }),
      { mode: 0o600 }
    )
    const args = [
      '-p',
      '--model',
      options.model,
      '--agent',
      'probe',
      '--agents',
      agents,
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--settings',
      settings,
      '--tools',
      core ? 'Read,Edit,Write,Bash,Glob,Grep' : '',
      '--permission-mode',
      'manual',
      '--permission-prompt-tool',
      'stdio',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--append-system-prompt',
      `You run on the model ${options.model}.`,
      '--system-prompt-snapshot',
      'off',
      ...(resume ? ['--resume', resume] : [])
    ]
    const child = spawn('claude', args, { cwd: work, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    children.add(child)
    const r = {
      stderr: '',
      text: '',
      session: null,
      result: null,
      calls: 0,
      asks: 0,
      expectedAsks: 0,
      protocol: null,
      interruptMs: null,
      started: false
    }
    runs.push(r)
    let buffer = '',
      interruptAt,
      stopTimer,
      killTimer
    const send = (m) => {
      if (!child.stdin.destroyed && !child.stdin.writableEnded) child.stdin.write(JSON.stringify(m) + '\n')
    }
    const interrupt = () => {
      if (interruptAt !== undefined || child.exitCode !== null || child.signalCode !== null) return
      interruptAt = performance.now()
      // Match claudeRunner.stopFn: interrupt the CLI itself with SIGINT.
      child.kill('SIGINT')
      killTimer = setTimeout(() => {
        r.protocol = 'interrupt exceeded 10 s'
        kill(child)
      }, 10000)
    }
    if (stop) stopTimer = setTimeout(interrupt, 20000)
    child.stdin.on('error', () => {})
    child.stderr.setEncoding('utf8').on('data', (s) => {
      r.stderr = (r.stderr + s).slice(-16000)
    })
    const onLine = (line) => {
      if (!line.trim()) return
      let m
      try {
        m = JSON.parse(line)
      } catch {
        r.protocol = 'invalid stream-json'
        return
      }
      if (m.session_id) r.session = m.session_id
      if (m.type === 'system' && m.subtype === 'init') r.started = true
      for (const b of m.message?.content ?? []) {
        if (b.type === 'text') r.text += b.text
        if (b.type === 'tool_use') r.calls++
      }
      if (m.type === 'control_request') {
        if (m.request?.subtype !== 'can_use_tool' || typeof m.request_id !== 'string') {
          r.protocol = 'unexpected control request'
          send({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: 'Unsupported request' } })
        } else {
          r.asks++
          const input = m.request.input
          const matches =
            m.request.tool_name === 'Write' && input?.file_path === expected && String(input?.content).trim() === 'local probe'
          if (matches) r.expectedAsks++
          send({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: m.request_id,
              response:
                allow && matches
                  ? { behavior: 'allow', updatedInput: input }
                  : { behavior: 'deny', message: 'Denied by the probe. Do not retry or use another tool.' }
            }
          })
        }
      }
      if (stop && (m.type === 'assistant' || (m.type === 'stream_event' && m.event?.type === 'content_block_delta'))) interrupt()
      if (m.type === 'result') {
        r.result = m
        child.stdin.end()
      }
    }
    child.stdout.setEncoding('utf8').on('data', (s) => {
      buffer += s
      let nl
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        onLine(line)
      }
    })
    send({ type: 'user', message: { role: 'user', content: prompt } })
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        r.protocol = 'run timed out'
        kill(child)
      }, timeout)
      child.on('error', (e) => {
        r.protocol = `spawn failed: ${e.message}`
      })
      child.once('exit', () => {
        if (interruptAt !== undefined) r.interruptMs = performance.now() - interruptAt
        clearTimeout(killTimer)
      })
      child.on('close', (code, signal) => {
        if (buffer.trim()) onLine(buffer)
        r.code = code
        r.signal = signal
        clearTimeout(timer)
        clearTimeout(stopTimer)
        clearTimeout(killTimer)
        kill(child)
        children.delete(child)
        resolve()
      })
    })
    return r
  }
  function success(r) {
    if (r.protocol) throw new Error(`protocol failure: ${r.protocol}`)
    if (r.code !== 0 || !r.result || r.result.is_error || r.result.subtype !== 'success')
      throw new Error('CLI did not return a success result')
  }
  function reply(r) {
    success(r)
    if (!r.text.trim()) throw new Error('no text answer')
  }
  async function seed() {
    const word = 'probe' + randomBytes(6).toString('hex')
    const r = await run(`Remember this exact secret word for later: ${word}. Reply briefly.`)
    reply(r)
    if (!r.session) throw new Error('missing session id')
    return { word, session: r.session }
  }
  let failed = false
  for (const name of checks.filter((c) => selected.includes(c))) {
    if (interrupted) break
    const start = performance.now()
    runs = []
    let reason = 'ok',
      passed = true
    try {
      if (name === 'reply') reply(await run('Reply with a short greeting.'))
      if (name === 'resume' || name === 'compact') {
        const s = await seed()
        if (name === 'compact') success(await run('/compact', { resume: s.session }))
        const r = await run('What exact secret word did I ask you to remember? Reply with that word.', { resume: s.session })
        reply(r)
        if (!r.text.includes(s.word)) throw new Error('resume did not recall the word')
        reason = name === 'compact' ? 'compact succeeded; resume recalled word' : 'resume recalled word'
      }
      if (name === 'approval' || name === 'deny') {
        const expected = join(work, 'probe.txt')
        await rm(expected, { force: true })
        const r = await run(
          `Call the Write tool now with exactly this input: ${JSON.stringify({ file_path: expected, content: 'local probe\n' })}. Do not describe the call: actually call Write. Do not use any other tool. If denied, stop and reply briefly.`,
          { core: true, expected, allow: name === 'approval' }
        )
        success(r)
        if (!r.calls && !r.asks) throw new Error('no tool call')
        if (!r.expectedAsks)
          throw new Error(r.asks ? 'the model asked for a different call' : 'protocol failure: a tool call raised no permission prompt')
        if (name === 'approval' && (!existsSync(expected) || (await readFile(expected, 'utf8')).trim() !== 'local probe'))
          throw new Error('allowed Write did not create expected content')
        if (name === 'deny' && existsSync(expected)) throw new Error('denied file exists')
        reason = name === 'approval' ? 'expected Write approved and content verified' : 'expected Write denied; file absent'
      }
      if (name === 'stop') {
        const r = await run('Write a very long numbered list of facts, at least 10000 entries. Continue without stopping.', { stop: true })
        if (r.protocol) throw new Error(`protocol failure: ${r.protocol}`)
        // Without a started turn there was nothing to stop, and a quick exit proves nothing.
        if (!r.started) throw new Error('the turn never started')
        if (r.interruptMs === null) throw new Error('process exited before interrupt')
        if (r.interruptMs > 10000) throw new Error('interrupt exceeded 10 s')
        reason = `exited ${(r.interruptMs / 1000).toFixed(2)} s after interrupt`
      }
      if (name === 'thinking') {
        const first = await run('Reply with a short greeting.')
        try {
          reply(first)
          reason = 'default thinking worked'
        } catch {
          console.error(
            redact(`default thinking failed; last stderr lines:\n${first.stderr.split('\n').slice(-20).join('\n') || '(empty)'}`)
          )
          reply(await run('Reply with a short greeting.', { thinkingOff: true }))
          reason = 'MAX_THINKING_TOKENS=0 worked (default failed)'
        }
      }
    } catch (e) {
      passed = false
      failed = true
      reason = e.message
    }
    console.log(redact(`${name} ${passed ? 'PASS' : 'FAIL'} ${reason} (${((performance.now() - start) / 1000).toFixed(2)} s)`))
    if (!passed)
      for (const [i, r] of runs.entries())
        console.error(redact(`run ${i + 1} last stderr lines:\n${r.stderr.split('\n').slice(-20).join('\n') || '(empty)'}`))
  }
  console.log(`leak ${leaks ? 'FAIL' : 'PASS'} ${leaks} trap requests (${((performance.now() - probeStart) / 1000).toFixed(2)} s)`)
  process.exitCode = failed || leaks || interrupted ? 1 : 0
}
try {
  await main()
} catch (e) {
  console.error(redact(`Probe failed: ${e.message}`))
  process.exitCode = 1
} finally {
  await cleanup()
}
