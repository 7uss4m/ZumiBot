// End-to-end check of "Why this line?" in the built server + web UI (local mode), against the FAKE claude: no login or
// quota is used. Usage: npm run e2e:lineage   (builds first)
//
// Chat A's agent edits post.md and notes.txt in a throwaway git repo. The files on disk then get that text plus one line
// added by hand. A second chat in the same folder opens the view, finds chat A behind a line, and asks its agent.
// ZUMIBOT_E2E_SHOTS=<folder> also saves screenshots there. Only the mkdtemp dir made here is deleted.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const AGENT = 'e2e-lines-agent'
const T = 20_000
const HERE = dirname(fileURLToPath(import.meta.url))
const SHOTS = process.env.ZUMIBOT_E2E_SHOTS
const tid = (id) => `[data-testid="${id}"]`
const ok = (m) => console.log(`ok ${m}`)
const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const chatIdOf = (page) => new URL(page.url()).pathname.replace(/^\/chat\//, '')

let h = null
let work = null

async function newChat(page, text) {
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).click()
  await page.locator(tid('new-chat')).click()
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'), null, {
    timeout: 5_000
  })
  await page.locator(tid('composer-input')).fill(text)
  await page.locator(tid('send-button')).click()
  await page.locator(tid('agent-message')).last().waitFor({ timeout: T })
  return chatIdOf(page)
}

async function main() {
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-lineage-'))
  execFileSync('git', ['init', '-q'], { cwd: work })
  h = await start({ mode: 'local', fake: true, env: { ZUMIBOT_TEST_PICK_FOLDER: work } })
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Lines e2e agent.\nmodel: haiku\ncolor: purple\n---\nYou are a test agent.\n`
  )
  await copyFile(join(HERE, 'fixtures', 'files-script.jsonl'), h.script)
  const page = h.page
  await page.reload()
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  const chatA = await newChat(page, 'change the files')
  await writeFile(join(work, 'post.md'), '# Post\nalpha\nBETA\ngamma\n\ndelta\nby hand\n')
  await writeFile(join(work, 'notes.txt'), 'one\ntwo\n')
  await writeFile(join(work, '.gitignore'), '.env\n')
  await writeFile(join(work, '.env'), 'SECRET=1\n')

  await copyFile(join(HERE, '..', 'backend', 'tests', 'fixtures', 'stream', 'basic.jsonl'), h.script)
  const chatB = await newChat(page, 'hello')
  assert(chatA !== chatB, 'two chats')
  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-open-lines')).click()
  await page.locator(tid('lines-file')).first().waitFor({ timeout: T })
  const names = await page.locator(`${tid('lines-file')} .file-name`).allTextContents()
  assert(names.includes('post.md') && !names.includes('.env'), `lists repo files without ignored ones (${names})`)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'list.png') })
  ok('the list shows repo files and no ignored file')

  await page.locator(tid('lines-search')).fill('post')
  await page.locator(tid('lines-file')).click()
  const line = (n) => page.locator(`${tid('lines-panel')} ${tid('diff-row')}`).nth(n - 1)
  const card = page.locator(tid('lines-card'))
  await line(3).locator('.code').click()
  await card.waitFor({ timeout: T })
  const text = await card.textContent()
  assert(text.includes('change the files') && /This reply cost \$/.test(text), `the card has the prompt and cost (${text})`)
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'card.png') })
  ok('a recorded line shows its agent, prompt and cost')

  for (const n of [1, 7]) {
    await line(n).locator('.code').click()
    await page.waitForFunction((s) => document.querySelector(s)?.textContent.startsWith('Unknown'), tid('lines-card'), { timeout: 5_000 })
  }
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'unknown.png') })
  ok('an older line and a hand-added line are Unknown')

  await line(3).locator('.code').click()
  await page.locator(tid('lines-ask')).click()
  await page.waitForURL((u) => u.pathname === `/chat/${chatA}`, { timeout: T })
  const quoted = await page.waitForFunction((s) => document.querySelector(`${s} pre`)?.textContent, tid('composer-input'), { timeout: T })
  assert((await quoted.jsonValue()).trim() === 'BETA', 'the line is quoted in the composer')
  assert((await page.locator(tid('agent-message')).count()) === 1, 'nothing was sent')
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'ask.png') })
  ok('Ask opens chat A with the line quoted and sends nothing')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${h.origin}/chat/${chatB}`)
  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-open-lines')).click()
  await page.locator(tid('lines-file')).filter({ hasText: 'post.md' }).click()
  await line(3).locator('.code').click()
  await page.locator(tid('lines-show')).waitFor({ timeout: T })
  if (SHOTS) await page.screenshot({ path: join(SHOTS, 'phone.png') })
  await page.locator(tid('lines-show')).click()
  await page.waitForURL((u) => u.pathname === `/chat/${chatA}`, { timeout: T })
  await page.locator(tid('lines-panel')).waitFor({ state: 'detached', timeout: T })
  ok('on a phone the card opens and Show in chat goes to chat A')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

let code = 0
const timer = setTimeout(() => {
  console.error('FAIL: overall timeout 2 min')
  void h?.stop().finally(() => process.exit(1))
}, 120_000)
timer.unref()
try {
  await main()
  console.log('LINEAGE E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
  if (SHOTS) await h?.page.screenshot({ path: join(SHOTS, 'fail.png') }).catch(() => {})
} finally {
  await h?.stop().catch(() => {})
  if (work) await rm(work, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
