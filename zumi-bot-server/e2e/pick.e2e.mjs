// End-to-end check of point-and-tell in the built server + web UI (local mode), against the FAKE claude and a synthetic
// fixture site: no real CLI turn is sent, so no login or quota is used. Usage: npm run e2e:browser   (builds first)
//
// The fixture site's /pick-live page paints its Save button from a file and reloads itself when that file changes, as a dev
// server's rebuild would; the fake agent's turn (a script) writes a tracked file and then that file, after its tool result,
// so the page reloads after the turn's last write (the after-shot waits for that load). The chat's folder is a git repo, so
// the Changes panel exists and shows the UI changes card.
//
// Flow: open the Browser panel, take control to open /pick-live, release; Pick on, hover (the outline), click the Save button
// (a Target chip); open /pick-ref in a second tab and pick its button, flip it to Reference; send "make this match". Then:
// the stored user item holds two picks with frozen blocks and two crop attachments, the fake CLI's stdin holds
// <picked_elements> and the crops, the page reloaded, the card in Changes reaches done, its slider and compare radios work
// (Reference <-> After swaps the left image), and Re-shoot takes a new after-shot of the changed page.
//
// Hard rules enforced here: nothing in ~/.claude is touched (throwaway HOME, agents dir, data dir); the server, Chrome and the
// fixture site started here are stopped in `finally`; overall timeout 4 min.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { WebSocket } from 'ws'
import { start, unexpectedErrors } from './harness.mjs'
import { browserSite } from './fixtures/browser-site.mjs'

const AGENT = 'e2e-pick-agent'
const OVERALL_TIMEOUT = 4 * 60_000
const T = 30_000
const run = promisify(execFile)
const git = (cwd, ...args) => run('git', ['-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', ...args], { cwd })
const tid = (id) => `[data-testid="${id}"]`

let h = null
let work = null
let aux = null
let site = null
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** Polls `read` until it answers something truthy; says what it waited for when it never does. */
async function until(what, read, ms = T) {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v
    if (Date.now() > end) throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
    await sleep(100)
  }
}
const chatIdOf = (page) => new URL(page.url()).pathname.replace(/^\/chat\//, '')

async function stop() {
  const cur = h
  h = null
  if (cur) {
    const pid = cur.server.pid
    await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
    try {
      process.kill(pid, 0)
      process.kill(pid, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
  await site?.close().catch(() => {})
  site = null
  if (work) await rm(work, { recursive: true, force: true })
  work = null
  if (aux) await rm(aux, { recursive: true, force: true })
  aux = null
}

// The turn the fake agent runs for "make this match": a tracked Write (its file is written before the result, as the server
// reads it from disk), then, well after the result, the file the live page watches. The page reloads after the turn's last
// recorded write, which is what the after-shot waits for.
const turnScript = (cssPath, watchPath, color) =>
  [
    {
      type: 'system',
      subtype: 'init',
      session_id: '5c7a1b0e-2d4f-4a63-9e80-1f2a3b4c5d6e',
      model: 'claude-haiku-5-5',
      permissionMode: 'acceptEdits'
    },
    {
      type: 'assistant',
      message: {
        model: 'claude-haiku-5-5',
        id: 'msg_p1',
        type: 'message',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_pick_css',
            name: 'Write',
            input: { file_path: cssPath, content: `button { background: ${color}; }\n` }
          }
        ],
        stop_reason: null,
        usage: { input_tokens: 2, output_tokens: 2 }
      },
      parent_tool_use_id: null,
      session_id: '5c7a1b0e-2d4f-4a63-9e80-1f2a3b4c5d6e'
    },
    `#WRITE_FILE ${JSON.stringify({ path: cssPath, content: `button { background: ${color}; }\n` })}`,
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ tool_use_id: 'toolu_pick_css', type: 'tool_result', content: `File created successfully at: ${cssPath}` }]
      },
      parent_tool_use_id: null,
      session_id: '5c7a1b0e-2d4f-4a63-9e80-1f2a3b4c5d6e',
      tool_use_result: {
        type: 'create',
        filePath: cssPath,
        content: `button { background: ${color}; }\n`,
        structuredPatch: [],
        originalFile: null,
        userModified: false
      }
    },
    '#SLEEP 500',
    `#WRITE_FILE ${JSON.stringify({ path: watchPath, content: color })}`,
    {
      type: 'assistant',
      message: {
        model: 'claude-haiku-5-5',
        id: 'msg_p2',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Made the Save button match.' }],
        stop_reason: null,
        usage: { input_tokens: 2, output_tokens: 2 }
      },
      parent_tool_use_id: null,
      session_id: '5c7a1b0e-2d4f-4a63-9e80-1f2a3b4c5d6e'
    },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      num_turns: 1,
      session_id: '5c7a1b0e-2d4f-4a63-9e80-1f2a3b4c5d6e',
      result: 'Made the Save button match.',
      total_cost_usd: 0,
      permission_denials: []
    }
  ]
    .map((l) => (typeof l === 'string' ? l : JSON.stringify(l)))
    .join('\n') + '\n'

/** A minimal signed-in socket for reading what the server stored (the app's own socket is not reachable from here). */
async function rpcClient(origin, context) {
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ')
  const ws = new WebSocket(origin.replace('http', 'ws') + '/ws', { headers: { Origin: origin, Cookie: cookie } })
  await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)))
  let id = 0
  const pending = new Map()
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw))
    pending.get(m.id)?.(m)
    pending.delete(m.id)
  })
  return {
    call: (method, ...args) =>
      new Promise((resolve, reject) => {
        const n = ++id
        pending.set(n, (m) => (m.ok ? resolve(m.value) : reject(new Error(JSON.stringify(m)))))
        ws.send(JSON.stringify({ id: n, method, args }))
      }),
    close: () => ws.close()
  }
}

async function main() {
  work = await realpath(await mkdtemp(join(tmpdir(), 'zumibot-e2e-pick-')))
  aux = await mkdtemp(join(tmpdir(), 'zumibot-e2e-pick-aux-')) // outside the repo, so the watched file never shows as a change
  const watch = join(aux, 'watch.txt')
  site = await browserSite({ watch })
  await writeFile(join(work, 'README.md'), '# pick e2e\n')
  await git(work, 'init', '-b', 'main')
  await git(work, 'add', '.')
  await git(work, 'commit', '-m', 'first')
  const stdinOut = join(aux, 'stdin.txt')
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work, FAKE_STDIN_OUT: stdinOut } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Point and tell e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const page = h.page
  await page.setViewportSize({ width: 1500, height: 900 })
  await page.reload()
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: T })

  // 1. A chat in the git folder (the first turn is the harness's plain "pong"), so the Browser panel has a chat to belong to.
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  await page.locator(tid('composer-input')).fill('hello')
  await page.locator(tid('send-button')).click()
  await page.locator(tid('agent-message')).last().waitFor({ timeout: T })
  const chatId = chatIdOf(page)
  ok('a chat exists in the git folder')

  // 2. The Browser panel, a page opened by taking control, then control released.
  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-open-browser')).click()
  const panel = page.locator(tid('browser-panel'))
  await panel.waitFor({ timeout: T })
  const pickToggle = panel.locator('button.browser-pick')
  assert((await pickToggle.getAttribute('aria-pressed')) === 'false', 'the Pick toggle is not off at first')
  const control = panel.getByRole('switch', { name: 'Take control' })
  const urlInput = panel.getByLabel('Browser URL')
  const goTo = async (url, newTab) => {
    await control.check({ timeout: T })
    await panel.getByRole('button', { name: 'Go' }).waitFor({ state: 'visible' })
    await page.waitForFunction(() => !document.querySelector('[aria-label="Browser URL"]')?.readOnly, null, { timeout: T })
    if (newTab) {
      const tabs = panel.getByRole('tab')
      const before = await tabs.count()
      await panel.getByRole('button', { name: 'New tab' }).click()
      // The new tab is there once the strip has one more; the URL box then belongs to it.
      await until('the new tab', async () => (await tabs.count()) > before)
      await page.waitForFunction(() => !document.querySelector('[aria-label="Browser URL"]')?.readOnly, null, { timeout: T })
    }
    await urlInput.fill(url)
    await panel.getByRole('button', { name: 'Go', exact: true }).click()
    await control.uncheck({ timeout: T })
  }
  await goTo(`${site.url}/pick-live`)
  await panel.getByRole('tab', { name: 'Live fixture' }).waitFor({ timeout: T })
  ok('the fixture page is open in the panel')

  const surface = panel.locator(tid('browser-surface'))
  // A page point as a screen point of the panel's picture (the frame fills the canvas 1:1 in headless Chrome, but scale anyway).
  const screenPoint = async (px, py) => {
    const c = await panel.locator('canvas').evaluate((el) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, top: r.top, w: r.width, h: r.height, cw: el.width, ch: el.height }
    })
    assert(c.cw > 0 && c.ch > 0, 'the panel shows no frame')
    return { x: c.left + (px * c.w) / c.cw, y: c.top + (py * c.h) / c.ch }
  }

  // 3. Pick on, hover draws an outline, a click adds a Target chip to the composer.
  await pickToggle.click()
  assert((await pickToggle.getAttribute('aria-pressed')) === 'true', 'Pick did not turn on')
  const save = await screenPoint(120, 60)
  await page.mouse.move(save.x - 30, save.y - 20)
  await page.mouse.move(save.x, save.y, { steps: 4 })
  const outline = panel.locator(tid('browser-pick-outline'))
  await outline.waitFor({ state: 'visible', timeout: T })
  const box = await outline.boundingBox()
  const sb = await surface.boundingBox()
  assert(
    box && sb && box.width > 100 && box.width < 220 && box.x >= sb.x && box.y >= sb.y,
    `outline is off the button: ${JSON.stringify(box)}`
  )
  ok('hovering draws an outline over the element')
  await page.mouse.click(save.x, save.y)
  const chips = page.locator(tid('draft-pick'))
  await chips.first().waitFor({ timeout: T })
  assert((await chips.first().getAttribute('data-role')) === 'target', 'the first chip is not a Target')
  ok('a click adds a Target chip to the composer')

  // 4. The reference page in a second tab, picked and flipped to Reference.
  await pickToggle.click() // control and Pick exclude each other
  await goTo(`${site.url}/pick-ref`, true)
  await panel.getByRole('tab', { name: 'Reference fixture' }).waitFor({ timeout: T })
  await pickToggle.click()
  const goal = await screenPoint(120, 60)
  await page.mouse.move(goal.x, goal.y, { steps: 4 })
  await outline.waitFor({ state: 'visible', timeout: T })
  await page.mouse.click(goal.x, goal.y)
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="draft-pick"]').length === 2, null, { timeout: T })
  await chips.nth(1).locator(tid('pick-role')).click()
  assert((await chips.nth(1).getAttribute('data-role')) === 'reference', 'the second chip did not flip to Reference')
  assert((await chips.nth(0).getAttribute('data-role')) === 'target', 'the first chip changed role')
  await pickToggle.click()
  ok('a second pick on another tab is flipped to Reference')

  // 5. Send: the stored item, the prompt the CLI got, the crops.
  await page.locator(tid('composer-input')).fill('make this match')
  await writeFile(h.script, turnScript(join(work, 'theme.css'), watch, '#22aa55'))
  await page.locator(tid('send-button')).click()
  await page
    .locator(`${tid('sent-pick')}`)
    .nth(1)
    .waitFor({ timeout: T })
  assert((await page.locator(tid('draft-pick')).count()) === 0, 'the draft chips stayed after sending')
  const rpc = await rpcClient(h.origin, h.context)
  const userItem = async () => {
    const { items } = await rpc.call('chats:items', chatId)
    return items.filter((i) => i.type === 'user').at(-1)
  }
  let item = await userItem()
  assert(item.text === 'make this match', `user text is ${item.text}`)
  assert(item.picks?.length === 2, `the item holds ${item.picks?.length} picks`)
  assert(item.picks[0].role === 'target' && item.picks[1].role === 'reference', `roles ${item.picks.map((p) => p.role)}`)
  assert(
    item.picks.every((p) => p.block?.startsWith(p.role === 'target' ? 'Target 1:' : 'Reference 1:')),
    'a block is missing or wrong'
  )
  assert(
    item.picks[0].block.includes('Selector: #save') || item.picks[0].block.includes('data-testid'),
    `target block: ${item.picks[0].block}`
  )
  assert(
    item.picks.every((p) => p.attachmentId && !p.noImage),
    'a pick has no crop'
  )
  assert((item.attachments ?? []).length === 2, `the item holds ${item.attachments?.length} attachments, not 2 crops`)
  ok('the stored user item holds two picks with blocks and two crop attachments')
  await page.locator(tid('agent-message')).filter({ hasText: 'Made the Save button match.' }).waitFor({ timeout: T })
  // Written when the run ends: poll until it holds the block instead of trusting the order of the UI and the file.
  const stdin = await until('the CLI prompt in the stdin file', async () => {
    const text = await readFile(stdinOut, 'utf8').catch(() => '')
    return text.includes('<picked_elements>') ? text : null
  })
  assert(stdin.includes('<picked_elements>') && stdin.includes('</picked_elements>'), 'the CLI prompt has no <picked_elements>')
  assert(
    stdin.includes('make this match') && stdin.includes('Target 1:') && stdin.includes('Reference 1:'),
    'the CLI prompt lacks the text or blocks'
  )
  assert((stdin.match(/"type":"image"/g) ?? []).length >= 2, 'the CLI did not get the two crops as images')
  ok('the CLI prompt holds <picked_elements> and both crops')

  // 6. The page reloaded after the agent's write; the Changes panel's UI changes card reaches done.
  assert(await page.locator(tid('chat-git')).isVisible(), 'no git chip')
  await page.locator(tid('chat-git')).click()
  const changes = page.locator(tid('ui-changes'))
  await changes.waitFor({ timeout: T })
  const card = changes.locator(tid('pick-card'))
  await card.waitFor({ timeout: T })
  await changes.locator(`${tid('pick-card')}[data-state="done"]`).waitFor({ timeout: 90_000 })
  assert((await changes.locator(tid('pick-card')).count()) === 1, 'a Reference got a card of its own')
  assert((await card.locator('[role="slider"]').count()) === 1, 'the compare has no slider')
  assert(!(await card.locator('.pick-status.error').count()), 'the card shows an error')
  // No note: the turn's write was seen (no `noWrites`) and the page's reload followed it within the wait (no `noReload`).
  const [listed] = await rpc.call('picks:list', chatId)
  assert(listed.state === 'done' && listed.notes.length === 0, `the card notes ${JSON.stringify(listed.notes)} in state ${listed.state}`)
  assert(!(await card.locator('.pick-status').count()), 'the card shows a status line')
  ok('the UI changes card reaches done with a slider')

  const bytes = async (url) => Buffer.from(await (await page.request.get(new URL(url, h.origin).href)).body())
  const srcOf = (loc) => loc.getAttribute('src')
  const after = card.locator('img[alt="After"]')
  const left = card.locator('img.pick-shot-top')
  const beforeSrc = await srcOf(left)
  const afterSrc1 = await srcOf(after)
  const beforePng = await bytes(beforeSrc)
  const afterPng1 = await bytes(afterSrc1)
  assert(beforePng.length > 100 && afterPng1.length > 100, 'a shot is empty')
  assert(!beforePng.equals(afterPng1), 'the after-shot is the before-shot: the page did not change or did not reload')
  assert((await card.locator('img[alt="Before"]').count()) === 1, 'the left image is not labelled Before')
  ok('the after-shot differs from the before-shot (the page rebuilt)')

  // 7. The compare radios: Reference <-> After swaps the left image.
  const refRadio = card.getByRole('radio', { name: /Reference/ })
  assert(await refRadio.isEnabled(), 'the Reference radio is disabled though the message carried one')
  await refRadio.check()
  await page.waitForFunction(
    () => document.querySelector('[data-testid="pick-card"] img.pick-shot-top')?.getAttribute('alt') !== 'Before',
    null,
    { timeout: 5_000 }
  )
  const refSrc = await srcOf(left)
  assert(refSrc !== beforeSrc && refSrc.includes(item.picks[1].id), `the left image is ${refSrc}, not the reference's shot`)
  await card.getByRole('radio', { name: /Before/ }).check()
  await page.waitForFunction(
    (s) => document.querySelector('[data-testid="pick-card"] img.pick-shot-top')?.getAttribute('src') === s,
    beforeSrc,
    { timeout: 5_000 }
  )
  ok('the compare radios swap the left image between Before and Reference')

  // 8. The slider moves with the keyboard.
  const slider = card.locator('[role="slider"]')
  const now0 = Number(await slider.getAttribute('aria-valuenow'))
  await slider.focus()
  await page.keyboard.press('ArrowRight')
  assert(Number(await slider.getAttribute('aria-valuenow')) === now0 + 5, 'the slider did not step 5 %')
  ok('the slider steps with the arrow keys')

  // 9. A new build, then Re-shoot: no wait for a reload, a new after-shot of the changed page.
  const loadsBefore = site.liveLoads()
  await writeFile(watch, '#aa22cc')
  // The live page polls once a second and reloads when the file changed: wait for the server to see that reload.
  await until('the live page to reload', () => site.liveLoads() > loadsBefore, 20_000)
  await card.locator(tid('pick-reshoot')).click()
  await page.waitForFunction(
    (s) => document.querySelector('[data-testid="pick-card"] img[alt="After"]')?.getAttribute('src') !== s,
    afterSrc1,
    { timeout: 60_000 }
  )
  await changes.locator(`${tid('pick-card')}[data-state="done"]`).waitFor({ timeout: 60_000 })
  const afterPng2 = await bytes(await srcOf(after))
  assert(!afterPng2.equals(afterPng1), 'Re-shoot returned the old after-shot')
  ok('Re-shoot takes a new after-shot')

  const stray = unexpectedErrors(h.errors, [])
  assert(stray.length === 0, `unexpected errors: ${stray.join(' | ')}`)
  rpc.close()
  ok('no console or server errors')
}

const timer = setTimeout(() => {
  console.error('E2E TIMEOUT')
  stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
try {
  await main()
  console.log(`PASS pick.e2e (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
} catch (e) {
  console.error(e)
  if (h?.page) await h.page.screenshot({ path: join(tmpdir(), 'pick-e2e-failure.png') }).catch(() => {})
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await stop()
}
