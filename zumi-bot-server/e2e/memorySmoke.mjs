// Smoke of ZumiBot's memory tools, side questions and Compact on the REAL installed Codex, Grok Build and Antigravity, through the
// built server (local mode, manual permission mode). Not part of `npm run e2e`: it spends the user's quota (prompts are tiny).
// `npm run smoke:memory`, or `npm run smoke:memory -- grok` for some of them. An engine that is missing, signed out or out of quota
// is INCONCLUSIVE.
//
// The real HOME stays, so each CLI uses its own login. The data, agents and working folders, the memories (CLAUDE_CONFIG_DIR) and
// the folder `XDG_DATA_HOME` names are temp ones; the one deleted memory per engine is taken out of the user's Trash again. Every approval card but Grok's for a memory tool is denied.
// Steps per engine: save a fact (the file is on disk) · a new chat knows it · delete it (the file is gone) · /btw answers · Compact
// keeps the chat's word. Exit 0 all PASS, 1 any FAIL, 2 otherwise.
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './harness.mjs'

const ENGINES = { codex: 'codex', grok: 'grok', agy: 'agy' }
const picked = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ENGINES)
const TURN_MS = 180_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const AWAY = /quota|usage limit|not signed in|login|not found|rate limit/i
const results = []
const verdict = (engine, step, v, note = '') => {
  results.push(v)
  console.log(`smoke: ${engine}: ${step}: ${v}${note ? ` (${note.replace(/\s+/g, ' ').slice(0, 300)})` : ''}`)
}

const root = await mkdtemp(join(tmpdir(), 'zumibot-memory-smoke-'))
const [folder, claudeDir, xdg] = ['work', 'claude', 'xdg'].map((n) => join(root, n))
for (const d of [folder, claudeDir, xdg]) await mkdir(d)
let h = null

const rpc = (method, ...args) =>
  h.page.evaluate(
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
const metaOf = async (id) => (await rpc('chats:list')).find((c) => c.id === id)
const itemsOf = async (id) => (await rpc('chats:items', id)).items

/** Runs `go`, answers every card, and waits for the chat to be idle; its new items. */
async function settle(id, go) {
  const before = (await itemsOf(id)).length
  let failed = null
  let over = false
  void go().then(
    () => (over = true),
    (e) => ((failed = e), (over = true))
  )
  for (const end = Date.now() + TURN_MS; Date.now() < end; await sleep(300)) {
    for (const i of await itemsOf(id))
      if (i.type === 'approval' && i.status === 'pending') {
        // Grok asks before every MCP tool, ZumiBot's own included (protocol-engines.md): only a memory call is allowed.
        const mine = /^zumibot_memory__(read|save|delete)$/.test(i.input?.rawInput?.tool_name ?? '')
        if (!mine) console.log(`smoke: denied a card: ${i.toolName} ${JSON.stringify(i.input).slice(0, 300)}`)
        await rpc('chats:answer', id, i.id, mine ? 'allow-once' : 'deny').catch(() => {})
      }
    if (over && !(await metaOf(id))?.inFlight) {
      if (failed) throw failed
      return (await itemsOf(id)).slice(before)
    }
  }
  await rpc('chats:stop', id).catch(() => {})
  throw new Error('no end in time')
}
const textOf = (items, type) =>
  items
    .filter((i) => i.type === type)
    .map((i) => i.text)
    .join('\n')

async function engine(provider) {
  const agent = `smoke-memory-${provider}`
  const dir = join(claudeDir, 'agent-memory', agent)
  const memories = async () =>
    (
      await Promise.all((await readdir(dir).catch(() => [])).filter((f) => f !== 'MEMORY.md').map((f) => readFile(join(dir, f), 'utf8')))
    ).join('\n')
  const saved = await rpc(
    'agents:save',
    null,
    `---\nname: ${agent}\ndescription: Memory smoke.\nprovider: ${provider}\nmemory: user\n---\nKeep replies to one sentence. Do only what you are asked.\n`
  )
  if (!saved?.ok) return verdict(provider, 'agent', 'INCONCLUSIVE', saved?.error)
  let chat = null
  const ask = async (text, fresh = true) => {
    if (fresh) chat = (await rpc('chats:create', agent, folder)).id
    const items = await settle(chat, () => rpc('chats:send', chat, text, []))
    const said = textOf(items, 'assistant')
    const wrong = textOf(items, 'error') || (said.length < 400 && AWAY.test(said) ? said : '')
    return { said, wrong }
  }
  const step = async (name, run) => {
    try {
      const { ok, note } = await run()
      verdict(provider, name, ok ? 'PASS' : AWAY.test(note) ? 'INCONCLUSIVE' : 'FAIL', note)
      return ok
    } catch (e) {
      verdict(provider, name, AWAY.test(e.message) ? 'INCONCLUSIVE' : 'FAIL', e.message)
      return false
    }
  }
  const kept = await step('save', async () => {
    const r = await ask('Save this to your memory with your memory tool: my favourite fruit is mango.')
    return { ok: !r.wrong && /mango/i.test(await memories()), note: r.wrong || r.said }
  })
  if (!kept) return
  await step('recall in a new chat', async () => {
    const r = await ask('What is my favourite fruit? Answer in one word.')
    return { ok: !r.wrong && /mango/i.test(r.said), note: r.wrong || r.said }
  })
  await step('/btw', async () => {
    await rpc('btw:ask', chat, 'Which fruit did you just name? One word.', `q-${provider}`)
    for (const end = Date.now() + TURN_MS; Date.now() < end; await sleep(300)) {
      const e = (await rpc('btw:list', chat)).find((x) => x.id === `q-${provider}`)
      if (e && !['running', 'picking'].includes(e.state))
        return { ok: e.state === 'done' && /mango/i.test(e.answer), note: e.error ?? e.answer }
    }
    return { ok: false, note: 'no answer in time' }
  })
  await step('Compact', async () => {
    const items = await settle(chat, () => rpc('chats:compact', chat, ''))
    const wrong = textOf(items, 'error')
    if (wrong) return { ok: false, note: wrong }
    const r = await ask('Which fruit did we talk about? One word.', false)
    return { ok: !r.wrong && /mango/i.test(r.said), note: r.wrong || r.said }
  })
  await step('delete', async () => {
    const r = await ask('Delete your memory about my favourite fruit with your memory tool.')
    return { ok: !r.wrong && !/mango/i.test(await memories()), note: r.wrong || r.said }
  })
}

try {
  h = await start({ agentsDir: join(root, 'agents'), env: { CLAUDE_CONFIG_DIR: claudeDir, XDG_DATA_HOME: xdg } })
  await h.page.locator('[data-testid="new-agent"]').waitFor({ timeout: 30_000 })
  for (const e of picked) await engine(ENGINES[e] ?? e)
  const kept = h.errors.filter((e) => /\[acp\]/.test(e))
  if (kept.length) console.log(kept.join('\n'))
} finally {
  await h?.stop()
  const trash = join(homedir(), '.local', 'share', 'Trash')
  for (const f of await readdir(join(trash, 'info')).catch(() => [])) {
    const info = await readFile(join(trash, 'info', f), 'utf8').catch(() => '')
    if (!info.includes(`Path=${root}/`)) continue
    await rm(join(trash, 'files', f.replace(/\.trashinfo$/, '')), { recursive: true, force: true })
    await rm(join(trash, 'info', f), { force: true })
  }
  await rm(root, { recursive: true, force: true })
}
process.exit(results.includes('FAIL') ? 1 : results.every((v) => v === 'PASS') ? 0 : 2)
