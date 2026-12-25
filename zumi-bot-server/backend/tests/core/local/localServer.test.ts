import { afterEach, expect, test } from 'vitest'
import { LOCAL_TEXT } from '@zumibot/shared/localModels'
import { LocalServer } from '../../../src/core/local/localServer'
import { fixture, serve } from './modelServer'

const open: { close(): Promise<void> }[] = []
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()))
})
type Routes = Parameters<typeof serve>[0]
async function start(routes: Routes) {
  const s = await serve(routes)
  open.push(s)
  return s
}
const client = (address: string, token: string | null = null, loadMs?: number) =>
  new LocalServer({ connection: async () => ({ address, token }), listMs: 500, loadMs })
const live = () => new AbortController().signal

/** Both servers' own answers; the model gets loaded by the call that loads it. */
const ollama = (o: { ps?: () => string; show?: string } = {}) => {
  let loaded = false
  return {
    '/api/tags': { body: fixture('ollama-tags') },
    '/api/ps': () => ({ body: o.ps ? o.ps() : fixture(loaded ? 'ollama-ps-loaded' : 'ollama-ps-unloaded') }),
    '/api/show': { body: o.show ?? fixture('ollama-show') },
    '/api/generate': () => {
      loaded = true
      return { body: '{"done":true}' }
    }
  }
}
const studio = () => {
  let loaded = false
  return {
    '/api/v1/models': () => ({ body: fixture(loaded ? 'lmstudio-models-loaded' : 'lmstudio-models-unloaded') }),
    '/api/v1/models/load': () => {
      loaded = true
      return { body: '{"status":"loaded"}' }
    }
  }
}

test('check tells the two servers apart and lists their chat models, never an embedding one', async () => {
  const o = await start(ollama())
  expect(await client(o.address).check()).toEqual({
    ok: true,
    kind: 'ollama',
    models: [{ id: 'qwen3.5:4b', cloud: false, context: null }]
  })
  const s = await start(studio())
  expect(await client(s.address).check()).toEqual({
    ok: true,
    kind: 'lmstudio',
    models: [{ id: 'qwen/qwen3.5-4b', cloud: false, context: null }]
  })
})

test('ready loads the model and returns the window it runs with, never the most it could take', async () => {
  const o = await start(ollama())
  const ready = { ok: true, address: o.address, token: null, context: 32000 }
  expect(await client(o.address).ready('qwen3.5:4b', live())).toEqual(ready)
  expect(await client(o.address).ready('qwen3.5:4b', live())).toEqual(ready)
  expect(o.paths().filter((p) => p === '/api/generate')).toHaveLength(1)
  const s = await start(studio())
  expect(await client(s.address).ready('qwen/qwen3.5-4b', live())).toEqual({ ...ready, address: s.address })
  expect(s.seen.find((r) => r.path === '/api/v1/models/load')?.body).toBe('{"model":"qwen/qwen3.5-4b"}')
})

test('ready reads the window each time: a restarted server may have a smaller one', async () => {
  let window = 32000
  const o = await start(ollama({ ps: () => JSON.stringify({ models: [{ name: 'qwen3.5:4b', context_length: window }] }) }))
  const c = client(o.address)
  expect(await c.ready('qwen3.5:4b', live())).toMatchObject({ context: 32000 })
  window = 4096
  expect(await c.ready('qwen3.5:4b', live())).toMatchObject({ context: 4096 })
})

test('a missing model, a Claude-like name and no address each say so', async () => {
  const o = await start(ollama())
  const c = client(o.address)
  expect(await c.ready('gemma', live())).toEqual({ ok: false, error: LOCAL_TEXT.noModel })
  expect(await c.ready('my-opus', live())).toEqual({ ok: false, error: LOCAL_TEXT.claudeName })
  const none = new LocalServer({ connection: async () => null })
  expect(await none.check()).toEqual({ ok: false, error: LOCAL_TEXT.noAddress })
})

test('a cloud model behind the local address is refused before it is asked anything', async () => {
  const cloud = { ok: false, error: LOCAL_TEXT.cloud }
  const listed = await start({
    ...ollama(),
    '/api/tags': { body: JSON.stringify({ models: [{ name: 'big', remote_host: 'https://ollama.com' }, { name: 'gpt-oss:120b-cloud' }] }) }
  })
  expect(await client(listed.address).ready('big', live())).toEqual(cloud)
  expect(await client(listed.address).ready('gpt-oss:120b-cloud', live())).toEqual(cloud)
  const shown = await start(ollama({ show: JSON.stringify({ remote_model: 'big' }) }))
  expect(await client(shown.address).ready('qwen3.5:4b', live())).toEqual(cloud)
  for (const s of [listed, shown]) expect(s.paths()).not.toContain('/api/generate')
})

test('a redirect is not followed', async () => {
  const other = await start(ollama())
  const s = await start({ '/api/tags': { status: 302, headers: { location: `${other.address}/api/tags` } } })
  expect(await client(s.address, 'tok').check()).toEqual({ ok: false, error: LOCAL_TEXT.unreachable })
  expect(other.seen).toEqual([])
})

test('the token goes only in its header, and a refused one says so', async () => {
  const s = await start({ '/api/tags': { status: 404 }, '/api/v1/models': { status: 401, body: '{"error":"tok-secret"}' } })
  expect(await client(s.address, 'tok-secret').check()).toEqual({ ok: false, error: LOCAL_TEXT.token })
  expect(s.seen.every((r) => r.headers.authorization === 'Bearer tok-secret' && !r.path.includes('tok-secret'))).toBe(true)
})

test('a closed port, an answer that is no JSON, one over 2 MB and one that never comes all read as unreachable', async () => {
  const unreachable = { ok: false, error: LOCAL_TEXT.unreachable }
  const closed = await serve({})
  await closed.close()
  expect(await client(closed.address).check()).toEqual(unreachable)
  const html = await start({ '/api/tags': { body: '<html>' } })
  expect(await client(html.address).check()).toEqual(unreachable)
  const huge = await start({ '/api/tags': { body: JSON.stringify({ models: [], pad: 'x'.repeat(3 * 1024 * 1024) }) } })
  expect(await client(huge.address).check()).toEqual(unreachable)
  const silent = await start(() => {})
  expect(await client(silent.address).check()).toEqual(unreachable)
})

test('stopping ends a load that is still running', async () => {
  const routes = ollama()
  const stop = new AbortController()
  const s = await start((req, res) => {
    if (req.url === '/api/generate') return stop.abort()
    res.end(
      req.url === '/api/tags' ? routes['/api/tags'].body : req.url === '/api/ps' ? routes['/api/ps']().body : routes['/api/show'].body
    )
  })
  expect(await client(s.address).ready('qwen3.5:4b', stop.signal)).toMatchObject({ ok: false })
})
