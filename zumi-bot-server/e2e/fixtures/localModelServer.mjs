// Two stand-ins for the leak test (localModels.e2e.mjs), both on 127.0.0.1 at a free port:
// startLocalModel() plays Ollama: its model list and window requests, and the Messages API. Like LM Studio's template it answers
//   500 to a `role: "system"` entry in `messages`. A message holding `WRITE:<path>` gets one Write call; `SLOW` waits 4 s first.
//   `DRAFT:<path>` says 'On it.' and then takes 6 s to write its Write call.
// startHosted() plays a hosted provider: it answers the Messages API and keeps every body it got.
import { createServer } from 'node:http'

export const MODEL = 'stand-in:4b'

const listen = (handler) =>
  new Promise((resolve) => {
    const s = createServer((req, res) => {
      let body = ''
      req.on('data', (d) => (body += d))
      req.on('end', () => void handler(req, res, body))
    })
    s.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${s.address().port}`,
        close: () => (s.closeAllConnections(), new Promise((r) => s.close(r)))
      })
    )
  })
const json = (res, status, value) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))

/** `wait`: ms before a text block ends when a tool call follows. Ollama ends it only once the whole call is written. */
async function reply(req, res, model, blocks, wait = 0) {
  const usage = { input_tokens: 10, output_tokens: 5 }
  const stop = blocks.at(-1).type === 'tool_use' ? 'tool_use' : 'end_turn'
  if (!req.stream)
    return json(res, 200, {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model,
      content: blocks,
      stop_reason: stop,
      stop_sequence: null,
      usage
    })
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const e = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
  e('message_start', {
    message: { id: `msg_${Math.random()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, usage }
  })
  for (const [index, block] of blocks.entries()) {
    const tool = block.type === 'tool_use'
    e('content_block_start', { index, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } })
    e('content_block_delta', {
      index,
      delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text }
    })
    if (wait && !tool) await new Promise((r) => setTimeout(r, wait))
    e('content_block_stop', { index })
  }
  e('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 5 } })
  e('message_stop', {})
  res.end()
}

export async function startLocalModel() {
  const seen = [] // each /v1/messages body
  const systems = [] // the ones with a system entry in `messages`
  const s = await listen(async (req, res, body) => {
    const path = req.url.split('?')[0]
    if (path === '/api/tags')
      return json(res, 200, { models: [{ name: MODEL }, { name: 'big-one:cloud', remote_host: 'https://ollama.example' }] })
    if (path === '/api/ps') return json(res, 200, { models: [{ name: MODEL, model: MODEL, context_length: 40_000 }] })
    if (path === '/api/show') return json(res, 200, { details: {} })
    if (path !== '/v1/messages') return json(res, 404, {})
    seen.push(body)
    const q = JSON.parse(body)
    if (q.messages.some((m) => m.role === 'system')) return (systems.push(body), json(res, 500, { error: 'template' }))
    const last = JSON.stringify(q.messages.at(-1))
    if (last.includes('SLOW')) await new Promise((r) => setTimeout(r, 4_000))
    const [, kind, file] = /(WRITE|DRAFT):([\w/.-]+)/.exec(last) ?? []
    const asks = file && !last.includes('tool_result') && (q.tools ?? []).some((t) => t.name === 'Write')
    const write = { type: 'tool_use', id: `toolu_${seen.length}`, name: 'Write', input: { file_path: file, content: 'local\n' } }
    const draft = kind === 'DRAFT'
    const blocks = asks ? [...(draft ? [{ type: 'text', text: 'On it.' }] : []), write] : [{ type: 'text', text: 'Local answer.' }]
    await reply(q, res, q.model, blocks, asks && draft ? 6_000 : 0)
  })
  return { ...s, seen, systems }
}

export async function startHosted() {
  const seen = []
  const s = await listen((req, res, body) => {
    // The CLI's own reachability check says nothing about a chat.
    if (req.method === 'HEAD') return res.writeHead(200).end()
    seen.push(`${req.method} ${req.url}\n${body}`)
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) return json(res, 404, {})
    const q = JSON.parse(body)
    void reply(q, res, q.model, [{ type: 'text', text: 'Hosted answer.' }])
  })
  return { ...s, seen }
}
