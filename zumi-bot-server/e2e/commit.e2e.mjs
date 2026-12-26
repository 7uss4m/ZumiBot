// End-to-end check of the Changes panel's stage, unstage, discard and commit in the built server + web UI against the FAKE
// claude (no login, no quota). Usage: npm run e2e:commit   (builds first). `-- --shots <dir>` also saves screenshots there.
//
// Hard rules enforced here:
//  - the harness gives the server a throwaway HOME, data dir and vault key; nothing in ~/.claude is touched;
//  - every repo written to is made here in a mkdtemp dir, deleted in `finally`; the server and Chrome are stopped there too.
//
// DOM hooks relied on (data-testid): agent-row, chat-git, changes-panel, changes-clean, change-group-*, change-row (+ data-path,
//   data-area), change-stage, change-unstage, change-discard, file-body, commit-box, commit-message, commit-write, commit-send,
//   commit-error; and the confirm dialog by role.

import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { start, unexpectedErrors } from './harness.mjs'

const run = promisify(execFile)
const AGENT = 'e2e-commit-agent'
const T = 15_000
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null

let h = null
const made = []
const ok = (m) => console.log(`ok ${m}`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
async function waitFor(fn, what, timeout = T) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
}
const tid = (id) => `[data-testid="${id}"]`
const git = async (cwd, ...args) => (await run('git', args, { cwd })).stdout

async function main() {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'zumibot-e2e-commit-')))
  made.push(base)
  const agentsDir = join(base, 'agents')
  await mkdir(agentsDir)
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Commit e2e agent.\nmodel: haiku\n---\nTest agent.\n`)
  const repo = join(base, 'repo')
  await mkdir(repo)
  const put = (p, body) => writeFile(join(repo, p), body)
  const status = async () => (await git(repo, 'status', '--porcelain')).split('\n').filter(Boolean).sort().join('|')
  const isStatus = (want) =>
    waitFor(async () => (await status()) === want, `git status "${want}"`).catch(async (e) => {
      throw new Error(`${e.message}, got "${await status()}"`)
    })
  await git(repo, 'init', '-q', '-b', 'main')
  await git(repo, 'config', 'user.email', 'e2e@example.test')
  await git(repo, 'config', 'user.name', 'e2e')
  await git(repo, 'config', 'commit.gpgsign', 'false')
  for (const p of ['a.ts', 'b.ts', 'c.ts']) await put(p, 'one\n')
  await git(repo, 'add', '.')
  await git(repo, 'commit', '-q', '-m', 'first')
  for (const p of ['a.ts', 'b.ts', 'c.ts']) await put(p, 'one\ntwo\n')
  await put('cache.db', 'junk\n')

  h = await start({ fake: true, agentsDir })
  const page = h.page
  page.setDefaultTimeout(T)
  const $ = (id) => page.locator(tid(id))
  const shot = async (name) => shots && page.screenshot({ path: join(shots, `${name}.png`) })
  if (shots) await mkdir(shots, { recursive: true })
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).waitFor({ timeout: 30_000 })
  const id = await page.evaluate(
    async ({ agent, dir }) => {
      const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/ws`)
      await new Promise((res) => (ws.onopen = res))
      return new Promise((res, rej) => {
        ws.onmessage = (e) => {
          const m = JSON.parse(e.data)
          if (m.id !== 1) return
          ws.close()
          m.ok ? res(m.value.id) : rej(new Error(m.error))
        }
        ws.send(JSON.stringify({ id: 1, method: 'chats:create', args: [agent, dir] }))
      })
    },
    { agent: AGENT, dir: repo }
  )
  await page.goto(`${h.origin}/chat/${id}`)
  await $('chat-git').click({ timeout: T })
  const row = (area, path) => page.locator(`${tid(`change-group-${area}`)} ${tid('change-row')}[data-path="${path}"]`)
  // `has` is matched inside the wrap, so the group is named outside it.
  const wrapOf = (area, path) =>
    $(`change-group-${area}`).locator('.change-row-wrap', { has: page.locator(`${tid('change-row')}[data-path="${path}"]`) })
  const press = async (area, path, action) => {
    const wrap = wrapOf(area, path)
    await wrap.hover()
    await wrap.locator(tid(`change-${action}`)).click()
  }
  const answer = (name) => page.getByRole('dialog').getByRole('button', { name, exact: true }).click()

  // 1. stage and unstage one file
  await row('work', 'a.ts').waitFor({ timeout: T })
  assert(await $('commit-send').isDisabled(), 'Commit is on without a message')
  await press('work', 'a.ts', 'stage')
  await row('index', 'a.ts').waitFor({ timeout: T })
  await isStatus(' M b.ts| M c.ts|?? cache.db|M  a.ts')
  await press('index', 'a.ts', 'unstage')
  await row('work', 'a.ts').waitFor({ timeout: T })
  await press('work', 'a.ts', 'stage')
  await row('index', 'a.ts').waitFor({ timeout: T })
  ok('1 a file is staged and unstaged from its row')

  // 2. a file edited after staging has two rows, each with its own diff
  await put('a.ts', 'one\ntwo\nthree\n')
  await $('changes-refresh').click()
  await row('work', 'a.ts').click({ timeout: T })
  await waitFor(async () => /three/.test(await $('file-body').textContent()), 'the unstaged part')
  await row('index', 'a.ts').click()
  await waitFor(async () => {
    const t = await $('file-body').textContent()
    return /two/.test(t) && !/three/.test(t)
  }, 'the staged part alone')
  await wrapOf('work', 'b.ts').hover()
  await shot('groups')
  ok('2 staged and unstaged parts show apart')

  // 3. discard asks first, Cancel keeps the file, and an untracked file is deleted
  await press('work', 'b.ts', 'discard')
  await answer('Cancel')
  assert((await readFile(join(repo, 'b.ts'), 'utf8')) === 'one\ntwo\n', 'Cancel discarded the change')
  await press('work', 'b.ts', 'discard')
  await shot('discard')
  await answer('Discard changes')
  await row('work', 'b.ts').waitFor({ state: 'detached', timeout: T })
  assert((await readFile(join(repo, 'b.ts'), 'utf8')) === 'one\n', 'b.ts was not restored')
  await press('work', 'cache.db', 'discard')
  await answer('Delete file')
  await waitFor(async () => (await stat(join(repo, 'cache.db')).catch(() => null)) === null, 'cache.db to be deleted')
  await isStatus(' M c.ts|MM a.ts')
  ok('3 discard asks, then restores or deletes')

  // 4. the written message describes the staged part; Ctrl+Enter commits only that
  await $('commit-write').click()
  await waitFor(async () => (await $('commit-message').inputValue()) === 'Change a.ts', 'the written message')
  await page.reload()
  await $('chat-git').click({ timeout: T })
  await $('commit-message').waitFor({ timeout: T })
  assert((await $('commit-message').inputValue()) === 'Change a.ts', 'the message was lost on a reload')
  await $('commit-message').press('Control+Enter')
  await isStatus(' M a.ts| M c.ts')
  assert((await git(repo, 'log', '-1', '--format=%s')).trim() === 'Change a.ts', 'the commit message')
  await waitFor(async () => (await $('commit-message').inputValue()) === '', 'the box to clear')
  ok('4 the sparkle writes and Ctrl+Enter commits what is staged')

  // 5. a refusing hook keeps the message and says why
  const hook = join(repo, '.git/hooks/pre-commit')
  await writeFile(hook, '#!/bin/sh\necho "error: lint says no" >&2\nexit 1\n')
  await chmod(hook, 0o755)
  await $('commit-message').fill('The rest\n\nWith a body')
  await $('commit-send').click()
  await answer('Cancel')
  await isStatus(' M a.ts| M c.ts')
  await $('commit-send').click()
  await shot('stage-all')
  await answer('Stage all and commit')
  await waitFor(async () => /lint says no/.test(await $('commit-error').textContent({ timeout: T })), "the hook's reason")
  assert((await $('commit-message').inputValue()) === 'The rest\n\nWith a body', 'a refused commit lost the message')
  await shot('refused')
  await rm(hook)
  ok('5 a refused commit keeps the message')

  // 6. now everything is staged, so the button commits it at once
  await $('commit-send').click()
  await $('changes-clean').waitFor({ timeout: T })
  assert((await git(repo, 'log', '-1', '--format=%b')).trim() === 'With a body', 'the body')
  assert((await $('commit-box').count()) === 0, 'a clean repo shows the commit box')
  ok('6 committed, and the panel is clean')

  const errors = unexpectedErrors(h.errors, [/pre-commit|lint says no/])
  assert(errors.length === 0, `page errors: ${errors.join('\n')}`)
}

let failed = false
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
console.log(failed ? 'e2e:commit FAILED' : 'e2e:commit passed')
process.exit(failed ? 1 : 0)
