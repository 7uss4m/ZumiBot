#!/usr/bin/env node
// A deterministic Claude stand-in for a watch's probe (SideQuestions.probe). It speaks stream-json and the stdio permission
// protocol, and reads its script off the prompt (the first stdin line):
//   NEEDS_TOOL   a Bash call asks permission first (a can_use_tool control_request); it goes on only when answered with allow,
//                and a deny ends the turn with the refusal as its text, as the real CLI's model would do
//   VERDICT=<v>  the reply ends with the line `WATCH: <v>` (default `same`)
// The run costs 0.01. FAKE_WATCH_ARGS_OUT gets one JSON line of argv per run. No model, quota or personal HOME is used.
import { appendFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

const argv = process.argv.slice(2)
if (process.env.FAKE_WATCH_ARGS_OUT) appendFileSync(process.env.FAKE_WATCH_ARGS_OUT, JSON.stringify(argv) + '\n')
const emit = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const session = randomUUID()
let buffered = ''
let started = false
let waiting = null
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffered += chunk
  for (let at; (at = buffered.indexOf('\n')) >= 0;) {
    const line = buffered.slice(0, at)
    buffered = buffered.slice(at + 1)
    if (!started) {
      started = true
      void run(line)
      continue
    }
    let m
    try {
      m = JSON.parse(line)
    } catch {
      continue
    }
    if (m?.type === 'control_response' && waiting) waiting(m.response)
  }
})
process.stdin.on('end', () => process.exit(0))
setTimeout(() => process.exit(13), 15_000).unref()

async function run(line) {
  const prompt = line
  const verdict = /VERDICT=(\w+)/.exec(prompt)?.[1] ?? 'same'
  emit({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), model: 'claude-haiku-5-5', permissionMode: 'default' })
  let text = `Checked the page.\nWATCH: ${verdict}`
  if (prompt.includes('NEEDS_TOOL')) {
    const input = { command: 'curl https://example.test/status', description: 'Fetch the status page' }
    emit({
      type: 'assistant',
      message: { id: 'msg_tool', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_watch', name: 'Bash', input }] },
      session_id: session
    })
    emit({
      type: 'control_request',
      request_id: 'req_watch',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', input, description: input.description, tool_use_id: 'toolu_watch' }
    })
    const answer = await new Promise((resolve) => {
      waiting = resolve
    })
    if (answer?.response?.behavior !== 'allow') text = `Could not run the check: ${answer?.response?.message ?? 'denied'}\nWATCH: unclear`
  }
  emit({ type: 'assistant', message: { id: 'msg_text', role: 'assistant', content: [{ type: 'text', text }] }, session_id: session })
  emit({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    session_id: session,
    result: text,
    total_cost_usd: 0.01,
    modelUsage: {
      'claude-haiku-5-5': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 }
    },
    permission_denials: []
  })
  process.exit(0)
}
