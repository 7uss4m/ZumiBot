// End-to-end check of Settings › Backup & restore in the built server + web UI, against the FAKE claude: no real CLI turn is
// sent. Usage: npm run e2e:backup   (builds first)
//
// Hard rules enforced here:
//  - nothing in the real ~/.claude or data folder is touched: each server gets the harness's throwaway HOME and data dir;
//  - the servers and Chrome started here are stopped in `finally`; overall timeout 3 min.
// Server A downloads a backup through the page's link. Server B uploads it through the page, restores, exits with the restart
// code (the harness has no supervisor, so the suite starts it again, as systemd or the desktop shell would), and the page
// reloads once the restore is applied. Then B's data folder holds A's files, its own sign-in-like files stay, what it replaced
// is in before-restore-*, and its ~/.claude is merged.
//
// DOM hooks relied on (data-testid): settings-backup, backup-download, backup-file, backup-summary, backup-restore,
//   restoring-overlay, backup-last.

import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`

async function put(path, text) {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, text)
}

async function waitFor(fn, timeout, what) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await sleep(100)
  }
  throw new Error(`ASSERT FAILED: timed out after ${timeout} ms waiting for ${what}`)
}

// The restart itself drops the socket and fails the status polls: those lines are expected.
const ALLOW = [/WebSocket/i, /ERR_CONNECTION_REFUSED/, /Failed to load resource/, /ERR_EMPTY_RESPONSE/, /net::/]

let a = null
let b = null
const timer = setTimeout(() => {
  console.error('FAIL: overall timeout')
  process.exit(1)
}, OVERALL_TIMEOUT)

try {
  a = await start({ fake: true })
  const homeA = join(a.root, 'home')
  await put(join(a.dataDir, 'attachments', 'from-a.txt'), 'made on A')
  await put(join(a.dataDir, 'auth.json'), '{"a":"sign-in of A"}')
  await put(join(homeA, '.claude', 'agents', 'mover.md'), '---\nname: mover\ndescription: d\n---\nA')
  await put(join(homeA, '.claude', 'projects', '-p', 's.jsonl'), '{"from":"A"}\n')
  await put(join(homeA, '.claude', '.credentials.json'), 'TOKEN OF A')

  await a.page.goto(`${a.origin}/settings/backup`)
  await a.page.waitForSelector(tid('settings-backup'), { timeout: T })
  const [download] = await Promise.all([a.page.waitForEvent('download', { timeout: T }), a.page.click(tid('backup-download'))])
  assert(/^zumibot-backup-\d{4}-\d{2}-\d{2}-\d{4}\.zip$/.test(download.suggestedFilename()), `file name ${download.suggestedFilename()}`)
  const zip = join(a.root, 'backup.zip') // removed with A's temp root
  await download.saveAs(zip)
  ok('server A: Download backup saved a zip')

  b = await start({ fake: true })
  const homeB = join(b.root, 'home')
  await put(join(b.dataDir, 'attachments', 'b-only.txt'), 'made on B')
  await put(join(homeB, '.claude', 'agents', 'mover.md'), 'B version')
  await put(join(homeB, '.claude', 'agents', 'b-agent.md'), 'only on B')

  await b.page.goto(`${b.origin}/settings/backup`)
  await b.page.waitForSelector(tid('settings-backup'), { timeout: T })
  await b.page.setInputFiles(tid('backup-file'), zip)
  await b.page.waitForSelector(tid('backup-summary'), { timeout: T })
  const summary = await b.page.textContent(tid('backup-summary'))
  assert(summary.includes('1 agent'), `summary names the agent: ${summary}`)
  assert(summary.includes('home folder was'), 'another home folder is warned about')
  ok('server B: upload checked and summarised')

  await b.page.click(tid('backup-restore'))
  await b.page.waitForSelector(tid('restoring-overlay'), { timeout: T })
  await waitFor(() => b.exitLog.length > 0, T, 'server B to exit for the restart')
  assert(b.exitLog[0].code === 75, `restart exit code ${JSON.stringify(b.exitLog[0])}`)
  ok('server B: Restore exits with the restart code')

  await b.restartServer()
  await b.page.waitForSelector(tid('backup-last'), { timeout: 30_000 })
  const last = await b.page.textContent(tid('backup-last'))
  assert(last.includes('Restored a backup'), `result line: ${last}`)
  assert((await b.page.$(tid('restoring-overlay'))) === null, 'overlay gone after the reload')
  ok('server B: page reloaded and shows the result')

  assert((await readFile(join(b.dataDir, 'attachments', 'from-a.txt'), 'utf8')) === 'made on A', 'A data is in B')
  assert(!existsSync(join(b.dataDir, 'attachments', 'b-only.txt')), 'B data replaced')
  assert(!(await readFile(join(b.dataDir, 'auth.json'), 'utf8').catch(() => '')).includes('sign-in of A'), "A's sign-in never reaches B")
  const aside = (await readdir(b.dataDir)).find((n) => n.startsWith('before-restore-'))
  assert(aside, 'a before-restore folder')
  assert((await readFile(join(b.dataDir, aside, 'attachments', 'b-only.txt'), 'utf8')) === 'made on B', 'B data kept aside')
  assert((await readFile(join(homeB, '.claude', 'agents', 'mover.md'), 'utf8')).endsWith('A'), 'agent from the backup')
  assert((await readFile(join(homeB, '.claude', 'agents', 'b-agent.md'), 'utf8')) === 'only on B', "B's own agent stays")
  assert((await readFile(join(b.dataDir, aside, 'claude', 'agents', 'mover.md'), 'utf8')) === 'B version', 'replaced agent kept aside')
  assert(existsSync(join(homeB, '.claude', 'projects', '-p', 's.jsonl')), 'session logs restored')
  assert(!existsSync(join(homeB, '.claude', '.credentials.json')), 'Claude login never carried')
  ok('server B: data replaced, own files kept, ~/.claude merged')

  const bad = [...unexpectedErrors(a.errors, ALLOW), ...unexpectedErrors(b.errors, ALLOW)]
  assert(bad.length === 0, `unexpected errors:\n${bad.join('\n')}`)
  console.log('PASS backup')
} catch (err) {
  console.error(err instanceof Error ? err.message : err)
  for (const e of [...(a?.errors ?? []), ...(b?.errors ?? [])]) console.error(`  ${e}`)
  process.exitCode = 1
} finally {
  clearTimeout(timer)
  await a?.stop().catch(() => {})
  await b?.stop().catch(() => {})
}
