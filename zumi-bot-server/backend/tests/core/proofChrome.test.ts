import { createChromiumAdapter } from '../../src/core/browser/chromiumAdapter'
import { loadBrowserConfig } from '../../src/core/browser/config'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium, type BrowserContext } from 'playwright-core'
import { ProofCapture } from '../../src/core/browser/proofCapture'
import { findEncoder } from '../../src/core/browser/proofEncoder'

const exec = promisify(execFile)
const ffmpeg = await findEncoder(process.env)
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 })
let dir: string
let server: Server
let origin: string
let context: BrowserContext | undefined
let capture: ProofCapture | undefined
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'proof-chrome-'))
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(
      (req.url === '/animation'
        ? '<script>let n=0;setInterval(()=>{document.body.style.background=`rgb(${(n*73)%256},${(n*139)%256},${(n++*197)%256})`},33)</script>'
        : '') + '<html><body style="margin:0;background:white"><button>Click</button><div id="content"></div></body></html>'
    )
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
})
afterEach(async () => {
  await capture?.kill()
  capture = undefined
  await context?.close()
  context = undefined
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await rm(dir, { recursive: true, force: true })
})
async function start(cleanControl = false) {
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    executablePath: '/usr/bin/google-chrome',
    headless: true,
    viewport: { width: 160, height: 120 }
  })
  const page = context.pages()[0]
  await page.goto(origin)
  const c = (capture = new ProofCapture(
    { dir, origin, ffmpeg },
    (e) => {
      if (e.kind === 'check') void c.release(e.id, cleanControl || !e.text.some((t) => t.includes('planted-proof-secret')))
    },
    160,
    120
  ))
  await c.attach(page)
  await c.mark({ step: 1, state: 'start' })
  c.action('scene')
  await sleep(500)
  return { page, c }
}
async function hasMarker(file = 'clip.mp4', blue = false) {
  const pixels = (
    await exec(ffmpeg!, ['-v', 'error', '-i', join(dir, file), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
      encoding: 'buffer',
      maxBuffer: 64 * 1024 * 1024
    })
  ).stdout
  expect(pixels.length).toBeGreaterThan(0)
  for (let i = 0; i < pixels.length; i += 3)
    if ((blue ? pixels[i] < 60 : pixels[i] > 200) && pixels[i + 1] < 60 && pixels[i + 2] > 200) return true
  return false
}
describe.skipIf(!ffmpeg)('proofChrome (needs real Chrome and ffmpeg)', () => {
  for (const scene of ['text', 'field', 'split', 'flash', 'iframe'] as const) {
    for (const control of [false, true])
      it(`${scene}: ${control ? 'clean control retains marker' : 'secret drops marker from every decoded frame'}`, async () => {
        const { page, c } = await start(control)
        await page.evaluate((scene) => {
          const content = document.getElementById('content')!
          document.body.style.background = '#ff00ff'
          if (scene === 'field') content.innerHTML = '<input value="planted-proof-secret">'
          else if (scene === 'split') content.innerHTML = '<span>planted-proof-</span><span>secret</span>'
          else if (scene === 'iframe') content.innerHTML = '<iframe width=40 height=30 srcdoc="<p>planted-proof-secret</p>"></iframe>'
          else content.textContent = 'planted-proof-secret'
          setTimeout(
            () => {
              document.body.style.background = 'white'
              content.replaceChildren()
            },
            scene === 'flash' ? 100 : 600
          )
        }, scene)
        await sleep(1800)
        c.action('scene', true)
        await c.mark({ step: 1, state: 'done' })
        expect((await c.finish()).kind).toBe('clip')
        expect(await hasMarker()).toBe(control)
      })
  }
  for (const removed of ['spans', 'frame', 'page'] as const)
    for (const control of [false, true])
      it(`secret gone between checks (${removed}): ${control ? 'clean control retains marker' : 'never in the clip'}`, async () => {
        const { page, c } = await start(control)
        // Several short scenes, so some start and end between two checks whatever their phase.
        for (let n = 0; n < 5; n++) {
          await page.evaluate((removed) => {
            document.body.style.background = '#ff00ff'
            document.getElementById('content')!.innerHTML =
              removed === 'frame'
                ? '<iframe width=40 height=30 srcdoc="<p>planted-proof-secret</p>"></iframe>'
                : '<span>planted-proof-</span><span>secret</span>'
          }, removed)
          await sleep(330 + n * 45)
          if (removed === 'page') await page.goto(origin)
          else
            await page.evaluate(() => {
              document.body.style.background = 'white'
              document.getElementById('content')!.replaceChildren()
            })
          await sleep(300)
        }
        await sleep(700)
        c.action('scene', true)
        await c.mark({ step: 1, state: 'done' })
        expect((await c.finish()).kind).toBe('clip')
        expect(await hasMarker()).toBe(control)
      })
  it('shows every change of a page that is otherwise still', async () => {
    // A still page sends one frame per change, so a frame lost to the check that was running is lost for good.
    const { page, c } = await start()
    const shades = Array.from({ length: 20 }, (_, n) => 20 + n * 11)
    for (const [n, shade] of shades.entries()) {
      await page.evaluate((v) => (document.body.style.background = `rgb(${v},${v},${v})`), shade)
      await sleep(330 + n * 17)
    }
    c.action('scene', true)
    await c.mark({ step: 1, state: 'done' })
    expect((await c.finish()).kind).toBe('clip')
    const { stdout } = await exec(
      ffmpeg!,
      ['-v', 'error', '-i', join(dir, 'clip.mp4'), '-vf', 'crop=20:20:130:90,scale=1:1,format=gray', '-f', 'rawvideo', '-'],
      { encoding: 'buffer' }
    )
    const seen = [...stdout]
    expect(shades.filter((shade) => !seen.some((v) => Math.abs(v - shade) <= 4))).toEqual([])
  })
  for (const pause of [false, true])
    it(`retains one second of a still blue page after ${pause ? 'password pause' : 'secret flash'}`, async () => {
      const { page, c } = await start()
      await page.evaluate((pause) => {
        document.body.style.background = '#ff00ff'
        document.body.innerHTML = pause ? '<input type=password>' : 'planted-proof-secret'
      }, pause)
      await sleep(800)
      await page.evaluate(() => {
        document.body.replaceChildren()
        document.body.style.background = '#0000ff'
      })
      await sleep(1500)
      await c.mark({ step: 1, state: 'done' })
      expect((await c.finish()).kind).toBe('clip')
      expect(await hasMarker()).toBe(false)
      expect(await hasMarker('clip.mp4', true)).toBe(true)
    })
  for (const filming of [false, true])
    it(`pointer lookup errors preserve the command result (filming: ${filming})`, async () => {
      const instance = await createChromiumAdapter().launch(join(dir, 'pointer'), {
        ...loadBrowserConfig({}),
        executablePath: '/usr/bin/google-chrome'
      })
      try {
        await instance.execute({ op: 'navigate', url: origin }, new AbortController().signal)
        const observed = await instance.execute({ op: 'observe' }, new AbortController().signal)
        if (!observed.ok) throw new Error('observe_failed')
        const { stamp, elements } = observed.data as {
          stamp: import('@zumibot/shared/browser').BrowserStamp
          elements: { ref: string; name: string }[]
        }
        const ref = elements.find((element) => element.name === 'Click')!.ref
        if (filming) {
          await instance.startProof({ dir, origin, ffmpeg }, (event) => {
            if (event.kind === 'check') void instance.releaseProof(event.id, true)
          })
          await instance.markProof({ step: 1, state: 'start' })
        }
        const internal = instance as unknown as { observation: { resolve(...args: unknown[]): unknown } }
        const resolve = vi.spyOn(internal.observation, 'resolve')
        if (filming)
          resolve.mockImplementationOnce(() => ({
            scrollIntoViewIfNeeded: async () => {},
            boundingBox: async () => {
              throw new Error('pointer_unavailable')
            }
          }))
        else
          resolve.mockImplementationOnce(() => {
            throw new Error('target_unavailable')
          })
        const result = await instance.execute({ op: 'click', stamp, ref }, new AbortController().signal)
        expect(result.ok).toBe(filming)
        resolve.mockRestore()
      } finally {
        await instance.close()
      }
    })
  it('captures at least 95 percent new ticks while the live viewer stays at 8 to 10 fps', async () => {
    const instance = await createChromiumAdapter().launch(join(dir, 'owned'), {
      ...loadBrowserConfig({}),
      executablePath: '/usr/bin/google-chrome',
      width: 160,
      height: 120,
      scale: 1
    })
    try {
      await instance.execute({ op: 'navigate', url: origin + '/animation' }, new AbortController().signal)
      let frames = 0
      await instance.startFrames(() => {
        frames++
      })
      await instance.startProof({ dir, origin, ffmpeg }, (e) => {
        if (e.kind === 'check') void instance.releaseProof(e.id, true)
      })
      await instance.markProof({ step: 1, state: 'start' })
      const before = frames
      const started = Date.now()
      while (Date.now() - started < 3000) {
        await instance.execute({ op: 'observe' }, new AbortController().signal)
        await sleep(100)
      }
      const elapsed = (Date.now() - started) / 1000
      expect((frames - before) / elapsed).toBeGreaterThanOrEqual(8)
      expect((frames - before) / elapsed).toBeLessThanOrEqual(10.5)
      await instance.markProof({ step: 1, state: 'done' })
      expect((await instance.finishProof()).kind).toBe('clip')
      const raw = (
        await exec(ffmpeg!, ['-v', 'error', '-i', join(dir, 'clip.mp4'), '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
          encoding: 'buffer'
        })
      ).stdout
      let fresh = 0
      for (let at = 3; at < raw.length; at += 3) if (!raw.subarray(at, at + 3).equals(raw.subarray(at - 3, at))) fresh++
      expect(fresh / (raw.length / 3 - 1)).toBeGreaterThanOrEqual(0.95)
    } finally {
      await instance.close()
    }
  })
  for (const control of [false, true])
    it(`password pause: ${control ? 'clean marker control' : 'skips once and resumes'}`, async () => {
      const { page, c } = await start(control)
      await page.evaluate((control) => {
        document.body.style.background = '#ff00ff'
        document.body.innerHTML = control ? '<input type=text>' : '<input type=password>'
      }, control)
      await sleep(800)
      await page.evaluate(() => {
        document.body.style.background = 'white'
        document.body.replaceChildren()
      })
      await sleep(1000)
      const clip = await c.finish()
      expect(clip.kind).toBe('clip')
      expect(clip.manifest.skips.filter((s) => s.why === 'signIn')).toHaveLength(control ? 0 : 1)
      expect(await hasMarker()).toBe(control)
    })
  for (const control of [false, true])
    it(`child frame: ${control ? 'clean marker control' : 'drops inaccessible origin'}`, async () => {
      const { page, c } = await start(control)
      await page.evaluate(
        (url) => {
          document.body.style.background = '#ff00ff'
          document.body.innerHTML = `<iframe width=40 height=30 src="${url}"></iframe>`
        },
        control ? origin : origin.replace('127.0.0.1', 'localhost')
      )
      await sleep(900)
      await page.evaluate(() => {
        document.body.style.background = 'white'
        document.body.replaceChildren()
      })
      await sleep(800)
      await c.finish()
      expect(await hasMarker()).toBe(control)
    })
  for (const control of [false, true])
    it(`origin change: ${control ? 'clean marker control' : 'drops outside frames and resumes'}`, async () => {
      const { page, c } = await start(control)
      await page.goto(control ? origin : origin.replace('127.0.0.1', 'localhost'))
      await page.evaluate(() => {
        document.body.style.background = '#ff00ff'
      })
      await sleep(800)
      await page.goto(origin)
      await sleep(800)
      await c.finish()
      expect(await hasMarker()).toBe(control)
    })
  it.skipIf(process.platform !== 'linux')('closing during capture leaves no owned ffmpeg child', async () => {
    const instance = await createChromiumAdapter().launch(join(dir, 'owned'), {
      ...loadBrowserConfig({}),
      executablePath: '/usr/bin/google-chrome'
    })
    try {
      await instance.execute({ op: 'navigate', url: origin }, new AbortController().signal)
      await instance.startProof({ dir, origin, ffmpeg }, (e) => {
        if (e.kind === 'check') void instance.releaseProof(e.id, true)
      })
      await instance.markProof({ step: 1, state: 'start' })
      await instance.execute({ op: 'observe' }, new AbortController().signal)
      await sleep(500)
    } finally {
      await instance.close()
    }
    const pids = (await readdir('/proc')).filter((p) => /^\d+$/.test(p))
    const commands = await Promise.all(pids.map((p) => readFile(`/proc/${p}/cmdline`, 'utf8').catch(() => '')))
    expect(commands.some((cmd) => cmd.includes('ffmpeg') && cmd.includes(join(dir, 'clip.mp4')))).toBe(false)
  })
})
