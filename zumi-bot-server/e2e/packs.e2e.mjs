// End-to-end round trip of an agent pack (.zumipack) through the real UI, in the built server + web UI (local mode), against
// the FAKE claude: no real CLI turn is sent, so no login or quota is used. Usage: npm run e2e:packs   (builds the server first)
//
// Server A holds the agent `reviewer` (a hook, an MCP server with a plain env value and a `${vault:GH}` one), the agent `coder`, a
// user skill `pr-review` with an executable script, and a workflow that names both agents in a Room step with a step rule. The
// suite exports through Agent Studio's More menu, then starts server B (fresh data dir, home and agents dir, with its own `coder`)
// and imports the saved file from the sidebar New menu: the review must show what will run, install must write only what was
// ticked, and the files on disk are checked.
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives each server a throwaway HOME, agents dir and data dir (CLAUDE_CONFIG_DIR is
//    dropped, so the skills folder is the throwaway HOME's);
//  - only the mkdtemp dir created here (plus the harness's own temp roots) is deleted, in `finally`;
//  - the servers and Chrome started here are stopped in `finally` (each server one at a time); overall timeout 3 min.
//
// DOM hooks relied on (data-testid): agent-row (+ data-agent-name), agent-menu-edit, editor-more, editor-export-pack,
//   pack-export-dialog, pack-name, pack-skills-<name>, pack-workflows-<id>, pack-key-<ENV>, pack-sharing, pack-agent-<name>,
//   pack-banner, pack-download, new-agent, new-menu-import-pack, pack-import-dialog, pack-import-banner, import-agent-<name>,
//   import-agent-tick-<name>, import-rename-<name>, import-hook-<agent>-<id>, import-server-<agent>-<server>,
//   import-blank-<agent>-<server>-<env>, import-skill-<name>, import-skill-tick-<name>, import-workflow-<id>,
//   import-rule-<workflow>-<step>/<index>, import-keys-<ENV> (a SearchSelect), import-keys-used-<ENV>, import-folder-pick-<id>,
//   import-folder-path-<id>, import-blockers, import-install, import-error, pack-notice.

import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import YAML from 'yaml'
import { pickOption, selectValue, start, unexpectedErrors } from './harness.mjs'

const OVERALL_TIMEOUT = 3 * 60_000
const T = 20_000
const PLAIN = 'verbose-plain-value'

let h = null
let work = null
const t0 = Date.now()
const ok = (m) => console.log(`ok ${m}  [${((Date.now() - t0) / 1000).toFixed(1)}s]`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`

// One raw RPC over a fresh /ws socket from the page, so the auth cookie rides along.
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
const KEY_VALUE = 'e2e-api-key-value-98765'

async function stop() {
  if (!h) return
  const cur = h
  const pid = cur.server.pid
  h = null
  await Promise.race([cur.stop().catch(() => {}), sleep(30_000)])
  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    /* already gone */
  }
}

const agentFile = (name, extra = '') =>
  `---\nname: ${name}\ndescription: ${name} helps with the e2e.\nmodel: haiku\n${extra}---\nYou are ${name}.\n`
const frontmatter = async (path) => YAML.parse(/^---\n([\s\S]*?)\n---/.exec(await readFile(path, 'utf8'))[1])

const base = { x: 0, y: 0 }
const workflowA = (cwd) => ({
  id: 'flowa',
  name: 'Review flow',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [
    { ...base, id: 't', name: 'Start', handle: 't', kind: 'trigger' },
    {
      ...base,
      id: 'room1',
      name: 'Talk',
      handle: 'talk',
      kind: 'room',
      room: '',
      prompt: 'Review the change',
      members: ['reviewer', 'coder'],
      role: '',
      cwd,
      rules: [{ tool: 'Bash', command: 'npm test' }]
    }
  ],
  edges: [{ id: 'e1', from: 't', port: 'out', to: 'room1' }],
  nextRunAt: null,
  createdAt: 1,
  updatedAt: 1
})

/** Opens an agent in Agent Studio from its sidebar row's menu, as a user does. */
async function openStudio(page, name) {
  const row = page.locator(`${tid('agent-row')}[data-agent-name="${name}"]`)
  await row.waitFor({ timeout: 30_000 })
  await row.hover()
  await page.getByRole('button', { name: new RegExp(`^${name.replace('-', '.')} options$`, 'i') }).click()
  await page.locator(tid('agent-menu-edit')).click()
  await page.locator(tid('editor-more')).waitFor({ timeout: T })
}

async function exportPack(packFile) {
  const proj = join(work, 'proj')
  await mkdir(proj, { recursive: true })
  const agents = join(work, 'a-agents')
  const data = join(work, 'a-data')
  await mkdir(agents, { recursive: true })
  await mkdir(data, { recursive: true })
  await writeFile(
    join(agents, 'reviewer.md'),
    agentFile(
      'reviewer',
      'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./audit.sh\n' +
        `mcpServers:\n  - gh:\n      command: npx\n      args: ["@mcp/github"]\n      env:\n        LOG_LEVEL: ${PLAIN}\n        GH: "\${vault:GH}"\n`
    )
  )
  await writeFile(join(agents, 'coder.md'), agentFile('coder'))
  await writeFile(join(data, 'workflows.json'), JSON.stringify([workflowA(proj)]))
  h = await start({ mode: 'local', fake: true, agentsDir: agents, dataDir: data, env: { CLAUDE_CONFIG_DIR: undefined } })
  const skill = join(h.root, 'home', '.claude', 'skills', 'pr-review')
  await mkdir(join(skill, 'scripts'), { recursive: true })
  await writeFile(join(skill, 'SKILL.md'), '---\nname: pr-review\ndescription: Reviews pull requests.\n---\nReview carefully.\n')
  await writeFile(join(skill, 'scripts', 'check.sh'), '#!/bin/sh\necho checked\n')
  await chmod(join(skill, 'scripts', 'check.sh'), 0o755)
  const page = h.page

  await openStudio(page, 'reviewer')
  await page.locator(tid('editor-more')).click()
  await page.locator(tid('editor-export-pack')).click()
  const dialog = page.locator(tid('pack-export-dialog'))
  await dialog.waitFor({ timeout: T })
  await page.locator(tid('pack-name')).waitFor({ timeout: T })
  await page.locator(tid('pack-name')).fill('dev-team')
  await page.locator(tid('pack-skills-pr-review')).check()
  const flowBox = page.locator(tid('pack-workflows-flowa'))
  assert(!(await flowBox.isDisabled()), `the workflow can be exported: ${await flowBox.locator('xpath=ancestor::label').textContent()}`)
  await flowBox.check()
  // The key name the pack will ask for is listed and stays: the agent file refers to it.
  const key = page.locator(tid('pack-key-GH'))
  await key.waitFor({ timeout: T })
  assert(await key.isChecked(), 'the GH key name is included')
  assert(await key.isDisabled(), 'a key the agent file refers to cannot be left out')
  // The preview follows the ticks: wait for it to show the room's agent, then Download unlocks.
  await page.locator(tid('pack-agent-coder')).waitFor({ timeout: T })
  await page.locator(tid('pack-agent-reviewer')).waitFor({ timeout: T })
  assert((await page.locator(tid('pack-banner')).count()) === 0, 'nothing refuses the pack')
  const sharing = await page.locator(tid('pack-sharing')).textContent()
  assert(!sharing.includes(PLAIN), 'the plain env value is not shared')
  const download = page.locator(tid('pack-download'))
  await page.waitForFunction(() => !document.querySelector('[data-testid="pack-download"]')?.disabled, null, { timeout: T })
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: T }), download.click()])
  assert(dl.suggestedFilename() === 'dev-team.zumipack', `pack file name (got ${dl.suggestedFilename()})`)
  await dl.saveAs(packFile)
  await dialog.waitFor({ state: 'detached', timeout: T })
  const bytes = await readFile(packFile)
  assert(bytes.subarray(0, 2).toString() === 'PK', 'the file is a zip')
  assert(!bytes.includes(Buffer.from(PLAIN)), 'the plain env value is nowhere in the file bytes')
  ok('export: Agent Studio More → Export pack…, skill and workflow ticked, pack saved')
  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors on A:\n${bad.join('\n')}`)
  await stop()
}

async function importPack(packFile) {
  const agents = join(work, 'b-agents')
  const data = join(work, 'b-data')
  const picked = join(work, 'picked')
  await mkdir(agents, { recursive: true })
  await mkdir(data, { recursive: true })
  await mkdir(picked, { recursive: true })
  await writeFile(join(agents, 'coder.md'), agentFile('coder', 'tools: Read\n'))
  h = await start({
    mode: 'local',
    fake: true,
    agentsDir: agents,
    dataDir: data,
    env: { CLAUDE_CONFIG_DIR: undefined, ZUMIBOT_TEST_PICK_FOLDER: picked }
  })
  const page = h.page
  await page.locator(`${tid('agent-row')}[data-agent-name="coder"]`).waitFor({ timeout: 30_000 })
  // The importer's own API key: the pack's `GH` name is mapped onto it.
  const myKey = await rpc(page, 'vault:save', {
    name: 'Mine',
    agents: [],
    kind: 'apiKey',
    env: 'MINE_KEY',
    value: KEY_VALUE,
    description: 'e2e'
  })

  // New menu → Import agent pack… opens the file chooser; nothing is written yet.
  await page.locator(tid('new-agent')).click()
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: T }), page.locator(tid('new-menu-import-pack')).click()])
  await chooser.setFiles(packFile)
  const dialog = page.locator(tid('pack-import-dialog'))
  await dialog.waitFor({ timeout: T })
  await page.locator(tid('import-agent-reviewer')).waitFor({ timeout: T })
  assert((await page.locator(tid('pack-import-banner')).textContent()).length > 0, 'the trust warning is shown')

  // The review shows everything that runs or applies.
  const hook = page.locator(tid('import-hook-reviewer-PreToolUse/0/0'))
  assert((await hook.locator('xpath=ancestor::label').textContent()).includes('./audit.sh'), 'the hook command is shown')
  assert(await hook.isChecked(), 'a listed hook starts ticked, so the importer sees it and can untick it')
  const server = page.locator(tid('import-server-reviewer-gh'))
  const serverText = await server.locator('xpath=ancestor::label').textContent()
  assert(serverText.includes('npx') && serverText.includes('@mcp/github'), 'the server command is shown')
  assert(await server.isChecked(), 'a listed server starts ticked')
  assert(serverText.includes('GH'), 'the server lists the key it uses')
  await page.locator(tid('import-blank-reviewer-gh-LOG_LEVEL')).waitFor({ timeout: T })
  const keyPick = page.locator(tid('import-keys-GH'))
  await keyPick.waitFor({ timeout: T })
  assert((await selectValue(keyPick)) === '', 'the key picker starts at none')
  const keyUsed = await page.locator(tid('import-keys-used-GH')).textContent()
  assert(/MCP server gh/.test(keyUsed), `the key row says which server reads it (got ${keyUsed})`)
  assert(
    /gives this agent's tools, hooks and skills its value/.test(await page.locator(tid('import-keys')).textContent()),
    'the key picker says what a grant means'
  )
  // The picker is a SearchSelect: Esc closes its menu only, never the whole dialog.
  await keyPick.click()
  await page.locator('.search-select-menu').waitFor({ timeout: T })
  await page.keyboard.press('Escape')
  await page.locator('.search-select-menu').waitFor({ state: 'detached', timeout: T })
  assert(await dialog.isVisible(), 'Esc on an open picker menu leaves the import dialog open')
  await pickOption(keyPick, myKey.id)
  assert((await selectValue(keyPick)) === myKey.id, 'the key is picked through the SearchSelect')
  const rename = page.locator(tid('import-rename-coder'))
  assert((await rename.inputValue()) === 'coder-2', 'the clashing coder is offered as coder-2')
  const rule = page.locator('[data-testid^="import-rule-"]')
  assert((await rule.count()) === 1 && !(await rule.isChecked()), 'the step rule starts unticked')
  const flowText = await page.locator(tid('import-workflow-wf1')).textContent()
  assert(flowText.includes('npm test'), 'the rule command is shown')
  assert(flowText.includes('Review the change'), 'the Room step prompt is shown')
  assert(await page.locator(tid('import-skill-tick-pr-review')).isChecked(), 'the skill is ticked by default')

  // Install waits for the folder the workflow uses.
  const install = page.locator(tid('import-install'))
  assert(await install.isDisabled(), 'Install waits for a folder')
  assert((await page.locator(tid('import-blockers')).textContent()).length > 0, 'the blocker is named')
  await page.locator('[data-testid^="import-folder-pick-"]').click()
  await page.waitForFunction(() => /picked/.test(document.querySelector('[data-testid^="import-folder-path-"]')?.textContent ?? ''), null, {
    timeout: T
  })
  // The importer unticks the hook; the server stays ticked (its blank value is the thing to check).
  await hook.uncheck()
  await page.waitForFunction(() => !document.querySelector('[data-testid="import-install"]')?.disabled, null, { timeout: T })
  assert((await page.locator(tid('import-error')).textContent()) === '', 'no error before Install')
  ok('import: review shows hook, server, key, clash coder-2, step rule unticked; hook unticked by the importer; Install waits for a folder')

  await install.click()
  await dialog.waitFor({ state: 'detached', timeout: T })
  const notice = await page.locator(tid('pack-notice')).textContent()
  assert(/Installed 2 agents, 1 skill and 1 workflow\./.test(notice) && notice.includes('off until'), `install notice (got ${notice})`)

  // On disk.
  const reviewer = await frontmatter(join(agents, 'reviewer.md'))
  assert(reviewer.hooks === undefined, 'the hook the importer unticked was not installed')
  assert(reviewer.mcpServers?.[0]?.gh?.command === 'npx', 'the ticked server was installed')
  assert(
    reviewer.mcpServers[0].gh.env.LOG_LEVEL === '',
    `the plain env value is blank (got ${JSON.stringify(reviewer.mcpServers[0].gh.env.LOG_LEVEL)})`
  )
  assert(reviewer.permissionMode === undefined, 'no permission mode')
  assert(
    reviewer.mcpServers[0].gh.env.GH === '${vault:MINE_KEY}',
    `the reference follows the picked key (got ${JSON.stringify(reviewer.mcpServers[0].gh.env.GH)})`
  )
  const granted = (await rpc(page, 'vault:list')).find((i) => i.id === myKey.id)
  assert(
    JSON.stringify(granted?.agents) === JSON.stringify(['reviewer']),
    `the key is granted to reviewer (got ${JSON.stringify(granted?.agents)})`
  )
  assert(!(await readFile(join(agents, 'reviewer.md'), 'utf8')).includes(KEY_VALUE), 'the key value is not in the agent file')
  const coder2 = await readFile(join(agents, 'coder-2.md'), 'utf8')
  assert(coder2.includes('name: coder-2'), 'coder-2 is written under its new name')
  assert((await readFile(join(agents, 'coder.md'), 'utf8')).includes('tools: Read'), 'the existing coder is untouched')
  const skill = join(h.root, 'home', '.claude', 'skills', 'pr-review')
  assert(((await stat(join(skill, 'scripts', 'check.sh'))).mode & 0o777) === 0o755, 'the skill script is 0755')
  assert(((await stat(join(skill, 'SKILL.md'))).mode & 0o777) === 0o644, 'SKILL.md is 0644')
  const flows = JSON.parse(await readFile(join(data, 'workflows.json'), 'utf8'))
  assert(flows.length === 1, 'one workflow was installed')
  const wf = flows[0]
  assert(wf.enabled === false, 'the workflow is off')
  const room = wf.steps.find((s) => s.kind === 'room')
  assert(
    JSON.stringify(room.members) === JSON.stringify(['reviewer', 'coder-2']),
    `the room names coder-2 (got ${JSON.stringify(room.members)})`
  )
  assert((room.rules ?? []).length === 0, 'the step has no rules')
  assert(room.cwd === picked, `the folder is the picked one (got ${room.cwd})`)
  ok(
    'install: reviewer.md and coder-2.md, blank env value, ${vault:} rewritten to the picked key and granted, skill script 0755, workflow off with coder-2 and no rules'
  )

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected console/server errors on B:\n${bad.join('\n')}`)
  ok('no unexpected console or server errors')
}

const timer = setTimeout(() => {
  console.error(`FAIL: overall timeout ${OVERALL_TIMEOUT / 1000} s`)
  void stop().finally(() => process.exit(1))
}, OVERALL_TIMEOUT)
timer.unref()

let code = 0
try {
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-packs-'))
  const packFile = join(work, 'dev-team.zumipack')
  await exportPack(packFile)
  await importPack(packFile)
  console.log('PACKS E2E PASSED')
} catch (err) {
  code = 1
  console.error(err instanceof Error ? err.message : err)
} finally {
  await stop()
  if (work) await rm(work, { recursive: true, force: true }).catch(() => {})
}
process.exit(code)
