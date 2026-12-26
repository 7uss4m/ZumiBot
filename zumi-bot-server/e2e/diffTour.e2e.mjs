// End-to-end check of the Changes panel's Tour in the built server + web UI against the FAKE claude (no login, no quota).
// Usage: npm run e2e:tour   (builds first). `-- --shots <dir>` also saves screenshots there.
//
// Hard rules enforced here:
//  - the harness gives the server a throwaway HOME, data dir and vault key; nothing in ~/.claude is touched;
//  - only the mkdtemp dirs made here are deleted, in `finally`; the server and Chrome are stopped there too.
//
// DOM hooks relied on (data-testid): chat-git, changes-panel, change-row (+ data-path), change-path, tour*, review-form,
//   review-form-text, review-add, review-bar, review-toggle, review-row, review-send, selection-menu, selection-comment.

import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { start, unexpectedErrors } from './harness.mjs'

const run = promisify(execFile)
const AGENT = 'e2e-tour-agent'
const T = 15_000
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null

let h = null
const made = []
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
async function waitFor(fn, what, timeout = T) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(50)
  }
  throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
}
const git = (cwd, ...args) => run('git', ['-c', 'user.email=e2e@example.test', '-c', 'user.name=e2e', ...args], { cwd })
async function put(root, files) {
  for (const [rel, body] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true })
    await writeFile(join(root, rel), body)
  }
}
async function makeRepo(dir, files) {
  await mkdir(dir)
  await put(dir, files)
  await git(dir, 'init', '-q', '-b', 'main')
  await git(dir, 'add', '.')
  await git(dir, 'commit', '-q', '-m', 'first')
  return dir
}

const rpc = (page, method, ...args) =>
  page.evaluate(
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

async function main() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'zumibot-e2e-tour-')))
  made.push(base)
  const agentsDir = join(base, 'agents')
  await mkdir(agentsDir)
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Tour e2e agent.\nmodel: haiku\n---\nTest agent.\n`)
  const promptLog = join(base, 'prompts.txt')
  const failFlag = join(base, 'fail')

  const small = await makeRepo(join(base, 'small'), { 'src/types.ts': 'export type A = 1\n', 'src/use.ts': 'const a = 1\n' })
  await put(small, { 'src/types.ts': 'export type A = 1 | 2\n', 'src/use.ts': 'const a = 2\n' })

  // 35 changed files: enough of each layer, a lockfile, a secret, a binary, a rename and a deletion.
  const before = { 'yarn.lock': 'a\n', '.env': 'TOKEN=old-secret-value\n', 'old.ts': 'one\ntwo\nthree\nfour\n', 'gone.ts': 'x\n' }
  const body = (i, edit) =>
    Array.from({ length: 40 }, (_, n) => `const v${n} = ${n === 3 || n === 30 ? edit : i} // ${'long '.repeat(n === 3 ? 30 : 1)}`).join(
      '\n'
    ) + '\n'
  for (let i = 0; i < 28; i++)
    before[`src/${['types/t', 'logic/l', 'ui/v', 'tests/x'][i % 4]}${i}.${['ts', 'ts', 'tsx', 'test.ts'][i % 4]}`] = body(i, 'old')
  const big = await makeRepo(join(base, 'big'), before)
  await put(
    big,
    Object.fromEntries(
      Object.keys(before)
        .filter((p) => p.startsWith('src/'))
        .map((p, i) => [p, body(i, 'edited')])
    )
  )
  await put(big, {
    'yarn.lock': 'b\n',
    '.env': 'TOKEN=new-secret-value\n',
    'logo.png': Buffer.from([1, 0, 2]),
    'NOTES.md': 'notes\n',
    'src/new.ts': 'export {}\n'
  })
  await git(big, 'mv', 'old.ts', 'renamed.ts')
  await put(big, { 'renamed.ts': 'one\ntwo\nthree\n4\n' })
  await rm(join(big, 'gone.ts'))
  const clean = await makeRepo(join(base, 'clean'), { 'a.ts': 'a\n' })

  h = await start({ fake: true, agentsDir, env: { FAKE_TOUR_IN: promptLog, FAKE_TOUR_FAIL_IF: failFlag, FAKE_TOUR_MS: '1200' } })
  const page = h.page
  const shot = async (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) })
  if (shots) await mkdir(shots, { recursive: true })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  const chats = {}
  for (const [name, dir] of Object.entries({ small, big, clean })) chats[name] = (await rpc(page, 'chats:create', AGENT, dir)).id
  const $ = (id) => page.locator(tid(id))
  const open = async (name) => {
    await page.goto(`${h.origin}/chat/${chats[name]}`)
    await $('chat-git').waitFor({ timeout: T })
    await $('chat-git').click()
    await $('changes-panel').waitFor({ timeout: T })
  }
  const pos = () => $('tour-pos').textContent()
  const prompts = () =>
    readFile(promptLog, 'utf8').then(
      (s) => s.split('\n---\n').length - 1,
      () => 0
    )

  // 1. no changes: no button
  await open('clean')
  await $('changes-clean').waitFor({ timeout: T })
  assert((await $('tour-open').count()) === 0, 'a clean chat offers a tour')
  ok('1 a chat with no changes has no Tour button')

  // 2. a small diff, after one message, so there is a reason to cite
  await open('small')
  await rpc(page, 'chats:send', chats.small, 'Allow a second value')
  await waitFor(async () => !(await $('tour-open').isDisabled()), 'Tour enabled once the turn ended')
  assert((await prompts()) === 0, 'a tour ran by itself')
  await $('tour-open').click()
  await $('tour-running').waitFor({ timeout: T })
  await $('tour-overview').waitFor({ timeout: T })
  assert((await $('tour-facts').textContent()).startsWith('1 stop · 2 files'), 'the overview counts')
  await $('tour-next').click()
  assert((await pos()) === '1 of 1', `the counter reads ${await pos()}`)
  assert((await $('tour-why').textContent()).includes('The first message asks for it.'), 'the cited reason')
  assert((await $('tour-stop').textContent()).includes('export type A = 1 | 2'), 'the real line')
  await shot('small-stop')
  ok('2 a small diff: one call on a click, an overview, a stop with the real lines')

  // 3. the tour goes with its chat, and comes back without a new call
  await open('big')
  // The rename is staged and then edited, so it has a row under Staged Changes and one under Changes.
  await waitFor(async () => (await $('change-row').count()) === 36, '35 changed files in 36 rows')
  assert((await $('tour-open').textContent()) === 'Tour', "another chat's tour shows")
  await open('small')
  await waitFor(async () => (await $('tour-open').textContent()) === 'Open tour', 'the kept tour')
  assert((await prompts()) === 1, 'opening it again made a call')
  // the code changes: kept, but marked, with its own old line
  await $('tour-open').click()
  await put(small, { 'src/types.ts': 'export type A = 3\n' })
  await $('changes-refresh').click()
  await $('tour-stale').waitFor({ timeout: T })
  await $('tour-next').click()
  assert((await $('tour-stop').textContent()).includes('export type A = 1 | 2'), 'the old explanation sits beside new code')
  await shot('small-stale')
  // a Refresh that fails says so and keeps the old tour, still marked
  await writeFile(failFlag, '')
  await $('tour-refresh').click()
  await $('tour-error').waitFor({ timeout: T })
  assert((await $('tour-stale').count()) === 1 && (await $('tour-body').count()) === 1, 'a failed Refresh dropped the old tour')
  await shot('small-error')
  await rm(failFlag)
  await $('tour-retry').click()
  await $('tour-running').waitFor({ timeout: T })
  await $('tour-overview').waitFor({ timeout: T })
  assert((await $('tour-stale').count()) === 0, 'a fresh tour is marked out of date')
  ok('3 per chat, kept without a new call, out of date after an edit, a failed Refresh keeps it, Retry makes it current')

  // 4. big diff: cancel, then a whole run by keyboard only
  await open('big')
  await $('tour-open').click()
  await $('tour-cancel').click()
  await waitFor(async () => (await $('tour-running').count()) === 0, 'the cancel')
  await $('tour-back-to-files').click()
  await $('tour-open').focus()
  await page.keyboard.press('Enter')
  await $('tour-overview').waitFor({ timeout: T })
  const facts = await $('tour-overview').textContent()
  assert(facts.includes('35 files changed') && facts.includes('3 files were not read'), `the overview reads ${facts}`)
  await shot('big-overview')
  const layers = []
  for (;;) {
    await page.keyboard.press('ArrowRight')
    if ((await pos()) === 'Not covered') break
    layers.push((await $('tour-title').textContent()).split(':')[0])
  }
  const order = ['core', 'logic', 'ui', 'tests', 'docs']
  assert(layers.length >= 5 && layers.every((l, i) => i === 0 || order.indexOf(l) >= order.indexOf(layers[i - 1])), `order ${layers}`)
  const rest = await $('tour-rest-row').evaluateAll((els) => els.map((e) => e.textContent))
  for (const want of ['.envNot read: may hold secrets', 'yarn.lockNot read: lockfile', 'logo.pngNot read: binary'])
    assert(rest.includes(want), `${want} is missing from ${rest}`)
  assert(
    rest.some((r) => r.endsWith('Read, but in no stop')),
    'the uncovered file is missing'
  )
  await shot('big-rest')
  const sent = await readFile(promptLog, 'utf8')
  assert(!sent.includes('secret-value'), 'the .env contents reached the model')
  ok(`4 35 files by keyboard: ${layers.length} stops in order ${[...new Set(layers)].join(' > ')}, left-out files listed, no secret sent`)

  // 5. comments: a whole part by keyboard, arrows typed in the field stay there; selected lines; one from the file list
  await page.keyboard.press('ArrowLeft')
  const at = await pos()
  await $('tour-comment').first().focus()
  await page.keyboard.press('Enter')
  await $('review-form-text').waitFor({ timeout: T })
  await page.keyboard.type('ab')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('X')
  assert((await pos()) === at, 'an arrow key in the comment field moved the tour')
  assert((await $('review-form-text').inputValue()) === 'aXb', 'the field did not get the arrow key')
  await page.keyboard.press('Enter')
  await $('review-row').waitFor({ timeout: T })
  await $('tour-list-toggle').click()
  await shot('big-stop-list')
  await $('tour-stops').locator('button').nth(0).click()
  assert((await pos()).startsWith('1 of'), 'the stop list did not jump')
  const file = $('tour-file').first()
  const box = await file.locator('[data-kind="add"] .code').first().boundingBox()
  await page.mouse.move(box.x + 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 90, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  await $('selection-menu').waitFor({ timeout: T })
  await shot('big-select')
  await $('selection-comment').click()
  await $('review-form-text').fill('second')
  await $('review-add').click()
  for (let i = 0; i < 20 && (await pos()) !== 'Not covered'; i++) await $('tour-next').click()
  const link = $('tour-rest-row').locator('button').first()
  const path = await link.textContent()
  await link.click()
  await waitFor(async () => (await $('change-path').textContent()) === path, 'the linked diff')
  await page.locator(`${tid('change-row')}[data-path="${path}"]`).waitFor()
  assert((await $('review-row').count()) === 2, 'both tour comments are in the draft')
  await $('tour-open').click()
  await $('review-send').click()
  await waitFor(async () => {
    const items = await readFile(join(h.dataDir, 'chats', `${chats.big}.json`), 'utf8').then(JSON.parse, () => [])
    return items.some(
      (i) => i.type === 'user' && i.text.startsWith('Review of 2 places') && i.text.includes('aXb') && i.text.includes('second')
    )
  }, 'one review with both comments')
  ok('5 comments by keyboard and by selection, the uncovered file opens, one review sent')

  // 6. phone width and dark mode
  await page.setViewportSize({ width: 375, height: 812 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(`${h.origin}/chat/${chats.big}`)
  await waitFor(
    async () => (await page.locator('.changes-panel, ' + tid('side-panel-button') + ', ' + tid('chat-git')).count()) > 0,
    'the phone page'
  )
  if ((await $('changes-panel').count()) === 0) await $('chat-git').click()
  await $('tour-open').click()
  await $('tour-body').waitFor({ timeout: T })
  await shot('phone-dark-overview')
  await $('tour-next').click()
  await $('tour-stop').waitFor({ timeout: T })
  await shot('phone-dark-stop')
  const wide = await page.evaluate(() => {
    const p = document.querySelector('[data-testid="tour"]').getBoundingClientRect()
    const b = document.querySelector('[data-testid="tour-body"]')
    const nav = document.querySelector('[data-testid="tour-next"]').getBoundingClientRect()
    return { left: p.left, right: p.right, over: b.scrollWidth - b.clientWidth, navRight: nav.right, navBottom: nav.bottom }
  })
  assert(
    wide.left >= 0 && wide.right <= 375 && wide.over <= 0 && wide.navRight <= 375 && wide.navBottom <= 812,
    `phone layout ${JSON.stringify(wide)}`
  )
  ok('6 at phone width in dark mode the tour fits, with its steps on screen')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

let failed = false
const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void h?.stop().finally(() => process.exit(1))
}, 2 * 60_000)
timer.unref()
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
  if (shots && h) await h.page.screenshot({ path: join(shots, 'failed.png') }).catch(() => {})
} finally {
  await h?.stop().catch(() => {})
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:tour FAILED' : 'e2e:tour passed')
process.exit(failed ? 1 : 0)
