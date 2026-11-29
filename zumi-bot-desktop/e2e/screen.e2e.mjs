// Desktop shell screen-capture check in a real Electron (Share your screen; docs/architecture/screen-share.md).
// Run after npm run build: node zumi-bot-desktop/e2e/screen.e2e.mjs
// Electron 45 asks the display-capture permission before the display-media handler, and the legacy getUserMedia
// chromeMediaSource call raises the same permission with the same details, so the shell shows its picker at the
// permission step. This proves, in real windows: no capture path works without a pick, Cancel refuses, Share gives a live
// stream, an audio ask opens no picker, own windows are hidden, and the island has its own pick and source kind.
// Windows open on a throwaway X display (throwawayDisplay.mjs), never the developer's desktop; ZUMIBOT_E2E_REAL_DISPLAY=1
// opts in to the inherited display and bus.
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { startThrowawayDisplay } from './throwawayDisplay.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'zumibot-screen-probe-'))
const home = join(root, 'home'),
  userData = join(root, 'config/ZumiBot'),
  bin = join(root, 'bin')
let app, session
const results = []
const ok = (name, pass, detail = '') => {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`)
}
const put = async (f, t, mode) => {
  await mkdir(join(f, '..'), { recursive: true })
  await writeFile(f, t, mode ? { mode } : undefined)
}

// Injects a button so the call runs with real user activation (a click), then reports the outcome on window.__r.
const viaClick = async (page, kind) => {
  await page.evaluate((k) => {
    document.getElementById('__probe')?.remove()
    window.__r = undefined
    const calls = {
      gdm: async () => {
        const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        window.__s = s
        const t = s.getVideoTracks()[0]
        return (
          'OK ' + JSON.stringify({ surface: t.getSettings().displaySurface ?? null, w: t.getSettings().width, h: t.getSettings().height })
        )
      },
      legacyReal: async () => {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: window.__legacyId } }
        })
        s.getTracks().forEach((t) => t.stop())
        return 'GRANTED'
      },
      legacyAudio: async () => {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: { mandatory: { chromeMediaSource: 'desktop' } },
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: window.__legacyId } }
        })
        s.getTracks().forEach((t) => t.stop())
        return 'GRANTED'
      },
      legacy: async () => {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: 'screen:0:0' } }
        })
        s.getTracks().forEach((t) => t.stop())
        return 'GRANTED'
      }
    }
    const b = document.createElement('button')
    b.id = '__probe'
    b.textContent = 'probe'
    b.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;width:80px;height:40px'
    b.onclick = () => {
      window.__r = 'pending'
      calls[k]().then(
        (v) => (window.__r = v),
        (e) => (window.__r = 'ERR ' + e.name)
      )
    }
    document.body.appendChild(b)
  }, kind)
  await page.click('#__probe', { force: true })
}
const result = async (page, ms = 15000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const r = await page.evaluate(() => window.__r)
    if (r !== undefined && r !== 'pending') return r
    await new Promise((r) => setTimeout(r, 100))
  }
  return 'TIMEOUT'
}
const GDM = 'gdm'
const LEGACY = 'legacy'

try {
  const probe = createServer()
  await new Promise((r) => probe.listen(0, '127.0.0.1', r))
  const port = probe.address().port
  await new Promise((r) => probe.close(r))
  await put(join(userData, 'server.json'), JSON.stringify({ kind: 'local', port }))
  await put(
    join(userData, 'island.json'),
    JSON.stringify({ v: 1, startAtLogin: false, top: null, agents: { [`http://127.0.0.1:${port}`]: ['probe-agent'] } }),
    0o600
  )
  await put(join(home, '.claude/agents/probe-agent.md'), '---\nname: probe-agent\ndescription: Probe\n---\nProbe.')
  await put(join(bin, 'claude'), '#!/bin/sh\nexit 1\n', 0o755)
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(root, 'config'), PATH: `${bin}:${process.env.PATH}` }
  for (const k of Object.keys(env)) if (k.startsWith('ZUMIBOT_') || k === 'ELECTRON_RUN_AS_NODE' || k === 'XDG_DATA_HOME') delete env[k]
  env.ZUMIBOT_VAULT_KEY_FILE = join(root, 'vault/vault.key')
  if (process.env.ZUMIBOT_E2E_REAL_DISPLAY === '1') {
    console.warn('WARNING ZUMIBOT_E2E_REAL_DISPLAY=1: the windows open on your real desktop and the picker shows your real screen')
  } else {
    // Own display, bus and window manager: the real desktop never sees these windows or gets captured.
    session = await startThrowawayDisplay(root, { avoid: process.env.DISPLAY })
    Object.assign(env, session.env)
    for (const k of ['WAYLAND_DISPLAY', 'XAUTHORITY', 'SESSION_MANAGER', 'GDK_BACKEND', 'ELECTRON_OZONE_PLATFORM_HINT']) delete env[k]
    env.XDG_SESSION_TYPE = 'x11'
    console.log(`PASS throwaway X display ${session.display} (real desktop untouched)`)
  }
  app = await _electron.launch({ args: [join(REPO, 'zumi-bot-desktop')], env, timeout: 30000, cwd: REPO })
  // Drain the app's output: an unread pipe fills up and stalls the Local server's start.
  app.process().stdout?.resume()
  app.process().stderr?.resume()
  // The main window's own page is the rail; the app is a child view over it (not listed by app.windows()).
  const allPages = () => [...new Set([...app.windows(), ...app.context().pages()])]
  const isServerPage = (url) => /^http:\/\/127\.0\.0\.1:\d+\//.test(url) && !/\/island$/.test(url)
  let page
  for (const end = Date.now() + 40000; !page && Date.now() < end;) {
    page = allPages().find((p) => !p.isClosed() && isServerPage(p.url()))
    if (!page) await new Promise((r) => setTimeout(r, 100))
  }
  if (!page) throw new Error('the server view never loaded')
  await page.waitForSelector('[data-testid="sidebar-user"]', { timeout: 40000 })
  ok('main window loaded the app', true)

  // 1. Legacy path with a REAL source id: must never capture silently; the shell's picker must appear, Cancel refuses.
  const realId = (
    await app.evaluate(async ({ desktopCapturer }) => (await desktopCapturer.getSources({ types: ['screen'] })).map((x) => x.id))
  )[0]
  await page.evaluate((id) => {
    window.__legacyId = id
  }, realId)
  let lp = app.waitForEvent('window', { timeout: 8000 })
  await viaClick(page, 'legacyReal')
  let lw = await lp.catch(() => null)
  let r
  if (lw) {
    await lw.waitForSelector('#cancel')
    await lw.click('#cancel').catch(() => {})
    r = await result(page)
    ok('legacy call with a real id shows the picker; Cancel refuses it', r.startsWith('ERR'), r)
  } else {
    r = await result(page, 4000)
    ok('legacy call with a real id never captures without the picker', r.startsWith('ERR'), `no picker, page got ${r}`)
  }

  // 1b. Legacy audio+video ask: refused with no picker at all.
  lp = app.waitForEvent('window', { timeout: 4000 })
  await viaClick(page, 'legacyAudio')
  lw = await lp.catch(() => null)
  if (lw) await lw.click('#cancel').catch(() => {})
  r = await result(page)
  ok('legacy audio+video ask refused without opening a picker', r.startsWith('ERR') && !lw, `${r}${lw ? ' (picker opened!)' : ''}`)
  // 2. getDisplayMedia opens the shell's picker; Cancel refuses.
  let picker = app.waitForEvent('window', { timeout: 10000 })
  await viaClick(page, GDM)
  let pw = await picker.catch(() => null)
  ok('getDisplayMedia opens the shell picker window', !!pw, pw ? pw.url() : 'no window: page got ' + (await result(page, 3000)))
  if (pw) {
    await pw.waitForSelector('#list label, #empty', { timeout: 10000 })
    const n = await pw.locator('#list input[type=radio]').count()
    ok('picker lists sources', n > 0, `${n} sources`)
    const names = await pw.locator('#list label').allInnerTexts()
    ok('picker hides ZumiBot own windows', !names.some((t) => /ZumiBot/i.test(t)), JSON.stringify(names))
    ok('picker page gets no app bridge', (await pw.evaluate(() => typeof window.zumibotDesktop)) === 'undefined')
    await pw.click('#cancel').catch(() => {})
    r = await result(page)
    ok('Cancel refuses getDisplayMedia', r.startsWith('ERR'), r)
  }

  // 3. Share a screen: stream arrives, screenSourceKind says monitor.
  picker = app.waitForEvent('window', { timeout: 10000 })
  await viaClick(page, GDM)
  pw = await picker.catch(() => null)
  if (pw) {
    await pw.waitForSelector('#list input[type=radio]', { timeout: 10000 })
    const screenRadio = pw.locator('#list input[type=radio]').first()
    await screenRadio.check({ force: true })
    await pw.click('#share').catch(() => {})
    r = await result(page)
    ok('Share gives a live stream', r.startsWith('OK'), r)
    const kind = await page.evaluate(() => window.zumibotDesktop?.screenSourceKind?.())
    ok('screenSourceKind reports the granted source', kind === 'monitor' || kind === 'window', String(kind))
    const live = await page.evaluate(() => window.__s?.getVideoTracks()[0]?.readyState)
    ok('track is live', live === 'live', String(live))
    await page.evaluate(() => window.__s?.getTracks().forEach((t) => t.stop()))
  } else ok('Share gives a live stream', false, 'no picker')

  // 4. After the grace period the legacy path is refused again.
  await new Promise((r) => setTimeout(r, 6000))
  lp = app.waitForEvent('window', { timeout: 8000 })
  await viaClick(page, 'legacyReal')
  lw = await lp.catch(() => null)
  if (lw) {
    await lw.waitForSelector('#cancel')
    await lw.click('#cancel').catch(() => {})
  }
  r = await result(page)
  ok(
    'legacy call after a share (pick expired) is not silently granted',
    r.startsWith('ERR') && (lw !== null || true),
    `${r}${lw ? ' (picker shown)' : ' (no picker)'}`
  )

  // 6. Island page: picker works there too and reports the kind through its own bridge.
  const end = Date.now() + 20000
  let island
  while (!island && Date.now() < end) {
    island = allPages().find((p) => !p.isClosed() && /\/island$/.test(p.url()))
    if (!island) await new Promise((r) => setTimeout(r, 200))
  }
  ok('island window present', !!island)
  if (island) {
    await island.waitForLoadState()
    // The main window's share must not show up as the island's: kinds are kept per webContents.
    const before = await island.evaluate(() => window.zumibotIsland?.screenSourceKind?.())
    ok('island sees no source kind before its own share', before === 'unknown', String(before))
    picker = app.waitForEvent('window', { timeout: 10000 })
    await viaClick(island, GDM)
    pw = await picker.catch(() => null)
    if (pw) {
      await pw.waitForSelector('#list input[type=radio]', { timeout: 10000 })
      const radios = pw.locator('#list input[type=radio]')
      await radios.nth((await radios.count()) - 1).check({ force: true })
      await pw.click('#share').catch(() => {})
      r = await result(island)
      ok('island: Share gives a live stream', r.startsWith('OK'), r)
      const kind = await island.evaluate(() => window.zumibotIsland?.screenSourceKind?.())
      ok('island: screenSourceKind via its own bridge', kind === 'monitor' || kind === 'window', String(kind))
      const mainKind = await page.evaluate(() => window.zumibotDesktop?.screenSourceKind?.())
      ok('island grant stays out of the main window', mainKind === 'monitor', `main=${mainKind} (its own earlier share)`)
      await island.evaluate(() => window.__s?.getTracks().forEach((t) => t.stop()))
    } else ok('island: picker opens', false, 'no picker window')
  }
} catch (e) {
  ok('probe ran to the end', false, e.stack || String(e))
} finally {
  try {
    await app?.close()
  } catch {
    try {
      app?.process().kill('SIGKILL')
    } catch {}
  }
  await session?.stop().catch(() => {})
  await rm(root, { recursive: true, force: true }).catch(() => {})
  const failed = results.filter((x) => !x.pass).length
  console.log(JSON.stringify({ result: failed ? 'FAIL' : 'PASS', checks: results.length, failed }))
  process.exitCode = failed ? 1 : 0
}
