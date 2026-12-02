// Teach by demo, end to end: record a sign-in (password typed by hand), a form and a download in an agent's browser over the
// browser socket, turn the recording into a workflow with a Browser step and a rescue Agent step through Zumi Bot's own
// tools, run it, "change the site" so replay breaks, and watch the rescue agent take over the very same page.
// Fake claude only (fake-browser-claude.mjs runs the real injected bridges), real Chromium, the local fixture site; every
// credential here is synthetic. Setup and answers go through raw /ws RPCs, never the UI.
// Usage: npm run e2e:recording   (builds first)
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { start, unexpectedErrors } from './harness.mjs'
import { browserSite } from './fixtures/browser-site.mjs'

const FAKE = fileURLToPath(new URL('../backend/tests/fixtures/fake-browser-claude.mjs', import.meta.url))
await access(FAKE)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, label, ms = 30000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(50)
  }
  throw Error(`Timed out: ${label}`)
}
const parsed = (line) => {
  try {
    return [JSON.parse(line)]
  } catch {
    return []
  }
}
const lines = (path) =>
  readFile(path, 'utf8').then(
    (s) => s.split('\n').flatMap(parsed),
    () => []
  )
const pass = (name) => console.log(`PASS ${name}`)
const scenario = (plan) => `BROWSER_SCENARIO:${Buffer.from(JSON.stringify(plan)).toString('base64')}`

// Synthetic secrets: the login's password is typed by hand while recording; the username is a plain login field.
const PASSWORD = 'Rec-e2e-Pw-t4K8w2'
const USERNAME = 'fixture-user'
const MONTH_RECORDED = 'March'
const AGENT = 'operator'

async function filesUnder(dir, skip) {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (skip(path)) continue
    if (entry.isDirectory()) out.push(...(await filesUnder(path, skip)))
    else if (entry.isFile()) out.push(path)
  }
  return out
}

function socket(h, path) {
  const cookie = h.context.cookies().then((all) => all.map((c) => `${c.name}=${c.value}`).join('; '))
  return cookie.then(async (cookies) => {
    const ws = new WebSocket(h.origin.replace('http', 'ws') + path, { headers: { Origin: h.origin, Cookie: cookies } })
    await new Promise((resolve, reject) => {
      ws.once('open', resolve)
      ws.once('error', reject)
    })
    ws.on('error', () => {})
    return ws
  })
}

// The app's RPC socket: `rpc` answers the value or throws. A chats:send answers when its turn ends, so it is not awaited.
async function rpcClient(h) {
  const ws = await socket(h, '/ws')
  let id = 0
  const pending = new Map(),
    wire = []
  ws.on('message', (raw) => {
    wire.push(String(raw))
    const value = JSON.parse(String(raw))
    if (pending.has(value.id)) {
      pending.get(value.id)(value)
      pending.delete(value.id)
    }
  })
  return {
    wire,
    async rpc(method, ...args) {
      const next = ++id
      if (method === 'chats:send') {
        ws.send(JSON.stringify({ id: next, method, args }))
        return
      }
      const answer = new Promise((resolve, reject) => {
        pending.set(next, resolve)
        setTimeout(() => reject(Error(`Socket timeout ${method}`)), 20000).unref()
      })
      ws.send(JSON.stringify({ id: next, method, args }))
      const response = await answer
      if (!response.ok) throw Error(`${method}: ${JSON.stringify(response.error ?? response)}`)
      return response.value
    },
    close: () => ws.close()
  }
}

// The in-app viewer, as the panel talks to the server: watch, take control, input, record.
async function viewerClient(h, agent) {
  const ws = await socket(h, '/ws/browser')
  let id = 0
  const pending = new Map(),
    wire = []
  ws.on('message', (raw, binary) => {
    if (binary) return
    const value = JSON.parse(String(raw))
    wire.push(value)
    if (value.type === 'response' && pending.has(value.id)) {
      pending.get(value.id)(value)
      pending.delete(value.id)
    }
  })
  const request = async (message) => {
    const next = ++id
    const answer = new Promise((resolve, reject) => {
      pending.set(next, resolve)
      setTimeout(() => reject(Error(`Socket timeout ${message.op}`)), 20000).unref()
    })
    ws.send(JSON.stringify({ id: next, ...message }))
    const response = await answer
    assert.equal(response.ok, true, `${message.op}: ${JSON.stringify(response)}`)
    return response.value
  }
  const status = () => wire.filter((m) => m.type === 'status').at(-1)?.status
  const active = () => {
    const s = status()
    return s?.tabs.find((t) => t.id === s.activeTabId)
  }
  const v = { wire, request, status, active }
  await request({ op: 'watch', target: { agent } })
  const watchId = wire.find((m) => m.type === 'status').watchId
  const stamp = () => {
    const s = status()
    return { generation: s.generation, tabId: s.activeTabId }
  }
  Object.assign(v, {
    watchId,
    ready: () => until(() => status()?.state === 'ready' && status(), 'the viewer to be ready'),
    async takeControl() {
      await request({ op: 'takeControl', watchId, ...stamp() })
      await until(() => status()?.control === 'you', 'control')
    },
    async releaseControl() {
      await request({ op: 'releaseControl', watchId, ...stamp() })
      await until(() => status()?.control !== 'you', 'control released')
    },
    navigate: (url) => request({ op: 'navigate', watchId, ...stamp(), command: { op: 'navigate', url } }),
    input: (input) => request({ op: 'input', watchId, input: { ...stamp(), ...input } }),
    async click(x, y) {
      await v.input({ type: 'mouseMove', x, y })
      await v.input({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
      await v.input({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
    },
    type: (text) => v.input({ type: 'text', text }),
    onUrl: (part, label) => until(() => active()?.url.includes(part), label ?? `the tab to reach ${part}`),
    recordings: () => wire.filter((m) => m.type === 'recording'),
    close: () => ws.close()
  })
  return v
}

const website = await browserSite()
const root = await mkdtemp(join(tmpdir(), 'cb-recording-e2e-'))
let h = null
try {
  const agentsDir = join(root, 'agents')
  await mkdir(agentsDir)
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Synthetic recording acceptance\n---\nUse the fixture.`)
  h = await start({
    mode: 'local',
    fake: FAKE,
    agentsDir,
    env: { ZUMIBOT_BROWSER_LEASE_IDLE_MS: '60000' }
  })
  const rpc = await rpcClient(h)
  const wires = [rpc.wire]

  // ---- 1. a vault login for the agent: the username and password the person will type
  const login = await rpc.rpc('vault:save', {
    kind: 'login',
    name: 'Fixture login',
    agents: [AGENT],
    sites: ['127.0.0.1'],
    username: USERNAME,
    password: PASSWORD
  })
  assert.ok(login?.id, 'the vault login has an id')
  // The vault page's own answers show a login's non-secret fields; the leak scan at the end reads only what comes after.
  rpc.wire.length = 0

  // ---- 2. record: sign in with the password typed by hand, fill the form, download the report
  const viewer = await viewerClient(h, AGENT)
  await viewer.ready()
  await viewer.takeControl()
  const loginUrl = `${website.url}/rec/login`
  await viewer.navigate(loginUrl)
  await viewer.onUrl('/rec/login')
  await viewer.request({ op: 'record', watchId: viewer.watchId, on: true })
  await until(() => viewer.recordings().some((m) => m.state === 'on'), 'recording on')
  await viewer.click(100, 56) // Username
  await viewer.type(USERNAME)
  await viewer.click(100, 116) // Password
  await viewer.type(PASSWORD)
  await viewer.click(100, 178) // Sign in
  await viewer.onUrl('/rec/form')
  await viewer.click(100, 56) // Month
  await viewer.type(MONTH_RECORDED)
  await viewer.click(100, 118) // Download report
  await until(
    () =>
      viewer
        .recordings()
        .at(-1)
        ?.steps.some((s) => s.op === 'click' && s.target.name === 'Download report'),
    'the download click'
  )
  // Past what the page needs: the download must have landed before the recording ends.
  await sleep(500)
  await viewer.request({ op: 'record', watchId: viewer.watchId, on: false })
  const saved = await until(() => viewer.recordings().find((m) => m.state === 'saved'), 'the recording to be saved')
  assert.ok(saved.recordingId, 'saved names the stored recording')
  const live = viewer.recordings().at(-1)
  assert.deepEqual(
    live.steps.map((s) => s.op),
    ['open', 'fill', 'fill', 'click', 'type', 'click'],
    `the steps are ${JSON.stringify(live.steps)}`
  )
  wires.push(viewer.wire.map((m) => JSON.stringify(m)))

  const stored = JSON.parse(await readFile(join(h.dataDir, 'browser-recordings.json'), 'utf8'))
  assert.equal(stored.recordings.length, 1)
  const [recording] = stored.recordings
  assert.equal(recording.id, saved.recordingId)
  assert.equal(recording.agent, AGENT)
  assert.equal(recording.startUrl, loginUrl)
  const fills = recording.steps.filter((s) => s.op === 'fill')
  assert.deepEqual(
    fills.map((s) => [s.item, s.field]),
    [
      [login.id, 'username'],
      [login.id, 'password']
    ],
    'both sign-in fields are references to the vault login'
  )
  const typed = recording.steps.find((s) => s.op === 'type')
  assert.equal(typed.text, MONTH_RECORDED, 'a value no vault item holds stays plain text')
  const raw = await readFile(join(h.dataDir, 'browser-recordings.json'), 'utf8')
  for (const secret of [PASSWORD, USERNAME]) assert.equal(raw.includes(secret), false, 'the stored recording holds no sign-in value')
  assert.deepEqual(await rpc.rpc('recordings:list').then((l) => l.map((r) => r.id)), [recording.id])
  pass('recorded a sign-in typed by hand, a form and a download: the stored recording holds the vault item id and no value')

  // The review's edit: the month is asked each run (recordings:save, as the review sheet does).
  await rpc.rpc('recordings:save', {
    id: recording.id,
    title: 'Monthly report',
    steps: recording.steps.map((s) => (s.op === 'type' ? { ...s, ask: 'Month' } : s))
  })
  await viewer.releaseControl()
  viewer.close()
  await sleep(300)

  // ---- 3. convert: Zumi Bot reads the recording and saves the workflow (Browser step, rescue Agent step on its error port)
  const rescueLog = join(root, 'rescue.jsonl')
  const rescue = scenario({
    log: rescueLog,
    steps: [
      { tool: 'browser_tabs', args: {}, save: 'rescueTabs' },
      { tool: 'browser_observe', args: {}, save: 'rescueObserve' }
    ]
  })
  const botLog = join(root, 'bot.jsonl')
  const bot = await rpc.rpc('chats:create', 'zumi-bot', root)
  await rpc.rpc(
    'chats:send',
    bot.id,
    scenario({
      log: botLog,
      steps: [
        { server: 'zumibot_automations', tool: 'recording_get', args: { id: recording.id }, save: 'recording' },
        {
          server: 'zumibot_automations',
          tool: 'workflow_save',
          args: {
            workflow: {
              name: 'Monthly report',
              trigger: { kind: 'manual' },
              steps: [
                {
                  handle: 'report',
                  name: 'Download the report',
                  kind: 'browser',
                  agent: AGENT,
                  recording: recording.id,
                  inputs: { Month: '{{input}}' },
                  waitSeconds: 2
                },
                { handle: 'rescue', name: 'Finish by hand', kind: 'agent', agent: AGENT, cwd: root, prompt: `${rescue}\n\n{{input}}` }
              ],
              edges: [
                { from: 'trigger', to: 'report' },
                { from: 'report', port: 'error', to: 'rescue' }
              ]
            }
          },
          save: 'workflow'
        }
      ]
    }),
    []
  )
  const sawRecording = (await until(async () => (await lines(botLog)).find((e) => e.name === 'recording'), 'recording_get')).result
  const sentence = JSON.stringify(sawRecording)
  assert.match(sentence, /Fixture login/, 'recording_get names the vault item')
  for (const secret of [PASSWORD, USERNAME]) assert.equal(sentence.includes(secret), false, 'recording_get holds no sign-in value')
  const made = (await until(async () => (await lines(botLog)).find((e) => e.name === 'workflow'), 'workflow_save')).result
  assert.ok(made.id && Array.isArray(made.problems) && made.problems.length === 0, `workflow_save answered ${JSON.stringify(made)}`)
  const workflow = (await rpc.rpc('workflows:list')).workflows.find((w) => w.id === made.id)
  const browserStep = workflow.steps.find((s) => s.kind === 'browser')
  assert.equal(browserStep.agent, AGENT)
  assert.equal(browserStep.onFailure, 'branch', 'the Browser step takes its failure path')
  assert.equal(browserStep.actions.length, 6)
  assert.equal(JSON.stringify(workflow).includes(PASSWORD), false)
  assert.equal(JSON.stringify(workflow).includes(USERNAME), false)
  const rescueStep = workflow.steps.find((s) => s.kind === 'agent')
  assert.ok(
    workflow.edges.some((e) => e.from === browserStep.id && e.port === 'error' && e.to === rescueStep.id),
    'error edge to the rescue step'
  )
  pass(
    'Zumi Bot read the recording by name only and saved a workflow: Browser step (asked month) with a rescue Agent step on its error port'
  )

  // ---- 4. run it: done, the output names the downloaded file
  const ended = (r) => !['running', 'waiting'].includes(r.status)
  const runUntil = (id, label) =>
    until(
      async () => {
        const r = await rpc.rpc('workflows:getRun', id)
        return ended(r) ? r : null
      },
      label,
      60000
    )
  const visitOf = (run, step) => run.visits.filter((v) => v.stepId === step.id)
  const first = await rpc.rpc('workflows:run', workflow.id, 'April')
  const run1 = await runUntil(first.id, 'the first run to end')
  assert.equal(
    run1.status,
    'done',
    `the first run ended ${run1.status}: ${run1.error ?? JSON.stringify(visitOf(run1, browserStep).map((v) => v.error))}`
  )
  const visit1 = visitOf(run1, browserStep).at(-1)
  assert.equal(visit1.status, 'done')
  const out1 = JSON.parse(visit1.output)
  assert.match(out1.url, /\/rec\/form$/)
  assert.match(out1.text, /Report form/)
  assert.equal(out1.downloads.length, 1)
  assert.equal(out1.downloads[0].name, 'report.csv')
  assert.equal(out1.downloads[0].path, join(h.dataDir, 'workflow-files', run1.id, 'report.csv'), 'the file sits in the run folder')
  assert.equal(await readFile(out1.downloads[0].path, 'utf8'), 'month,total\nApril,1240\n', 'the asked month was typed from the run input')
  assert.equal(visitOf(run1, rescueStep).length, 0, 'no rescue when replay works')
  pass('run 1: replay signed in from the vault, filled the asked month, downloaded the file into the run folder; no rescue step ran')

  // ---- 5. break it: the site renames the button, replay fails with the exact text and the rescue agent starts
  website.setRecVariant(2)
  const second = await rpc.rpc('workflows:run', workflow.id, 'May')
  const run2 = await runUntil(second.id, 'the second run to end')
  assert.equal(run2.status, 'done', `the second run ended ${run2.status}: ${run2.error}`)
  const visit2 = visitOf(run2, browserStep).at(-1)
  assert.equal(visit2.status, 'failed')
  const failure = `Step 6 of 6: couldn't find button "Download report" within 2 s. Page: ${new URL(website.url).host}/rec/form`
  assert.equal(visit2.error.split('\n')[0], failure)
  assert.match(visit2.error, /Steps:\n1\. ✓ Open /)
  const stepLines = visit2.error.split('\n')
  assert.equal(stepLines[1], 'Steps:')
  assert.equal(stepLines[3], '2. ✓ Username ← vault item "Fixture login" (username)')
  assert.equal(stepLines[4], '3. ✓ Password ← vault item "Fixture login" (password)')
  assert.equal(stepLines[7], '6. ✗ Click button "Download report"')
  const rescueVisit = visitOf(run2, rescueStep).at(-1)
  assert.equal(rescueVisit.status, 'done', `the rescue ended ${rescueVisit?.status}: ${rescueVisit?.error}`)
  assert.ok(rescueVisit.input.includes(failure), 'the rescue got the failure text as its input')
  assert.equal(JSON.parse(visit2.output).url, `${website.url}/rec/form`, 'the failed visit still reports the page it reached')
  pass('run 2: the renamed button failed the Browser step with the exact failure text, the rescue Agent step ran with it')

  // ---- 6. handover: the rescue turn's first observe sees the page replay stopped on, typed month included
  const results = await lines(rescueLog)
  const tabs = results.find((e) => e.name === 'rescueTabs').result.data
  const activeTab = tabs.tabs.find((t) => t.id === tabs.activeTabId)
  assert.equal(activeTab.url, `${website.url}/rec/form`, 'the rescue turn finds the same tab, on the form page')
  const seen = results.find((e) => e.name === 'rescueObserve').result.data.text
  assert.match(seen, /Typed month: May/, 'the page is the one replay typed into, not a fresh one')
  pass('handover: the rescue agent finds the same tab on /rec/form with the month replay typed')

  // ---- 7. nothing secret anywhere the run touched
  // ---- a dropped connection mid-recording: the server still keeps the draft, and Recent (recordings:list, then get) reopens it
  const dropped = await viewerClient(h, AGENT)
  await dropped.ready()
  await dropped.takeControl()
  await dropped.navigate(loginUrl)
  await dropped.onUrl('/rec/login')
  await dropped.request({ op: 'record', watchId: dropped.watchId, on: true })
  await until(() => dropped.recordings().some((m) => m.state === 'on'), 'second recording on')
  await dropped.click(100, 178) // Sign in, with nothing typed
  await until(
    () =>
      dropped
        .recordings()
        .at(-1)
        ?.steps.some((s) => s.op === 'click'),
    'the click before the drop'
  )
  wires.push(dropped.wire.map((m) => JSON.stringify(m)))
  dropped.close()
  const kept = await until(async () => {
    const list = await rpc.rpc('recordings:list')
    return list.length === 2 ? list : null
  }, 'the dropped recording to be kept')
  assert.notEqual(kept[0].id, recording.id, 'the dropped recording is listed first, newest first')
  assert.equal(kept[0].agent, AGENT)
  const reopened = await rpc.rpc('recordings:get', kept[0].id)
  assert.deepEqual(
    reopened.steps.map((s) => s.op),
    ['open', 'click'],
    `the reopened steps are ${JSON.stringify(reopened.steps)}`
  )
  pass('a recording whose connection dropped is kept, listed newest first and opens again')

  const stuff = [
    ...wires.flat(),
    ...h.output,
    ...h.errors,
    JSON.stringify(run1),
    JSON.stringify(run2),
    JSON.stringify(workflow),
    JSON.stringify(await rpc.rpc('chats:items', bot.id)),
    ...(await Promise.all(
      (await filesUnder(h.dataDir, (p) => /\/(browsers|browser-runtime|workflow-files)(\/|$)/.test(p) || p.endsWith('vault.json'))).map(
        (p) => readFile(p, 'utf8').catch(() => '')
      )
    ))
  ]
  for (const secret of [PASSWORD, USERNAME])
    assert.equal(
      stuff.some((s) => s.includes(secret)),
      false,
      `a sign-in value leaked: ${secret.slice(0, 4)}...`
    )
  pass('no sign-in value in the recording, workflow, runs, chats, files, logs or socket traffic')

  const errors = unexpectedErrors(h.errors, [/^server stderr: engine commands probe failed \(claude\)$/])
  assert.deepEqual(errors, [])
  console.log('PASS recording e2e')
  rpc.close()
} finally {
  await h?.stop()
  await rm(root, { recursive: true, force: true })
  await website.close()
}
