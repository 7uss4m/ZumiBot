// End-to-end check of the sections in the Routines and Workflows columns (docs/architecture/list-sections.md) on routines
// and workflows seeded on disk, against the FAKE claude. Usage: npm run e2e:sections   (builds first)
//
// Hard rules enforced here:
//  - nothing in ~/.claude is touched: the harness gives the server a throwaway HOME, agents dir and data dir;
//  - only the mkdtemp dirs created here (plus the harness's own temp root) are ever deleted, in `finally`;
//  - the server and Chrome started here are stopped in `finally`; overall timeout 90 s.
// SECTIONS_SHOTS=<dir> also saves screenshots there.
//
// DOM hooks relied on (data-testid): mode-tab-routines, mode-tab-workflows, routine-row, workflow-row, new-section, section-rename,
//   user-section, section-items, unassigned-items, section-toggle, section-approval-badge, section-menu-button, section-menu-delete,
//   list-row-menu-button, list-row-menu, move-to-option, move-to-new-section, routine-search-button, routine-search-input.
// Stored state read: <dataDir>/routine-sections.json, <dataDir>/workflow-sections.json, <dataDir>/routines.json.

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { start, unexpectedErrors } from './harness.mjs'

const BASIC = fileURLToPath(new URL('../backend/tests/fixtures/stream/basic.jsonl', import.meta.url))
const AGENT = 'e2e-sections-agent'
const T = 10_000
const SHOTS = process.env.SECTIONS_SHOTS

let h = null
const made = [] // every mkdtemp dir made here
const ok = (m) => console.log(`ok ${m}`)
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tid = (id) => `[data-testid="${id}"]`
const readJson = (name) => readFile(join(h.dataDir, name), 'utf8').then(JSON.parse)
async function waitFor(fn, what) {
  const end = Date.now() + T
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return
    await sleep(50)
  }
  throw new Error(`ASSERT FAILED: timed out waiting for ${what}`)
}
const shot = async (page, name) => SHOTS && page.screenshot({ path: join(SHOTS, `${name}.png`) })

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const base = { enabled: false, timeZone: 'UTC', trigger: { kind: 'manual' }, nextRunAt: null, createdAt: 1, updatedAt: 1 }

/** The column as it shows: each section's name and rows, then the rows outside. */
const column = (page) =>
  page.evaluate(() => {
    const names = (el) => [...(el?.querySelectorAll('.routine-name-text') ?? [])].map((x) => x.textContent)
    const q = (id) => `[data-testid="${id}"]`
    return {
      sections: [...document.querySelectorAll(q('user-section'))].map((s) => [s.getAttribute('aria-label'), ...names(s)]),
      rest: names(document.querySelector(q('unassigned-items')))
    }
  })
const shows = (page, want, what) =>
  waitFor(async () => JSON.stringify(await column(page)) === JSON.stringify(want), what).catch(async (e) => {
    throw new Error(`${e.message}: shows ${JSON.stringify(await column(page))}`)
  })
const rowOf = (page, name) =>
  page
    .locator('[data-item-key]')
    .filter({ has: page.locator('.routine-name-text', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}$`) }) })
const openMenu = async (page, name) => {
  await rowOf(page, name).locator('.wf-row').hover()
  await rowOf(page, name).locator(tid('list-row-menu-button')).click()
  await page.locator(tid('list-row-menu')).waitFor({ timeout: T })
}
const nameSection = async (page, name) => {
  await page.locator(tid('section-rename')).fill(name)
  await page.keyboard.press('Enter')
}
const section = (page, name) => page.locator(`${tid('user-section')}[aria-label="${name}"]`)

async function main() {
  const mk = async (n) => (made.push(await mkdtemp(join(tmpdir(), `zumibot-e2e-sections-${n}-`))), made.at(-1))
  const dataDir = await mk('data')
  const agentsDir = await mk('agents')
  const cwd = await mk('folder')
  await writeFile(join(agentsDir, `${AGENT}.md`), `---\nname: ${AGENT}\ndescription: Sections e2e agent.\nmodel: haiku\n---\nTest.\n`)
  const routine = (n, name) => ({ ...base, id: uuid(n), name, target: { kind: 'new-chat', agent: AGENT, cwd }, prompt: 'Hello' })
  await writeFile(
    join(dataDir, 'routines.json'),
    JSON.stringify([routine(1, 'Alpha'), routine(2, 'Beta'), routine(3, 'Gamma'), routine(4, 'Delta')])
  )
  const workflow = (n, name) => ({ ...base, id: uuid(n), name, steps: [], edges: [] })
  await writeFile(join(dataDir, 'workflows.json'), JSON.stringify([workflow(11, 'Release'), workflow(12, 'Triage')]))
  h = await start({ fake: true, dataDir, agentsDir, env: { ZUMIBOT_PERMISSION_MODE: 'manual' } })
  const page = h.page

  await page.click(tid('mode-tab-routines'))
  await shows(page, { sections: [], rest: ['Alpha', 'Beta', 'Delta', 'Gamma'] }, 'the flat list by name')
  const second = await h.newPage()
  await second.goto(`${h.origin}/routines`)
  await shows(second, { sections: [], rest: ['Alpha', 'Beta', 'Delta', 'Gamma'] }, 'the second tab')
  await page.bringToFront()

  await page.click(tid('new-section'))
  await nameSection(page, 'Morning')
  await shows(page, { sections: [['Morning']], rest: ['Alpha', 'Beta', 'Delta', 'Gamma'] }, 'an empty section')
  await rowOf(page, 'Beta')
    .locator('.wf-row')
    .dragTo(section(page, 'Morning').locator(tid('section-items')))
  await shows(page, { sections: [['Morning', 'Beta']], rest: ['Alpha', 'Delta', 'Gamma'] }, 'Beta dragged into the section')
  await openMenu(page, 'Alpha')
  await shot(page, 'row-menu')
  await page.locator(tid('move-to-option'), { hasText: 'Morning' }).click()
  await shows(page, { sections: [['Morning', 'Beta', 'Alpha']], rest: ['Delta', 'Gamma'] }, 'Alpha moved by its menu')
  await rowOf(page, 'Alpha')
    .locator('.wf-row')
    .dragTo(rowOf(page, 'Beta').locator('.wf-row'), { targetPosition: { x: 40, y: 4 } })
  await shows(page, { sections: [['Morning', 'Alpha', 'Beta']], rest: ['Delta', 'Gamma'] }, 'Alpha dragged above Beta')
  await openMenu(page, 'Gamma')
  await page.click(tid('move-to-new-section'))
  await nameSection(page, 'Work')
  const arranged = {
    sections: [
      ['Morning', 'Alpha', 'Beta'],
      ['Work', 'Gamma']
    ],
    rest: ['Delta']
  }
  await shows(page, arranged, 'Gamma in a new section')
  await shows(second, arranged, 'the other tab to follow')
  await shot(page, 'routines')
  ok('sections are made, filled by drag and by menu, and every tab follows')

  await section(page, 'Work')
    .locator('[data-section-head]')
    .dragTo(section(page, 'Morning').locator('[data-section-head]'), {
      targetPosition: { x: 40, y: 2 }
    })
  await shows(page, { ...arranged, sections: [arranged.sections[1], arranged.sections[0]] }, 'Work dragged above Morning')
  await section(page, 'Morning').locator(tid('section-toggle')).click()
  const folded = { sections: [['Work', 'Gamma'], ['Morning']], rest: ['Delta'] }
  await shows(page, folded, 'Morning folded')
  await page.reload()
  await shows(page, folded, 'the arrangement after a reload')
  await page.click(tid('routine-search-button'))
  await page.fill(tid('routine-search-input'), 'alp')
  await shows(page, { sections: [['Morning', 'Alpha']], rest: [] }, 'a search to open the section with a match')
  await page.keyboard.press('Escape')
  await shows(page, folded, 'the end of the search')
  ok('sections reorder, fold, survive a reload and open for a search')

  // A run that stops at a permission card, in a folded section.
  const ask = {
    type: 'control_request',
    request_id: 'req-e2e-sections',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' }, description: 'List files', tool_use_id: 'toolu_e2e' }
  }
  const lines = (await readFile(BASIC, 'utf8')).split('\n').filter(Boolean)
  const at = lines.findIndex((l) => JSON.parse(l).event?.delta?.type === 'text_delta')
  lines.splice(at, 0, JSON.stringify(ask), '#WAIT_RESPONSE req-e2e-sections')
  await writeFile(h.script, lines.join('\n') + '\n')
  await page.goto(`${h.origin}/routines/${uuid(1)}`)
  await page.click(tid('routine-run-now'))
  await section(page, 'Morning').locator(tid('section-approval-badge')).waitFor({ timeout: T })
  await shot(page, 'folded-waiting')
  await page.click(tid('routine-more'))
  await page.click(tid('routine-duplicate'))
  await section(page, 'Morning').locator(tid('section-toggle')).click()
  await shows(page, { ...folded, sections: [folded.sections[0], ['Morning', 'Alpha', 'Alpha (2)', 'Beta']] }, 'the copy after its source')
  ok('a folded section marks a waiting run, and a copy lands after its source')

  await section(page, 'Morning').locator('[data-section-head]').hover()
  await section(page, 'Morning').locator(tid('section-menu-button')).click()
  await page.click(tid('section-menu-delete'))
  await shows(
    page,
    { sections: [['Work', 'Gamma']], rest: ['Alpha', 'Alpha (2)', 'Beta', 'Delta'] },
    'the deleted section’s routines outside'
  )
  assert((await readJson('routines.json')).length === 5, 'deleting a section changed the routines')
  ok('deleting a section keeps its routines')

  await page.click(tid('mode-tab-workflows'))
  await shows(page, { sections: [], rest: ['Release', 'Triage'] }, 'the workflows, with no section of the routines')
  await openMenu(page, 'Triage')
  await page.click(tid('move-to-new-section'))
  await nameSection(page, 'Support')
  await shows(page, { sections: [['Support', 'Triage']], rest: ['Release'] }, 'a workflow section')
  await waitFor(async () => (await readJson('workflow-sections.json')).sections[0].name === 'Support', 'the workflow sections on disk')
  assert((await readJson('routine-sections.json')).sections[0].name === 'Work', 'the routine sections changed')
  await shot(page, 'workflows')
  ok('workflows have sections of their own')

  await page.setViewportSize({ width: 390, height: 844 })
  await sleep(300)
  const list = page.locator(tid('workflows-sidebar'))
  if (!(await list.getAttribute('class')).includes('open')) await page.click(tid('tab-workflows'))
  await sleep(400)
  await shot(page, 'phone')

  const bad = unexpectedErrors(h.errors, [])
  assert(bad.length === 0, `unexpected errors: ${bad.join(' | ')}`)
  ok('no console or server errors')
}

const stop = async () => {
  const cur = h
  h = null
  if (cur) await Promise.race([cur.stop().catch(() => {}), sleep(20_000)])
}
const timer = setTimeout(() => {
  console.error('FAIL overall timeout')
  void stop().finally(() => process.exit(1))
}, 90_000)
timer.unref()

let failed = false
try {
  await main()
} catch (err) {
  failed = true
  console.error(`FAIL ${err instanceof Error ? err.message : err}`)
  if (h) await shot(h.page, 'failed').catch(() => {})
} finally {
  await stop()
  for (const d of made) await rm(d, { recursive: true, force: true }).catch(() => {})
}
console.log(failed ? 'e2e:sections FAILED' : 'e2e:sections passed')
process.exit(failed ? 1 : 0)
