import { request } from 'node:http'
import { afterEach, expect, test, vi } from 'vitest'
import { startLocalRelay, type LocalRelay } from '../../../src/core/local/localRelay'
import { serve } from './modelServer'

const open: { close(): Promise<void> }[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()))
})
async function pair(routes: Parameters<typeof serve>[0], token: string | null = 'server-token') {
  const model = await serve(routes)
  const relay = await startLocalRelay({ address: model.address, token })
  open.push(model, relay)
  return { model, relay }
}
const post = (relay: LocalRelay, body: string, headers: Record<string, string> = {}, path = '/v1/messages?beta=true', method = 'POST') =>
  fetch(relay.address + path, {
    method,
    redirect: 'manual',
    headers: { authorization: `Bearer ${relay.secret}`, 'content-type': 'application/json', ...headers },
    ...(method === 'POST' ? { body } : {})
  })
const CHAT = JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] })

test('a request goes through with the server token in place of the secret', async () => {
  const { model, relay } = await pair({ '/v1/messages?beta=true': { body: '{"ok":true}' } })
  const res = await post(relay, CHAT, { 'x-api-key': relay.secret, 'anthropic-version': '2023-06-01' })
  expect(await res.json()).toEqual({ ok: true })
  expect(model.seen[0]).toMatchObject({ body: CHAT, headers: { authorization: 'Bearer server-token', 'anthropic-version': '2023-06-01' } })
  expect(JSON.stringify(model.seen)).not.toContain(relay.secret)
  expect(relay.failure()).toBeNull()
})

test('a system message among the messages gets the answer the CLI recovers from, and never reaches the server', async () => {
  const { model, relay } = await pair({})
  const res = await post(
    relay,
    JSON.stringify({
      messages: [
        { role: 'user', content: 'a' },
        { role: 'system', content: 'b' }
      ]
    })
  )
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({
    type: 'error',
    error: { type: 'invalid_request_error', message: 'messages.1: Unexpected role "system".' }
  })
  expect(model.seen).toEqual([])
  expect(relay.failure()).toBeNull()
})

test('only the run itself may use it, and only to send a message', async () => {
  const { model, relay } = await pair({ '/v1/messages': { body: '{}' } })
  expect((await post(relay, CHAT, { authorization: 'Bearer wrong' })).status).toBe(401)
  expect((await post(relay, CHAT, { origin: 'http://evil.example' })).status).toBe(403)
  expect((await post(relay, '', {}, '/v1/messages', 'GET')).status).toBe(404)
  expect((await post(relay, CHAT, {}, '/api/generate')).status).toBe(404)
  expect(model.seen).toEqual([])
})

test('a server error and a redirect end the request at once, without a word of the server', async () => {
  const other = await serve({})
  open.push(other)
  for (const reply of [
    { status: 500, body: 'secret trace' },
    { status: 307, headers: { location: `${other.address}/v1/messages` } }
  ]) {
    const { relay } = await pair({ '/v1/messages?beta=true': reply })
    const res = await post(relay, CHAT)
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain('secret trace')
    expect(relay.failure()).toBe('server')
  }
  expect(other.seen).toEqual([])
})

test('a server that is gone, or goes away mid-answer, reads as unreachable', async () => {
  const gone = await serve({})
  await gone.close()
  const relay = await startLocalRelay({ address: gone.address, token: null })
  open.push(relay)
  expect((await post(relay, CHAT)).status).toBe(400)
  expect(relay.failure()).toBe('unreachable')

  const cut = await pair((_, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: half\n\n')
    setTimeout(() => res.destroy(), 30)
  })
  await expect(post(cut.relay, CHAT).then((r) => r.text())).rejects.toThrow()
  expect(cut.relay.failure()).toBe('unreachable')
})

test('an answer streams as it comes, and a run that stops ends the model request', async () => {
  let ended = false
  const { relay } = await pair((_, res) => {
    res.on('close', () => (ended = true))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: first\n\n')
  })
  await new Promise<void>((resolve, reject) => {
    const req = request(`${relay.address}/v1/messages`, { method: 'POST', headers: { authorization: `Bearer ${relay.secret}` } }, (res) => {
      res.on('error', () => {})
      res.once('data', (c: Buffer) => {
        expect(c.toString()).toContain('first')
        req.destroy()
        resolve()
      })
    })
    req.on('error', reject)
    req.end(CHAT)
  })
  await vi.waitFor(() => expect(ended).toBe(true))
})

test('a body over 64 MB is refused', async () => {
  const { model, relay } = await pair({})
  // The relay may close the connection before the whole body is sent.
  const status = await post(relay, 'x'.repeat(65 * 1024 * 1024)).then(
    (r) => r.status,
    () => 413
  )
  expect(status).toBe(413)
  expect(model.seen).toEqual([])
})
