// Teach by showing acceptance (npm run e2e:teach): the built server in Local mode, the real built UI in headless Chrome and
// the basic fake claude. No model, no quota, no real screen. Design: docs/superpowers/specs/2026-12-06-teach-by-showing-design.md;
// doc: docs/architecture/screen-share.md (Teach by showing).
//
// Headless Chrome cannot capture a screen (see screen.e2e.mjs), so a page hook replaces getDisplayMedia with a canvas stream
// whose picture the suite switches between two scenes. Everything after the stream is the real code: the key-frame sampler,
// Mark step, the review, staging the frames and the command pick to Zumi Bot. Voice input is off, so no mic is asked for.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { start, unexpectedErrors } from './harness.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, label, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await sleep(50)
  }
  throw Error(`Timed out: ${label}`)
}
const tid = (id) => `[data-testid="${id}"]`
function pass(name) {
  console.log(`PASS ${name}`)
}

/** Stands in for the browser's picker: a 1280x720 canvas stream; `window.__teach.scene(n)` repaints it as another screen. */
function displayHook() {
  const state = { calls: 0, scene: 0, streams: [] }
  window.__teach = {
    calls: () => state.calls,
    scene: (n) => void (state.scene = n),
    live: () => state.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length
  }
  navigator.mediaDevices.getDisplayMedia = async () => {
    state.calls++
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const ctx = canvas.getContext('2d')
    // Flat scenes that differ a lot, so the sampler sees a settled, changed screen.
    const draw = () => {
      ctx.fillStyle = ['#101820', '#f2f2f2', '#2a6f3e'][state.scene % 3]
      ctx.fillRect(0, 0, 1280, 720)
      ctx.fillStyle = '#e8c547'
      ctx.fillRect(100 + state.scene * 300, 200, 300, 200)
    }
    draw()
    const timer = setInterval(draw, 50)
    const stream = canvas.captureStream(20)
    const track = stream.getVideoTracks()[0]
    const stop = track.stop.bind(track)
    track.stop = () => (clearInterval(timer), stop())
    state.streams.push(stream)
    return stream
  }
}

let h = null
try {
  h = await start({ mode: 'local', fake: true })
  const page = h.page
  await h.context.addInitScript(displayHook)
  await page.goto(h.origin)
  await page.locator(tid('agent-row')).first().waitFor()

  // ---- 1 Ctrl+K offers Teach by showing; the dialog opens with no capture yet ----
  await page.keyboard.press('Control+k')
  await page.locator(tid('palette-input')).fill('teach')
  await page.locator(`${tid('palette-item')}[data-key="action:teach"]`).click()
  await page.locator(tid('teach-dialog')).waitFor()
  assert.equal(await page.evaluate(() => window.__teach.calls()), 0, 'the picker opens only on Start')
  pass('1 the palette opens Teach by showing, nothing captured yet')

  // ---- 2 Start: the first frame is step 1; a new screen that settles is step 2; Mark step keeps step 3 ----
  await page.locator(tid('teach-kind-skill')).click()
  await page.locator('#teach-name').fill('Change the theme')
  await page.locator(tid('teach-start')).click()
  await page.locator(tid('teach-bar')).waitFor()
  const count = () => page.locator(tid('teach-count')).innerText()
  await until(async () => (await count()).startsWith('1/10'), 'step 1')
  await page.evaluate(() => window.__teach.scene(1))
  await until(async () => (await count()).startsWith('2/10'), 'step 2 after the screen changed', 10000)
  await page.evaluate(() => window.__teach.scene(1)) // unchanged: no new step
  await sleep(2500)
  assert.match(await count(), /^2\/10/, 'an unchanged screen is no new step')
  await page.locator(tid('teach-mark')).click()
  await until(async () => (await count()).startsWith('3/10'), 'step 3 from Mark step')
  pass('2 the first frame, a settled new screen and Mark step each make a step')

  // ---- 3 Stop ends the capture and opens the review ----
  await page.locator(tid('teach-stop')).click()
  await page.locator(tid('teach-steps')).waitFor()
  assert.equal(await page.evaluate(() => window.__teach.live()), 0, 'Stop ends the screen track')
  const items = page.locator(`${tid('teach-steps')} li`)
  assert.equal(await items.count(), 3)
  pass('3 Stop releases the screen and the review lists three steps')

  // ---- 4 edit two steps, remove the third, send: Zumi Bot's chat gets the command and two images in order ----
  await items.nth(0).locator('textarea').fill('Open Settings from the sidebar')
  await items.nth(1).locator('textarea').fill('Pick Dark, because the user works at night')
  await items.nth(2).getByRole('button', { name: 'Remove step 3' }).click()
  assert.equal(await items.count(), 2)
  await page.locator(tid('teach-send')).click()
  await page.locator(tid('teach-dialog')).waitFor({ state: 'detached' })
  const stored = await until(async () => {
    const chats = await readFile(join(h.dataDir, 'chats.json'), 'utf8').then(
      (s) => JSON.parse(s).chats,
      () => []
    )
    for (const c of chats.filter((c) => c.agentName === 'zumi-bot')) {
      const list = await readFile(join(h.dataDir, 'chats', `${c.id}.json`), 'utf8').then(JSON.parse, () => [])
      const user = (Array.isArray(list) ? list : (list.items ?? [])).find((i) => i.type === 'user')
      if (user) return user
    }
    return null
  }, 'the message in a Zumi Bot chat')
  assert.equal(
    stored.text,
    '/learn-from-demo skill Change the theme\n\n' +
      'Step 1 (Step 01.jpg): Open Settings from the sidebar\n' +
      'Step 2 (Step 02.jpg): Pick Dark, because the user works at night'
  )
  assert.deepEqual(
    (stored.attachments ?? []).map((a) => a.name),
    ['Step 01.jpg', 'Step 02.jpg']
  )
  pass('4 Send stages two frames and sends /learn-from-demo with one line per kept step')

  assert.deepEqual(unexpectedErrors(h.errors, []), [])
  console.log('teach e2e: all checks passed')
} finally {
  await h?.stop()
}
