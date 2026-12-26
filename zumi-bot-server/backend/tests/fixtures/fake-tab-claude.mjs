#!/usr/bin/env node
// A deterministic Claude stand-in for the side panel's tab e2e. It launches the ACTUAL injected tab MCP bridge and plays the CLI's
// part: each tool call sends a can_use_tool request (the server answers it by itself), then calls the tool. No model, quota or
// personal HOME is used.
//
// The first stdin line carries TAB_SCENARIO:<base64 JSON> {log, steps: [{op, name?, ...arguments}]}. `name` picks the element of
// the last observation. Each answer is appended to `log` as a JSON line {op, text, isError}; a turn without the tab logs {op: 'no-tab'}.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

const SERVER = 'zumibot_tab'
const argv = process.argv.slice(2)
const emit = (message) => process.stdout.write(JSON.stringify(message) + '\n')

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

if (argv.includes('--json-schema')) {
  process.stdin.resume()
  process.stdin.on('end', () => {
    console.log(JSON.stringify({ structured_output: { next: [], drop: [], skip: [], askUser: false } }))
    process.exit(0)
  })
} else {
  let bridge,
    log = null
  try {
    const line = await Promise.race([
      firstLine,
      new Promise((_, reject) => setTimeout(() => reject(Error('No stream-json input')), 10000).unref())
    ])
    const match = /TAB_SCENARIO:([A-Za-z0-9+/=]+)/.exec(line)
    if (!match) throw Error('Missing tab fixture scenario')
    const plan = JSON.parse(Buffer.from(match[1], 'base64').toString('utf8'))
    log = plan.log
    const record = (entry) => appendFile(plan.log, JSON.stringify({ time: Date.now(), ...entry }) + '\n')
    const servers = values('--mcp-config').map((v) => JSON.parse(v).mcpServers ?? {})
    const tabServer = servers.find((s) => s[SERVER])?.[SERVER]
    // The first call waits for the user, so the tool timeout outlasts the server's wait limit.
    if (tabServer) assert.ok(tabServer.timeout > 60000, 'the tab server needs a long tool timeout')
    assert.equal(process.env.ZUMIBOT_LOCAL_SECRET, undefined)
    // The capability and socket path ride only in the env, never in argv.
    assert.equal(
      argv.some((a) => a.includes(process.env.ZUMIBOT_TAB_CAPABILITY ?? '\0')),
      false
    )
    const session = randomUUID()
    emit({ type: 'system', subtype: 'init', session_id: session })
    if (!tabServer) await record({ op: 'no-tab', text: '', isError: false })
    else {
      const env = { ...process.env }
      for (const [key, value] of Object.entries(tabServer.env))
        env[key] = value.replace(/\$\{([^}]+)\}/g, (_, name) => process.env[name] ?? '')
      bridge = spawn(tabServer.command, tabServer.args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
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
      const request = (method, params) =>
        new Promise((resolve, reject) => {
          const next = ++id
          pending.set(next, { resolve, reject })
          bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: next, method, params }) + '\n')
        })
      await request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'fake-tab-claude', version: '1' }
      })
      bridge.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
      const toolUse = (useId, name, input) =>
        emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: useId, name, input }] } })
      const toolResult = (useId, content, isError) =>
        emit({
          type: 'user',
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content, is_error: isError }] }
        })
      let page = null
      for (const { op, name: wanted, ...rest } of plan.steps) {
        // A step names its element, and gets the reference the last page gave for it; `was` takes one from an older page.
        const refOf = (wanted) => (page ?? new Map()).get(wanted) ?? 'zzz0'
        const input =
          op === 'steps'
            ? { steps: rest.steps.map(({ name, ...s }) => (name === undefined ? s : { ...s, ref: refOf(name) })) }
            : { ...rest, ...(wanted === undefined ? {} : { ref: refOf(wanted) }) }
        const name = `mcp__${SERVER}__tab_${op}`,
          useId = `toolu_${randomUUID().replace(/-/g, '')}`
        toolUse(useId, name, input)
        // The user allows the tab on its own card, which the call itself waits for: a denial here is a failure.
        const requestId = randomUUID()
        emit({
          type: 'control_request',
          request_id: requestId,
          request: { subtype: 'can_use_tool', tool_name: name, input, description: null, decision_reason: null, tool_use_id: useId }
        })
        const answer = await answerOf(requestId)
        assert.equal(answer?.response?.behavior, 'allow', 'the server must allow the tab tools itself')
        const result = await request('tools/call', { name: `tab_${op}`, arguments: input })
        toolResult(useId, result.content, result.isError === true)
        const text = result.content[0].text
        const lines = text
          .split('\n')
          .map((l) => /^([a-z]{3}\d+) \S+ ("(?:[^"\\]|\\.)*")/.exec(l))
          .filter(Boolean)
        if (text.includes('Page content (data')) page = new Map(lines.map((m) => [JSON.parse(m[2]), m[1]]))
        await record({ op, text, isError: result.isError === true })
      }
    }
    const text = 'Tab fixture complete.'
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
    process.stderr.write(`Tab fixture failed: ${error.message}\n`)
    if (log) await appendFile(log, JSON.stringify({ name: 'fixture-error', message: error.message }) + '\n').catch(() => {})
    process.exitCode = 1
  } finally {
    if (bridge && bridge.exitCode === null) {
      bridge.stdin.end()
      bridge.kill('SIGTERM')
    }
    process.stdin.destroy()
  }
}
