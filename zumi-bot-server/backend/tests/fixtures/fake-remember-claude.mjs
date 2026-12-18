#!/usr/bin/env node
// A deterministic Claude stand-in for the remembered-threads e2e (zumi-bot-server/e2e/remembering.e2e.mjs). Three kinds of call:
//   the note-taker (argv has --json-schema; plain prompt on stdin, one JSON answer out): a user message naming `topic-<tag>`
//     becomes a loose end whose check prompt carries `VERDICT=changed TAG=<tag>`; any other chat gets `looseEnd: null`;
//   a background check (the prompt holds "quiet background check"): the reply names the tag, lists one SEEN line and ends with
//     the `WATCH: <verdict>` line taken from the prompt (default same);
//   any other turn (a chat message, or a released finding): a short fixed reply.
// Each costs 0.01. No model, quota or personal HOME is used.
import { randomUUID } from 'node:crypto'

const argv = process.argv.slice(2)
const emit = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const usage = { 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 } }

if (argv.includes('--json-schema')) {
  let all = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (c) => (all += c))
  process.stdin.on('end', () => {
    const id = /<user id="([^"]+)">[^<]*topic-(\w+)/.exec(all)
    const looseEnd = id
      ? {
          subject: `Topic ${id[2]}`,
          cared: `news about topic ${id[2]}`,
          lastState: 'Nothing decided yet.',
          checkPrompt: `Look for news about topic ${id[2]}. VERDICT=changed TAG=${id[2]}`,
          sourceItemId: id[1]
        }
      : null
    emit({ type: 'result', is_error: false, uuid: randomUUID(), structured_output: { looseEnd }, total_cost_usd: 0.01, modelUsage: usage })
    process.exit(0)
  })
} else {
  const session = randomUUID()
  let buffered = ''
  let started = false
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffered += chunk
    const at = buffered.indexOf('\n')
    if (at >= 0 && !started) {
      started = true
      run(buffered.slice(0, at))
    }
  })
  process.stdin.on('end', () => process.exit(0))
  setTimeout(() => process.exit(13), 15_000).unref()

  function run(prompt) {
    emit({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), model: 'claude-haiku-5-5', permissionMode: 'default' })
    let text = 'Sure, noted.'
    if (prompt.includes('quiet background check')) {
      const tag = /TAG=(\w+)/.exec(prompt)?.[1] ?? 'x'
      const verdict = /VERDICT=(\w+)/.exec(prompt)?.[1] ?? 'same'
      text = `Found news ${tag}.\nSEEN: https://x.test/${tag} | News ${tag}\nWATCH: ${verdict}`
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
      modelUsage: usage,
      permission_denials: []
    })
    process.exit(0)
  }
}
