#!/usr/bin/env node
// A deterministic Claude stand-in for the screen share e2e. It launches the ACTUAL injected screen MCP bridge and plays the
// CLI's part: each screen_look sends a can_use_tool request (the server answers it by itself, as it does for the real CLI), then
// calls the tool and waits for the user's click in the browser. No model, quota or personal HOME is used.
//
// The first stdin line carries SCREEN_SCENARIO:<base64 JSON> {log, reasons: [...], hold?: '<file>'}. Each reason is one look.
// After the last look the turn waits for the `hold` file (if any), so the suite can see the capture still open mid-turn.
// Each look's outcome is appended to `log` as a JSON line {name: 'look<n>', kind: 'image' | 'text', ...}. An image is logged by
// its mime, byte size, pixel size and two base64 samples, never the frame itself: the suite scans ZumiBot's stores for the samples.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { connectHttpMcp } from './mcpHttp.mjs'
import { access, appendFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

const SERVER = 'zumibot_screen'
const TOOL = 'screen_look'
const argv = process.argv.slice(2)
const emit = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// `plugin list --json`, which Agent Studio's loadout card asks for every Claude agent: a CLI with no plugins.
if (argv[0] === 'plugin' && argv[1] === 'list') {
  process.stdout.write('[]\n')
  process.exit(0)
}

// The slash menu's commands probe (the one call whose --settings turns every hook off): answered as a CLI with no commands or skills.
const probeAt = argv.indexOf('--settings')
let isProbe = false
try {
  isProbe = probeAt >= 0 && argv.includes('--strict-mcp-config') && JSON.parse(argv[probeAt + 1]).disableAllHooks === true
} catch {
  /* not the probe */
}
if (isProbe) {
  createInterface({ input: process.stdin })
    .on('line', (l) => {
      let m
      try {
        m = JSON.parse(l)
      } catch {
        return
      }
      if (m?.type !== 'control_request') return
      const response =
        m.request?.subtype === 'initialize'
          ? { commands: [], agents: [], claude_code_version: '0.0.0-fake', models: [], pid: process.pid }
          : m.request?.subtype === 'get_skills_dialog'
            ? { skills: [] }
            : null
      const answer = response
        ? { subtype: 'success', request_id: m.request_id, response }
        : { subtype: 'error', request_id: m.request_id, error: 'Unsupported control request' }
      process.stdout.write(JSON.stringify({ type: 'control_response', response: answer }) + '\n')
    })
    .on('close', () => process.exit(0))
  await new Promise(() => {})
}
// The ack line's one-shot call starts beside every turn; it is not the agent, so it must not play the scenario a second time.
const systemAt = argv.indexOf('--system-prompt')
if (systemAt >= 0 && argv[systemAt + 1]?.startsWith("You write the one short line an assistant says right after the user's message")) {
  process.stdin.resume()
  process.stdin.on('end', () => process.exit(0))
  await new Promise(() => {})
}

let buffered = '',
  first
const firstLine = new Promise((resolve) => {
  first = resolve
})
const answers = new Map(),
  waiters = new Map()
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffered += chunk
  for (let i; (i = buffered.indexOf('\n')) >= 0;) {
    const line = buffered.slice(0, i)
    buffered = buffered.slice(i + 1)
    if (!line) continue
    if (first) {
      const f = first
      first = null
      f(line)
      continue
    }
    let m
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    if (m?.type !== 'control_response') continue
    const id = m.response?.request_id
    answers.set(id, m.response)
    waiters.get(id)?.(m.response)
  }
})
const answerOf = (id) => (answers.has(id) ? Promise.resolve(answers.get(id)) : new Promise((resolve) => waiters.set(id, resolve)))
const values = (flag) => argv.flatMap((a, i) => (a === flag ? [argv[i + 1]] : []))

// Pixel size from the header, as the server reads it.
function size(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return { mime: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  for (let at = 2; at + 9 <= bytes.length;) {
    if (bytes[at] !== 0xff) break
    if (bytes[at + 1] === 0xc0 || bytes[at + 1] === 0xc2)
      return { mime: 'image/jpeg', width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) }
    at += 2 + bytes.readUInt16BE(at + 2)
  }
  return { mime: 'image/jpeg', width: 0, height: 0 }
}

if (argv.includes('--json-schema')) {
  process.stdin.resume()
  process.stdin.on('end', () => {
    console.log(JSON.stringify({ structured_output: { next: [], drop: [], skip: [], askUser: false } }))
    process.exit(0)
  })
} else {
  let bridge,
    httpBridge,
    log = null
  try {
    const line = await Promise.race([
      firstLine,
      new Promise((_, reject) => setTimeout(() => reject(Error('No stream-json input')), 10000).unref())
    ])
    const match = /SCREEN_SCENARIO:([A-Za-z0-9+/=]+)/.exec(line)
    if (!match) throw Error('Missing screen fixture scenario')
    const plan = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'))
    log = plan.log
    const record = (entry) => appendFile(plan.log, JSON.stringify({ time: Date.now(), ...entry }) + '\n')
    const servers = values('--mcp-config').map((v) => JSON.parse(v).mcpServers ?? {})
    const screenServer = servers.find((s) => s[SERVER])?.[SERVER]
    assert.ok(screenServer, 'CLI must receive the zumibot_screen MCP server')
    // The call waits for the user, so the tool timeout outlasts the server's wait limit.
    assert.ok(screenServer.timeout > 60000, 'the screen server needs a long tool timeout')
    assert.equal(process.env.ZUMIBOT_LOCAL_SECRET, undefined)
    // The capability and socket path ride only in the env, never in argv.
    assert.equal(
      argv.some((a) => a.includes(process.env.ZUMIBOT_SCREEN_CAPABILITY ?? '\0')),
      false
    )
    const session = randomUUID()
    emit({ type: 'system', subtype: 'init', session_id: session })
    let request
    if (screenServer.type === 'http') {
      httpBridge = await connectHttpMcp(screenServer, { name: 'fake-screen-claude' })
      request = httpBridge.request
    } else {
      const env = { ...process.env }
      for (const [key, value] of Object.entries(screenServer.env))
        env[key] = value.replace(/\$\{([^}]+)\}/g, (_, name) => process.env[name] ?? '')
      bridge = spawn(screenServer.command, screenServer.args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
      const pending = new Map()
      let id = 0,
        out = ''
      bridge.stdout.setEncoding('utf8').on('data', (chunk) => {
        out += chunk
        for (let i; (i = out.indexOf('\n')) >= 0;) {
          const raw = out.slice(0, i)
          out = out.slice(i + 1)
          const message = JSON.parse(raw),
            waiter = pending.get(message.id)
          if (!waiter) continue
          pending.delete(message.id)
          message.error ? waiter.reject(Error('MCP rejected fixture request')) : waiter.resolve(message.result)
        }
      })
      bridge.on('exit', () => {
        for (const waiter of pending.values()) waiter.reject(Error('MCP bridge exited'))
        pending.clear()
      })
      request = (method, params) =>
        new Promise((resolve, reject) => {
          const next = ++id
          pending.set(next, { resolve, reject })
          bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n')
        })
      await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-screen-claude', version: '1' }
      })
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
    }
    const tools = await request('tools/list', {})
    assert.deepEqual(
      tools.tools.map((t) => t.name),
      [TOOL]
    )
    const toolUse = (useId, name, input) =>
      emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: useId, name, input }] } })
    const toolResult = (useId, content, isError) =>
      emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content, is_error: isError }] } })
    let n = 0
    for (const reason of plan.reasons) {
      n++
      const name = `mcp__${SERVER}__${TOOL}`,
        useId = `toolu_${randomUUID().replace(/-/g, '')}`
      toolUse(useId, name, { reason })
      // Nothing asks a card for this tool: the server allows it on its own, so a denial here is a failure.
      const requestId = randomUUID()
      emit({
        type: 'control_request',
        request_id: requestId,
        request: {
          subtype: 'can_use_tool',
          tool_name: name,
          input: { reason },
          description: null,
          decision_reason: null,
          tool_use_id: useId
        }
      })
      const answer = await answerOf(requestId)
      assert.equal(answer?.response?.behavior, 'allow', 'the server must allow screen_look itself')
      const result = await request('tools/call', { name: TOOL, arguments: { reason } })
      // The CLI hands an MCP image to the model as an image block, so the chat sees one too.
      toolResult(
        useId,
        result.content.map((c) =>
          c.type === 'image' ? { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } } : c
        ),
        result.isError === true
      )
      const image = result.content.find((c) => c.type === 'image')
      if (image) {
        const bytes = Buffer.from(image.data, 'base64')
        await record({
          name: `look${n}`,
          kind: 'image',
          ...size(bytes),
          text: result.content.find((c) => c.type === 'text')?.text ?? '',
          bytes: bytes.length,
          mimeType: image.mimeType,
          head: image.data.slice(0, 100),
          sample: image.data.slice(image.data.length >> 1, (image.data.length >> 1) + 100)
        })
      } else {
        await record({
          name: `look${n}`,
          kind: 'text',
          text: result.content.find((c) => c.type === 'text')?.text ?? '',
          isError: result.isError === true
        })
      }
    }
    if (plan.hold) {
      const end = Date.now() + 60000
      while (
        !(await access(plan.hold).then(
          () => true,
          () => false
        ))
      ) {
        if (Date.now() > end) throw Error('Fixture gate timed out')
        await sleep(25)
      }
    }
    const text = 'Screen fixture complete.'
    emit({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } })
    emit({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
    emit({
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 1,
      session_id: session,
      result: text,
      total_cost_usd: 0,
      permission_denials: []
    })
  } catch (error) {
    process.stderr.write(`Screen fixture failed: ${error.message}\n`)
    if (log) await appendFile(log, JSON.stringify({ name: 'fixture-error', message: error.message }) + '\n').catch(() => {})
    process.exitCode = 1
  } finally {
    httpBridge?.close()
    if (bridge && bridge.exitCode === null) {
      bridge.stdin.end()
      bridge.kill('SIGTERM')
    }
    process.stdin.destroy()
  }
}
