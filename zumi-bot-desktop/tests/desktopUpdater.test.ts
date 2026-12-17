import { createHash } from 'node:crypto'
import { existsSync, promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopKind, DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { ALREADY_UPDATING, UPDATE_CHECK_MS, UPDATE_STALE_MS, desktopSignedText } from '@zumibot/shared/update'
import { DEB_MISMATCH } from '../src/main/desktopUpdateLogic'
import { createDesktopUpdater } from '../src/main/desktopUpdater'

// The pinned key has no seam in the shell, so the module that holds it is mocked with a key made here.
const keys = await vi.hoisted(async () => {
  const { generateKeyPairSync, sign } = await import('node:crypto')
  const make = () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    return {
      pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'),
      sign: (text: string) => sign(null, Buffer.from(text), privateKey).toString('base64')
    }
  }
  return { real: make(), other: make() }
})
vi.mock('@zumibot/shared/update', async (load) => ({ ...(await load<object>()), RELEASE_PUBLIC_KEY: keys.real.pub }))

const SITE = 'https://zumibot.run'
const V = '0.9.0'
const BYTES = Buffer.from('installer bytes '.repeat(5000))
const FILES = { deb: `ZumiBot_${V}_amd64.deb`, appimage: `ZumiBot_${V}_x86_64.AppImage`, nsis: `ZumiBot-Setup-${V}-x64.exe` }
const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex')
const SUMS = Object.values(FILES)
  .map((f) => `${sha(BYTES)}  ${f}\n`)
  .join('')

interface Site {
  version: string
  sums: string
  signature: string | null // null: no desktop block
  sumsPath: string
  manifest: () => Response
  installer: () => Response
  sumsAnswer: () => Response
}

let root: string
let dir: string
let urls: string[]
let site: Site
let clock: number
let calls: string[]
let logs: string[]
let updater: ReturnType<typeof createDesktopUpdater> | null

const streamed = (b: Buffer, declared: number | null = b.length, size = 4096): Response => {
  let at = 0
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= b.length) return c.close()
      c.enqueue(new Uint8Array(b.subarray(at, at + size)))
      at += size
    }
  })
  return new Response(body, { headers: declared === null ? {} : { 'Content-Length': String(declared) } })
}

beforeEach(async () => {
  // Resolved: macOS links its temp folder, and the updater renames onto the real path.
  root = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-desktop-update-')))
  dir = join(root, 'desktop-updates')
  urls = []
  calls = []
  logs = []
  clock = 1_000_000
  updater = null
  site = {
    version: V,
    sums: SUMS,
    signature: keys.real.sign(desktopSignedText(V, sha(SUMS))),
    sumsPath: `/releases/${V}/SHA256SUMS-desktop`,
    manifest: () =>
      Response.json({
        version: site.version,
        publishedAt: '2026-12-17T00:00:00Z',
        notes: '',
        tarball: `/releases/${site.version}/zumibot-server.tar.gz`,
        sha256: 'ab'.repeat(32),
        ...(site.signature ? { desktop: { sums: site.sumsPath, signature: site.signature } } : {})
      }),
    sumsAnswer: () => new Response(site.sums),
    installer: () => streamed(BYTES)
  }
})
afterEach(async () => {
  updater?.dispose()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await fs.rm(root, { recursive: true, force: true })
})

const fakeFetch = (async (input: unknown) => {
  const url = String(input)
  urls.push(url)
  if (url.endsWith('/latest.json')) return site.manifest()
  if (url.includes('SHA256SUMS')) return site.sumsAnswer()
  return site.installer()
}) as typeof fetch

type Deps = Parameters<typeof createDesktopUpdater>[0]
function make(kind: DesktopKind = 'deb', o: Partial<Deps> = {}) {
  const seen: DesktopUpdateStatus[] = []
  const u = createDesktopUpdater({
    current: '0.8.0',
    kind,
    arch: 'x64',
    dir,
    fetch: fakeFetch,
    run: async (cmd, args) => {
      calls.push(`run ${[cmd, ...args].join(' ')}`)
      return 0
    },
    stopServer: async () => void calls.push('stop'),
    startServer: async () => void calls.push('start'),
    relaunch: (p) => void calls.push(p === undefined ? 'relaunch' : `relaunch ${p}`),
    quit: () => void calls.push('quit'),
    log: (t) => void logs.push(t),
    now: () => clock,
    ...o
  })
  u.onStatus((s) => seen.push(s))
  updater = u
  return { u, seen, states: () => seen.map((s) => s.state).filter((s, i, a) => s !== a[i - 1]) }
}
const offline = (): never => {
  throw new Error('connect ECONNREFUSED secret-host')
}
const gone = (): void => expect(existsSync(join(dir, V))).toBe(false)

describe('check', () => {
  it('offers a newer signed release, on the pinned site only', async () => {
    const { u, states } = make()
    expect(await u.check()).toEqual({ current: '0.8.0', latest: V, kind: 'deb', state: 'available', error: null, progress: null })
    expect(states()).toEqual(['checking', 'available'])
    expect(urls).toEqual([`${SITE}/releases/latest.json`, `${SITE}/releases/${V}/SHA256SUMS-desktop`])
  })

  it.each<[string, () => void]>([
    ['no desktop block', () => (site.signature = null)],
    ['the version it runs', () => (site.version = '0.8.0')],
    ['an older version', () => (site.version = '0.7.5')],
    ['no release yet', () => (site.manifest = () => new Response('', { status: 404 }))],
    [
      'no installer for this kind',
      () => {
        site.sums = `${sha(BYTES)}  ${FILES.nsis}\n`
        site.signature = keys.real.sign(desktopSignedText(V, sha(site.sums)))
      }
    ]
  ])('is idle with no error for %s', async (_n, change) => {
    change()
    expect(await make().u.check()).toMatchObject({ state: 'idle', latest: null, error: null })
  })

  it('refuses sums the publisher did not sign, and drops an earlier offer', async () => {
    const { u } = make()
    await u.check()
    clock += 10_000
    site.signature = keys.other.sign(desktopSignedText(V, sha(SUMS)))
    const want = { state: 'idle', latest: null, error: 'The release is not signed by the ZumiBot publisher' }
    expect(await u.check()).toMatchObject(want)
    clock += 10_000
    site.signature = keys.real.sign(desktopSignedText(V, sha(SUMS)))
    site.sums = SUMS.replace(/^./, SUMS[0] === 'a' ? 'b' : 'a')
    expect(await u.check()).toMatchObject(want)
    await expect(u.install(V)).rejects.toThrow('There is no newer release')
  })

  it.each(['/releases/0.9.1/SHA256SUMS-desktop', `/releases/${V}/../x/SHA256SUMS-desktop`, `/releases/${V}/SHA256SUMS`])(
    'refuses the sums path %s without fetching it',
    async (p) => {
      site.sumsPath = p
      expect(await make().u.check()).toMatchObject({ state: 'idle', latest: null, error: 'The site sent a release it cannot use' })
      expect(urls).toHaveLength(1)
    }
  )

  it('offers a manual install the download, with or without an installer for it', async () => {
    const { u } = make('manual')
    expect(await u.check()).toMatchObject({ state: 'available', latest: V, kind: 'manual' })
    await expect(u.install(V)).rejects.toThrow()
    expect(calls).toEqual([])
    expect(u.status().state).toBe('available')
  })

  it('keeps an offer through a network failure, and reports one without an offer in fixed text', async () => {
    const good = site.manifest
    const { u } = make()
    site.manifest = offline
    expect(await u.check()).toMatchObject({ state: 'idle', latest: null, error: 'Could not reach the update site' })
    clock += 10_000
    site.manifest = good
    await u.check()
    clock += 10_000
    site.manifest = offline
    expect(await u.check()).toMatchObject({ state: 'available', latest: V })
  })

  it('shares one run between concurrent calls', async () => {
    const { u } = make()
    await Promise.all([u.check(), u.check(), u.check()])
    expect(urls).toHaveLength(2)
  })

  it('answers from the last check when that ended under 10 s ago, whatever it found', async () => {
    const good = site.manifest
    site.manifest = offline
    const { u } = make()
    const failed = await u.check()
    site.manifest = good
    clock += 9_999
    expect(await u.check()).toEqual(failed)
    expect(urls).toHaveLength(1)
    clock += 1
    expect(await u.check()).toMatchObject({ state: 'available', latest: V })
    clock += 9_999
    expect(await u.check()).toMatchObject({ state: 'available', latest: V })
    expect(urls).toHaveLength(3)
  })

  it('checks when the clock was set back', async () => {
    const { u } = make()
    await u.check()
    clock -= 5_000
    await u.check()
    expect(urls).toHaveLength(4)
  })

  it('clears what an earlier run left', async () => {
    await fs.mkdir(join(dir, '0.8.5'), { recursive: true })
    await fs.writeFile(join(dir, '0.8.5', 'x.deb'), 'x')
    await make().u.check()
    expect(existsSync(join(dir, '0.8.5'))).toBe(false)
  })
})

describe('when it checks by itself', () => {
  const ticks = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

  it('asks again an hour after an answer, sooner after a failure, never once disposed', async () => {
    ticks()
    const good = site.manifest
    const { u } = make()
    expect(vi.getTimerCount()).toBe(0)
    await u.check()
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(UPDATE_CHECK_MS - 1)
    expect(urls).toHaveLength(2)
    site.manifest = offline
    clock += UPDATE_CHECK_MS
    vi.advanceTimersByTime(1)
    await u.check() // joins the timer's own run
    expect(urls).toHaveLength(3)
    site.manifest = good
    clock += UPDATE_STALE_MS
    vi.advanceTimersByTime(UPDATE_STALE_MS)
    await u.check()
    expect(urls).toHaveLength(5)
    u.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await u.check()
    expect(urls).toHaveLength(5)
  })

  it('checks in the background when the page asks and the answer is old', async () => {
    const { u } = make()
    clock += 10 * UPDATE_STALE_MS
    u.status()
    await new Promise((r) => setImmediate(r))
    expect(urls).toHaveLength(0) // nothing ran yet: a dev run never asks
    await u.check()
    clock += UPDATE_STALE_MS - 1
    u.status()
    await new Promise((r) => setImmediate(r))
    expect(urls).toHaveLength(2)
    clock += 1
    u.status()
    await u.check()
    expect(urls).toHaveLength(4)
  })
})

describe('install: deb', () => {
  it('downloads, verifies, stops the server, installs and relaunches once', async () => {
    const { u, seen, states } = make('deb', {
      run: async (cmd, args, stdin) => {
        calls.push(`run ${cmd}`)
        expect(args.slice(-2)).toEqual(['zumibot-update', sha(BYTES)])
        expect(stdin).toBe(join(dir, V, FILES.deb))
        expect(await fs.readFile(stdin!)).toEqual(BYTES)
        if (process.platform !== 'win32') expect((await fs.stat(join(dir, V))).mode & 0o777).toBe(0o700)
        return 0
      }
    })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', 'run pkexec', 'relaunch'])
    expect(states()).toEqual(['checking', 'available', 'downloading', 'installing'])
    const progress = seen.filter((s) => s.state === 'downloading').map((s) => s.progress)
    expect(progress[0]).toBeNull()
    expect(progress.at(-1)).toBe(100)
    expect(new Set(progress).size).toBe(progress.length) // one push per whole percent
    expect(progress.slice(1)).toEqual([...progress.slice(1)].sort((a, b) => a! - b!))
    expect(progress.slice(1).every(Number.isInteger)).toBe(true)
    gone()
    expect(urls.every((x) => x.startsWith(`${SITE}/`))).toBe(true)
    expect(urls.at(-1)).toBe(`${SITE}/releases/${V}/${FILES.deb}`)
    await expect(u.install(V)).rejects.toThrow(ALREADY_UPDATING) // the app is on its way out
  })

  it('shows no percentage when the length is unknown', async () => {
    site.installer = () => streamed(BYTES, null)
    const { u, seen } = make()
    await u.check()
    await u.install(V)
    expect(seen.filter((s) => s.state === 'downloading').map((s) => s.progress)).toEqual([null])
    expect(calls).toContain('relaunch')
  })

  it.each<[string, () => Response]>([
    ['tampered', () => streamed(Buffer.concat([BYTES.subarray(1), Buffer.from('x')]))],
    ['truncated', () => streamed(BYTES.subarray(0, 100), null)]
  ])('refuses a %s installer before anything is stopped or run', async (_n, answer) => {
    site.installer = answer
    const { u } = make()
    await u.check()
    await u.install(V)
    expect(calls).toEqual([])
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The download did not match its checksum', latest: V, progress: null })
    gone()
  })

  it('refuses a file swapped while the server was stopping', async () => {
    const { u } = make('deb', {
      stopServer: async () => {
        calls.push('stop')
        await fs.writeFile(join(dir, V, FILES.deb), 'evil')
      }
    })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', 'start'])
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The download did not match its checksum' })
    gone()
  })

  it('verifies the sums again at install', async () => {
    const { u } = make()
    await u.check()
    site.sums = SUMS.replace(/^./, SUMS[0] === 'a' ? 'b' : 'a')
    await u.install(V)
    expect(calls).toEqual([])
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The release is not signed by the ZumiBot publisher' })
    expect(urls.some((x) => x.endsWith('.deb'))).toBe(false)
  })

  it('fails in fixed text when the download drops, and can be tried again', async () => {
    const good = site.installer
    const { u } = make()
    await u.check()
    site.installer = offline
    await u.install(V)
    expect(u.status()).toMatchObject({ state: 'failed', error: 'Could not reach the update site' })
    expect(calls).toEqual([])
    gone()
    site.installer = good
    await u.install(V)
    expect(calls).toEqual(['stop', expect.stringContaining('run pkexec'), 'relaunch'])
  })

  describe('when the site answers an install with an HTTP error', () => {
    const release = (v: string): void => {
      site.version = v
      site.sumsPath = `/releases/${v}/SHA256SUMS-desktop`
      site.sums = SUMS.replaceAll(V, v)
      site.signature = keys.real.sign(desktopSignedText(v, sha(site.sums)))
    }
    const manifests = (): number => urls.filter((x) => x.endsWith('latest.json')).length

    it('checks once more and takes the newer offer, with the failure still showing', async () => {
      const { u, states } = make()
      await u.check()
      site.installer = () => new Response('', { status: 404 })
      release('0.9.1') // published meanwhile; the old files are gone
      site.sumsAnswer = () => (urls.at(-1)!.includes(V) ? new Response('', { status: 404 }) : new Response(site.sums))
      await u.install(V)
      expect(u.status()).toMatchObject({ state: 'failed', error: 'The update site answered 404' })
      await vi.waitFor(() => expect(u.status().latest).toBe('0.9.1'))
      expect(u.status()).toMatchObject({ state: 'failed', error: 'The update site answered 404' })
      expect(states()).toEqual(['checking', 'available', 'downloading', 'failed'])
      await new Promise((r) => setTimeout(r, 20))
      expect(manifests()).toBe(2)
      site.installer = () => streamed(BYTES)
      await u.install('0.9.1')
      expect(calls).toContain('relaunch')
    })

    it('keeps the offer and the failure when that check gets no answer', async () => {
      const { u } = make()
      await u.check()
      site.installer = () => new Response('', { status: 500 })
      site.manifest = offline
      await u.install(V)
      await vi.waitFor(() => expect(manifests()).toBe(2))
      await new Promise((r) => setTimeout(r, 20))
      expect(u.status()).toMatchObject({ state: 'failed', latest: V, error: 'The update site answered 500' })
    })

    it('runs after a check the install overtook, not instead of it', async () => {
      const { u } = make()
      await u.check()
      clock += 10_000
      let answer: (r: Response) => void = () => undefined
      const good = site.manifest
      site.manifest = () => new Promise<Response>((r) => (answer = r)) as unknown as Response
      const late = u.check()
      await vi.waitFor(() => expect(manifests()).toBe(2))
      site.installer = () => new Response('', { status: 404 })
      await u.install(V)
      const old = good()
      site.manifest = good
      release('0.9.1')
      answer(old)
      await late
      await vi.waitFor(() => expect(u.status().latest).toBe('0.9.1'))
      expect(u.status().state).toBe('failed')
    })

    it('does not check for any other failure', async () => {
      const { u } = make()
      await u.check()
      site.installer = offline
      await u.install(V)
      await new Promise((r) => setTimeout(r, 20))
      expect(manifests()).toBe(1)
    })
  })

  it.each([126, 127])('takes exit code %i for a cancel', async (code) => {
    const { u } = make('deb', { run: async () => (calls.push('run'), code) })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', 'run', 'start'])
    expect(u.status()).toMatchObject({ state: 'available', latest: V, error: 'Update cancelled', progress: null })
    expect(logs).toEqual([expect.stringContaining(`exit code ${code}`)])
    gone()
  })

  it.each<[string, () => Promise<number | null>]>([
    ['another exit code', async () => 100],
    ['a run that never started', async () => null],
    [
      'a run that throws',
      async () => {
        throw new Error('spawn /secret/path')
      }
    ]
  ])('fails on %s, brings the server back and logs why', async (_n, run) => {
    const { u } = make('deb', { run })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', 'start'])
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The update could not be installed' })
    expect(logs).toHaveLength(1)
    gone()
  })

  it('says so when root finds another file than the one checked', async () => {
    const { u } = make('deb', { run: async () => DEB_MISMATCH })
    await u.check()
    await u.install(V)
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The download did not match its checksum' })
    expect(calls).toEqual(['stop', 'start'])
    gone()
  })

  it('is a cancel when the user keeps the running replies', async () => {
    const { u } = make('deb', { stopServer: () => Promise.reject(new Error('kept the replies')) })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['start']) // a safe no-op in the shell when nothing was stopped
    expect(u.status()).toMatchObject({ state: 'available', error: 'Update cancelled' })
    expect(logs).toEqual([expect.stringContaining('kept the replies')])
    gone()
  })

  it('settles even when bringing the server back, the log or a listener throws', async () => {
    const { u } = make('deb', {
      run: async () => 1,
      startServer: () => Promise.reject(new Error('x')),
      log: () => {
        throw new Error('disk full')
      }
    })
    const off = u.onStatus(() => {
      throw new Error('window gone')
    })
    await u.check()
    await u.install(V)
    expect(u.status().state).toBe('failed')
    off()
  })

  it('rejects with nothing to install, and a second install while one runs', async () => {
    const { u } = make()
    await expect(u.install(V)).rejects.toThrow('There is no newer release to install')
    await u.check()
    const first = u.install(V)
    await expect(u.install(V)).rejects.toThrow(ALREADY_UPDATING)
    const before = urls.filter((x) => x.endsWith('latest.json')).length
    expect((await u.check()).state).toBe('downloading')
    await first
    expect(urls.filter((x) => x.endsWith('latest.json'))).toHaveLength(before)
    expect(calls.filter((c) => c === 'relaunch')).toHaveLength(1)
  })

  it('refuses a release that a check found only after the user was asked', async () => {
    const { u } = make()
    const agreed = u.status().latest // null: there was nothing to ask about
    await u.check()
    expect(u.status().latest).toBe(V)
    await expect(u.install(agreed)).rejects.toThrow('There is no newer release to install')
    expect(u.status().state).toBe('available')
    expect(calls).toEqual([])
    expect(urls.some((x) => x.includes('.deb'))).toBe(false)
  })

  it('refuses another version than the one agreed to', async () => {
    const { u } = make()
    await u.check()
    await expect(u.install('0.8.9')).rejects.toThrow('The update changed meanwhile. Try again.')
    expect(u.status().state).toBe('available')
    expect(calls).toEqual([])
    await u.install(V) // the refusal leaves nothing locked
    expect(calls).toContain('relaunch')
  })

  it('is not overwritten by a check that was already on its way', async () => {
    const { u } = make('deb', { run: async () => 1 })
    await u.check()
    let answer: (r: Response) => void = () => undefined
    const good = site.manifest()
    site.manifest = () => new Promise<Response>((r) => (answer = r)) as unknown as Response
    clock += 10_000
    const late = u.check()
    await new Promise((r) => setTimeout(r, 20))
    await u.install(V)
    expect(u.status().state).toBe('failed')
    answer(good)
    await late
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The update could not be installed' })
  })

  it('goes no further once the app is quitting', async () => {
    const { u } = make('deb', {
      stopServer: async () => {
        calls.push('stop')
        u.dispose()
      }
    })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop'])
  })
})

// Linux only, and it rests on file modes Windows does not have.
describe.skipIf(process.platform === 'win32')('install: AppImage', () => {
  let apps: string
  let path: string
  beforeEach(async () => {
    apps = join(root, 'apps')
    path = join(apps, 'ZumiBot.AppImage')
    await fs.mkdir(apps)
    await fs.writeFile(path, 'old', { mode: 0o644 })
    vi.stubEnv('APPIMAGE', path)
  })

  it('replaces the file in place and starts it', async () => {
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', `relaunch ${path}`])
    expect(await fs.readFile(path)).toEqual(BYTES)
    expect((await fs.stat(path)).mode & 0o777).toBe(0o755)
    expect(await fs.readdir(apps)).toEqual(['ZumiBot.AppImage'])
    gone()
  })

  it('clears temp files a killed update of this AppImage left, and nothing else', async () => {
    const hex = '0123456789ab'
    const keep = [
      `.Other.AppImage.${hex}.tmp`,
      '.ZumiBot.AppImage.xyz.tmp',
      `.ZumiBot.AppImage.${hex}.tmp.bak`,
      `.ZumiBotXAppImage.${hex}.tmp`
    ]
    for (const n of [...keep, `.ZumiBot.AppImage.${hex}.tmp`]) await fs.writeFile(join(apps, n), 'x')
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    expect((await fs.readdir(apps)).sort()).toEqual([...keep, 'ZumiBot.AppImage'].sort())
    expect(calls).toEqual(['stop', `relaunch ${path}`])
  })

  it('replaces the file a link points to, not the link', async () => {
    const link = join(root, 'link.AppImage')
    await fs.symlink(path, link)
    vi.stubEnv('APPIMAGE', link)
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
    expect(await fs.readFile(path)).toEqual(BYTES)
  })

  it('leaves the old file when it cannot be replaced', async () => {
    const rename = fs.rename.bind(fs)
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      if (b === path) throw new Error('EACCES /secret')
      return rename(a, b)
    })
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    spy.mockRestore()
    expect(calls).toEqual(['stop', 'start'])
    expect(u.status()).toMatchObject({ state: 'failed', error: 'The update could not be installed' })
    expect(await fs.readFile(path, 'utf8')).toBe('old')
    expect(await fs.readdir(apps)).toEqual(['ZumiBot.AppImage'])
    expect(logs).toHaveLength(1)
    gone()
  })

  it.each(['', 'ZumiBot.AppImage'])('fails with APPIMAGE "%s"', async (v) => {
    vi.stubEnv('APPIMAGE', v)
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    expect(calls).toEqual([])
    expect(u.status().state).toBe('failed')
  })

  // Root writes anywhere, so the access check cannot fail there.
  it.skipIf(process.getuid?.() === 0)('says so before the download when its folder cannot be written to', async () => {
    await fs.chmod(apps, 0o555)
    try {
      const { u } = make('appimage')
      await u.check()
      const before = urls.length
      await u.install(V)
      expect(u.status()).toMatchObject({ state: 'failed', error: "The app's folder cannot be written to", latest: V })
      expect(urls).toHaveLength(before)
      expect(calls).toEqual([])
    } finally {
      await fs.chmod(apps, 0o755)
    }
  })

  it('names a full disk, and logs the real reason', async () => {
    const spy = vi.spyOn(fs, 'copyFile').mockRejectedValue(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' }))
    const { u } = make('appimage')
    await u.check()
    await u.install(V)
    spy.mockRestore()
    expect(u.status()).toMatchObject({ state: 'failed', error: 'Could not save the update download' })
    expect(logs.join('\n')).toContain('ENOSPC')
    expect(calls).toEqual(['stop', 'start'])
    expect(await fs.readFile(path, 'utf8')).toBe('old')
  })
})

describe('install: nsis', () => {
  it('starts the installer, quits and keeps the file it runs from', async () => {
    const { u } = make('nsis')
    await u.check()
    await u.install(V)
    const file = join(dir, V, FILES.nsis)
    expect(calls).toEqual(['stop', `run ${file} /S --updated --force-run`, 'quit'])
    expect(existsSync(file)).toBe(true)
  })

  it('fails when the installer could not be started', async () => {
    const { u } = make('nsis', { run: async () => null })
    await u.check()
    await u.install(V)
    expect(calls).toEqual(['stop', 'start'])
    expect(u.status().state).toBe('failed')
    gone()
  })
})
