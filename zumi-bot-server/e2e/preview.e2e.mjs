// Built VPS server + headless Chrome; the real process bridge owns Python and its approval.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'
import { killOwnedChild } from './e2eChecks.mjs'

const T = 30_000
const AGENT = 'e2e-preview-agent'
const PASSWORD = 'pw-test-123-long-enough'
const ENDED = 'This preview has ended.'
const COMMAND = 'echo $$ > .python-pid; exec env PYTHONUNBUFFERED=1 python3 -m http.server 0 --bind 127.0.0.1'
const tid = (id) => `[data-testid="${id}"]`
const assert = (condition, message) => {
  if (!condition) throw Error(message)
}
const ok = (message) => console.log(`ok ${message}`)
let h, work, targetPort
const listeners = new Set()
const sockets = new Set()
const track = (socket) => {
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  return socket
}
const listen = (server, port) =>
  new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve(server.address().port)
    })
  })
function forwarder() {
  const server = createServer((client) => {
    track(client)
    if (!targetPort) return client.destroy()
    const upstream = track(connect(targetPort, '127.0.0.1'))
    const close = () => {
      client.destroy()
      upstream.destroy()
    }
    client.on('error', close).on('close', close)
    upstream.on('error', close).on('close', close)
    client.pipe(upstream).pipe(client)
  })
  listeners.add(server)
  return server
}
async function slots() {
  // Keep both ports reserved so another suite cannot take them before startup.
  for (let attempt = 0; attempt < 100; attempt++) {
    const a = forwarder()
    const first = await listen(a, 0)
    const b = forwarder()
    if (first < 65535) {
      try {
        await listen(b, first + 1)
        return [first, first + 1]
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error
      }
    }
    await Promise.all([a, b].map((s) => new Promise((resolve) => s.close(resolve))))
    listeners.delete(a)
    listeners.delete(b)
  }
  throw Error('Could not reserve adjacent preview ports')
}
async function cleanup() {
  for (const socket of sockets) socket.destroy()
  await Promise.all([...listeners].map((s) => new Promise((resolve) => s.close(resolve))))
  listeners.clear()
  if (h) {
    try {
      await h.stop()
    } catch {
      /* still clean up Python below */
    } finally {
      killOwnedChild(h.server)
    }
  }
  // The pid file exists even if the UI failed before opening the process log.
  if (work) {
    const pid = Number(await readFile(join(work, '.python-pid'), 'utf8').catch(() => ''))
    if (Number.isSafeInteger(pid) && pid > 1) {
      const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
      if (command.includes('python3') && command.includes('http.server')) {
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {
          /* already stopped */
        }
      }
    }
    await rm(work, { recursive: true, force: true })
  }
}
async function listing(page) {
  await page.getByRole('heading', { name: 'Directory listing for /', exact: true }).waitFor({ timeout: T })
}
async function ended(page, navigate) {
  const response = await navigate()
  assert(response?.status() === 404, 'Ended preview must return 404')
  assert((await page.locator('body').innerText()) === ENDED, 'Ended preview must use the exact body')
}
async function main() {
  work = await mkdtemp(join(tmpdir(), 'zumibot-e2e-preview-'))
  const ports = await slots()
  h = await start({
    mode: 'vps',
    fake: new URL('../backend/tests/fixtures/fake-process-claude.mjs', import.meta.url).pathname,
    env: { ZUMIBOT_TEST_PICK_FOLDER: work, ZUMIBOT_PREVIEW_PORTS: `${ports[0]}-${ports[1]}` }
  })
  targetPort = Number(new URL(h.origin).port)
  await writeFile(
    join(h.agentsDir, `${AGENT}.md`),
    `---\nname: ${AGENT}\ndescription: Preview e2e agent.\nmodel: haiku\n---\nYou are a test agent.\n`
  )
  const page = h.page
  // Capture the UI's one-time Copy action without depending on OS clipboard permissions.
  await page.reload()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.previewCopied = text
        }
      }
    })
  )
  await page.locator(`${tid('agent-row')}[data-agent-name="${AGENT}"]`).click()
  await page.locator(tid('new-chat')).waitFor({ timeout: T })
  await page.locator(tid('new-chat-folder')).click()
  await page.locator(tid('new-chat-choose-folder')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="new-chat-folder"]')?.getAttribute('data-tip'))
  const log = join(work, '.fixture-log.jsonl')
  const scenario = {
    log,
    steps: [
      { tool: 'start', args: { command: COMMAND, name: 'web' }, save: 'web' },
      { tool: 'wait', args: { id: { $id: 'web' }, patterns: ['Serving HTTP on'], timeoutSeconds: 10 }, save: 'ready' }
    ]
  }
  await page.locator(tid('composer-input')).fill(`PROCESS_SCENARIO:${Buffer.from(JSON.stringify(scenario)).toString('base64')}`)
  await page.locator(tid('send-button')).click()
  const card = page.locator(`${tid('approval-card')}[data-status="pending"]`)
  await card.waitFor({ timeout: T })
  assert((await card.locator(tid('approval-process')).textContent()).includes(COMMAND), 'Approval must show Python command')
  await card.locator(tid('approval-allow-once')).click()
  await page.locator(tid('agent-message')).filter({ hasText: 'Process fixture complete.' }).waitFor({ timeout: T })
  const entries = (await readFile(log, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const ready = entries.find((e) => e.name === 'ready')
  assert(ready && !ready.isError && ready.text.startsWith('Matched:'), 'Python must become ready')
  ok('1 Python started behind its approval card')

  await page.locator(tid('side-panel-toggle')).click()
  await page.locator(tid('side-open-processes')).click()
  const row = page.locator(`${tid('process-row')}[data-id="${entries.find((e) => e.name === 'web').id}"]`)
  await row.click()
  await page.locator(tid('process-log-panel')).waitFor({ timeout: T })
  await page.waitForFunction(() =>
    /Serving HTTP on .* port \d+/.test(document.querySelector('[data-testid="process-log"]')?.textContent ?? '')
  )
  const port = /Serving HTTP on .* port (\d+)/.exec(await page.locator(tid('process-log')).textContent())[1]
  const chip = page.locator(tid('process-log-panel')).locator(tid('preview-chip'))
  const open = chip.getByRole('button', { name: `:${port}`, exact: true })
  await open.waitFor({ timeout: T })
  ok('2 chip shows the detected Python port')
  const popup = h.context.waitForEvent('page')
  await open.click()
  const privatePage = await popup
  await listing(privatePage)
  assert(
    ports.includes(Number(new URL(privatePage.url()).port)) && new URL(privatePage.url()).hostname === '127.0.0.1',
    'Private tab must use a slot'
  )
  ok('3 Open shows the directory listing through a slot')

  await chip.getByRole('button', { name: 'Preview options', exact: true }).click()
  const menu = page.locator(tid('preview-menu'))
  await menu.getByRole('button', { name: 'Make public…', exact: true }).click()
  const dialog = page.locator(tid('make-public-dialog'))
  await dialog.getByRole('radio', { name: '1h', exact: true }).check()
  await dialog.getByLabel('Optional password', { exact: true }).fill(PASSWORD)
  await dialog.getByRole('checkbox', { name: 'I understand anyone with this link can use the running app.', exact: true }).check()
  await dialog.getByRole('button', { name: 'Make public', exact: true }).click()
  await menu.getByRole('button', { name: 'Copy', exact: true }).click()
  await page.waitForFunction(() => typeof window.previewCopied === 'string')
  const publicUrl = await page.evaluate(() => window.previewCopied)
  assert(
    ports.includes(Number(new URL(publicUrl).port)) && new URL(publicUrl).origin !== new URL(privatePage.url()).origin,
    'Public link needs its own slot'
  )
  ok('4 made public with a valid password and TTL 1h')

  const guest = await h.browser.newContext()
  try {
    const publicPage = await guest.newPage()
    await publicPage.goto(publicUrl)
    await publicPage.locator('input[name="password"]').fill('wrong-password')
    await ended(publicPage, () =>
      Promise.all([publicPage.waitForNavigation(), publicPage.getByRole('button', { name: 'Open', exact: true }).click()]).then(
        ([response]) => response
      )
    )
    await publicPage.goto(publicUrl)
    await publicPage.locator('input[name="password"]').fill(PASSWORD)
    await Promise.all([publicPage.waitForNavigation(), publicPage.getByRole('button', { name: 'Open', exact: true }).click()])
    await listing(publicPage)
    ok('5 fresh context requires a password; wrong fails and right shows listing')
    await menu.getByRole('button', { name: 'Revoke', exact: true }).click()
    await menu.getByRole('button', { name: 'Revoke', exact: true }).waitFor({ state: 'detached', timeout: T })
    await ended(publicPage, () => publicPage.reload())
    ok('6 revoked link returns the exact ended body in the same context')
  } finally {
    await guest.close()
  }
  await menu.getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator(tid('process-stop')).click()
  await page.waitForFunction(() => document.querySelector('[data-testid="process-log-state"]')?.textContent === 'Stopped by you', null, {
    timeout: T
  })
  await ended(privatePage, () => privatePage.reload())
  ok('7 stopping Python makes the private tab return the exact 404 body')
  assert(
    unexpectedErrors(h.errors, [
      /^server stderr: engine commands probe failed \(claude\)$/,
      /Failed to load resource: the server responded with a status of 404/
    ]).length === 0,
    'Unexpected console/server errors'
  )
}
const timer = setTimeout(() => {
  console.error('FAIL: overall timeout 180 s')
  void cleanup().finally(() => process.exit(1))
}, 180_000)
timer.unref()
let code = 0
try {
  await main()
  console.log('PREVIEW E2E PASSED')
} catch {
  code = 1
  // Playwright errors can include the public token or password input.
  console.error('PREVIEW E2E FAILED (details suppressed to keep link credentials out of logs)')
} finally {
  clearTimeout(timer)
  await cleanup()
}
process.exit(code)
