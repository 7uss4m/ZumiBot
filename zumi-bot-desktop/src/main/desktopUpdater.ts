import { randomBytes } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { DISK_FAILED, SiteError, downloadFile, fetchManifest, fetchText, isDiskError, tarballUrl } from '@zumibot/backend/releaseSite'
import { sha256File } from '@zumibot/backend/sha256sums'
import { UNSIGNED } from '@zumibot/backend/signature'
import { pickInstaller, type DesktopKind, type DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { ALREADY_UPDATING, RELEASE_PUBLIC_KEY, UPDATE_CHECK_MS, UPDATE_SITE, UPDATE_STALE_MS } from '@zumibot/shared/update'
import { CANCELLED, DEB_MISMATCH, MAX_INSTALLER_BYTES, cancelledByUser, installArgs, offerFor, verifySums } from './desktopUpdateLogic'

// The desktop app's own update (docs/architecture/updates.md): a signed list of installers from the showcase site, the one
// for this install checked against it, then installed the way this install was made. Nothing here is Electron's.

// An installer carries Electron, the server and the wake model, so the server tarball's limits are too small for it.
const INSTALLER_LIMITS = { maxBytes: MAX_INSTALLER_BYTES, timeoutMs: 60 * 60_000 }
const CHECK_AGAIN_MS = 10_000 // a page may ask as often as it likes; the site is not asked more often than this
const MISMATCH = 'The download did not match its checksum'
const NOT_INSTALLED = 'The update could not be installed'
const NO_CHECK = 'Could not check for updates'

/** A message made here, fixed text: safe to show. */
class UpdateError extends Error {}
/** The user said no: nothing failed, and the update is still there. */
class Cancelled extends Error {}

export interface DesktopUpdaterDeps {
  current: string
  kind: DesktopKind
  arch: 'x64' | 'arm64'
  /** Downloads only: what is in it when the app starts is deleted. */
  dir: string
  fetch: typeof fetch
  /** The exit code, null when it could not be run. An nsis installer answers 0 once started: it outlives the app. */
  run(cmd: string, args: string[], stdin: string | undefined): Promise<number | null>
  /** Rejects when the user keeps what is running. */
  stopServer(): Promise<void>
  /** Called after every stopServer attempt that did not end in an update: a no-op when nothing was stopped. */
  startServer(): Promise<void>
  relaunch(path?: string): void
  quit(): void
  log(text: string): void
  now(): number
}

interface Offer {
  version: string
  sums: string
  signature: string
}

export function createDesktopUpdater(d: DesktopUpdaterDeps) {
  let offer: Offer | null = null
  let view: Pick<DesktopUpdateStatus, 'state' | 'error' | 'progress'> = { state: 'idle', error: null, progress: null }
  let installing = false
  let installs = 0 // a check that an install overtook must not write over its outcome
  let checkRun: Promise<DesktopUpdateStatus> | null = null
  let triedAt: number | null = null // the last finished check, failed ones too
  let cleaned = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<(s: DesktopUpdateStatus) => void>()

  const snapshot = (): DesktopUpdateStatus => ({ current: d.current, latest: offer?.version ?? null, kind: d.kind, ...view })

  function show(state: DesktopUpdateStatus['state'], error: string | null = null, progress: number | null = null): void {
    view = { state, error, progress }
    for (const cb of [...listeners]) {
      try {
        cb(snapshot())
      } catch {
        console.error('telling a page about the desktop update failed')
      }
    }
  }

  function log(text: string): void {
    try {
      d.log(text)
    } catch {
      console.error('could not write the update log')
    }
  }

  /** Only fixed texts reach a page; anything else is the caller's generic line. */
  function textOf(err: unknown, generic: string): string {
    if (err instanceof UpdateError || err instanceof SiteError) return err.message
    return err instanceof Error && err.message === DISK_FAILED ? DISK_FAILED : generic
  }

  function arm(ms: number): void {
    if (timer) clearTimeout(timer)
    timer = null
    if (disposed) return
    timer = setTimeout(() => {
      timer = null
      if (installing) arm(UPDATE_STALE_MS)
      else void check()
    }, ms)
    timer.unref()
  }

  /** The release's checksum list, signed by the publisher for exactly this version. */
  async function signedSums(o: Offer): Promise<string> {
    if (o.sums !== `/releases/${o.version}/SHA256SUMS-desktop`) throw new UpdateError(new SiteError('unusable').message)
    const sums = await fetchText(tarballUrl(UPDATE_SITE, o.sums), d.fetch)
    if (!verifySums(sums, o.signature, o.version, RELEASE_PUBLIC_KEY)) throw new UpdateError(UNSIGNED)
    return sums
  }

  /** The newer release this install can take, or null. A manual install only links to the download page. */
  async function findOffer(): Promise<Offer | null> {
    const found = await fetchManifest(UPDATE_SITE, d.fetch)
    const o = offerFor(found?.manifest ?? null, d.current)
    if (!o) return null
    const sums = await signedSums(o)
    return d.kind === 'manual' || pickInstaller(sums, o.version, d.kind, d.arch) ? o : null
  }

  /** `failure`: the install error to leave on show, for the check after a failed install. */
  async function runCheck(failure: string | null = null): Promise<DesktopUpdateStatus> {
    if (installing || disposed) return snapshot()
    const mine = installs
    if (failure === null) show('checking')
    let found: Offer | null = null
    let error: string | null = null
    let unanswered = false
    try {
      if (!cleaned) {
        cleaned = true // before there is any offer, so never under a running install
        await fs.rm(d.dir, { recursive: true, force: true }).catch(() => undefined)
      }
      found = await findOffer()
    } catch (err) {
      error = textOf(err, NO_CHECK)
      unanswered = !(err instanceof UpdateError) // that one is an answer: a release we refuse
    }
    triedAt = d.now()
    arm(unanswered ? UPDATE_STALE_MS : UPDATE_CHECK_MS)
    if (installs !== mine) return snapshot()
    const kept = unanswered && offer !== null
    if (!kept) offer = found
    if (failure !== null) show('failed', failure)
    else if (kept) show('available')
    else show(found ? 'available' : 'idle', error)
    return snapshot()
  }

  /** After a check still on its way, not instead of it: an install may have overtaken that one, and it then changes nothing. */
  function startCheck(failure: string | null = null): Promise<DesktopUpdateStatus> {
    // A microtask later, so a listener that asks for the status during the first push finds this run already set.
    const run = (checkRun ?? Promise.resolve())
      .then(() => runCheck(failure))
      .finally(() => {
        if (checkRun === run) checkRun = null
      })
    checkRun = run
    return run
  }

  function check(): Promise<DesktopUpdateStatus> {
    if (installing || disposed) return Promise.resolve(snapshot())
    if (checkRun) return checkRun
    const since = triedAt === null ? null : d.now() - triedAt // negative when the clock was set back
    if (since !== null && since >= 0 && since < CHECK_AGAIN_MS) return Promise.resolve(snapshot())
    return startCheck()
  }

  function status(): DesktopUpdateStatus {
    if (triedAt !== null && d.now() - triedAt >= UPDATE_STALE_MS && !checkRun) void check()
    return snapshot()
  }

  async function verify(file: string, sha256: string): Promise<void> {
    if ((await sha256File(file)) !== sha256) throw new UpdateError(MISMATCH)
  }

  async function download(o: Offer, dir: string): Promise<{ file: string; sha256: string }> {
    // Fetched and checked again: the last step before any installer byte.
    const pick = pickInstaller(await signedSums(o), o.version, d.kind, d.arch)
    if (!pick) throw new UpdateError('There is no installer for this computer')
    await fs.mkdir(d.dir, { recursive: true, mode: 0o700 })
    await fs.rm(dir, { recursive: true, force: true })
    await fs.mkdir(dir, { mode: 0o700 }) // made here, not found here: nobody else can write in it
    const file = join(dir, pick.file)
    await downloadFile(tarballUrl(UPDATE_SITE, `/releases/${o.version}/${pick.file}`), file, d.fetch, {
      ...INSTALLER_LIMITS,
      onProgress: (received, total) => {
        const percent = total === null ? null : Math.min(100, Math.floor((received / total) * 100))
        if (percent !== view.progress) show('downloading', null, percent)
      }
    })
    await verify(file, pick.sha256)
    return { file, sha256: pick.sha256 }
  }

  /** The running AppImage: the path it is started by, and the file itself when that is a link. */
  async function appImage(): Promise<{ path: string; target: string }> {
    const path = process.env.APPIMAGE
    if (!path || !isAbsolute(path)) throw new Error('APPIMAGE is not an absolute path')
    const target = await fs.realpath(path)
    try {
      await fs.access(dirname(target), constants.W_OK | constants.X_OK)
    } catch {
      throw new UpdateError("The app's folder cannot be written to")
    }
    return { path, target }
  }

  /** Puts the new AppImage where the old one is, in one rename; the running one keeps its open file. */
  async function replaceAppImage(file: string, sha256: string): Promise<string> {
    const { path, target } = await appImage()
    const folder = dirname(target)
    const prefix = `.${basename(target)}.`
    // What an update killed half way left here: each is a whole installer in size.
    for (const n of await fs.readdir(folder).catch(() => [] as string[]))
      if (n.startsWith(prefix) && /^[0-9a-f]{12}\.tmp$/.test(n.slice(prefix.length)))
        await fs.rm(join(folder, n), { force: true }).catch(() => undefined)
    const tmp = join(folder, `${prefix}${randomBytes(6).toString('hex')}.tmp`)
    try {
      await fs.copyFile(file, tmp, constants.COPYFILE_EXCL)
      await fs.chmod(tmp, 0o755)
      const h = await fs.open(tmp, 'r+')
      // On disk before it takes the name: a power cut must not leave an empty app.
      await h.sync().finally(() => h.close())
      await verify(tmp, sha256)
      await fs.rename(tmp, target)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      if (!isDiskError(err)) throw err
      log(`Replacing the AppImage failed: ${String(err)}`)
      throw new Error(DISK_FAILED)
    }
    return path
  }

  async function runStep(file: string, sha256: string): Promise<void> {
    const step = installArgs(d.kind, file, sha256)
    if (!step) throw new Error(`no installer command for ${d.kind}`)
    // Again, right before it runs: stopping the server can wait on the user for minutes.
    await verify(file, sha256)
    const code = await d.run(step.cmd, step.args, step.stdin)
    if (code === 0) return
    if (cancelledByUser(d.kind, code)) throw new Cancelled(`the installer ended with exit code ${code}`)
    if (d.kind === 'deb' && code === DEB_MISMATCH) throw new UpdateError(MISMATCH)
    throw new Error(`the installer ended with ${code === null ? 'no exit code' : `exit code ${code}`}`)
  }

  /**
   * Rejects only when there is nothing to do; every later outcome is in the status. After a success the app is on its
   * way out, so `installing` stays set. `agreed` is the version offered when the user was asked, null for none: a check
   * since then can have found another, which nobody agreed to.
   */
  async function install(agreed: string | null): Promise<void> {
    if (d.kind === 'manual') throw new Error('This install cannot update itself')
    if (installing) throw new Error(ALREADY_UPDATING)
    const o = offer
    if (!o || agreed === null) throw new Error('There is no newer release to install')
    if (o.version !== agreed) throw new Error('The update changed meanwhile. Try again.')
    installing = true
    installs++
    const dir = join(d.dir, o.version)
    const clean = (): Promise<void> => fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    let stopped = false
    let recheck: string | null = null
    try {
      show('downloading')
      if (d.kind === 'appimage') await appImage() // said now, not after the whole download
      const { file, sha256 } = await download(o, dir)
      if (disposed) return await clean() // the app is quitting: nothing is stopped or installed behind its back
      show('installing')
      stopped = true
      await d.stopServer().catch((err: unknown) => {
        throw new Cancelled(String(err))
      })
      if (disposed) return await clean()
      if (d.kind === 'appimage') {
        const path = await replaceAppImage(file, sha256)
        await clean()
        if (!disposed) d.relaunch(path)
        return
      }
      await runStep(file, sha256)
      if (d.kind === 'nsis') return d.quit() // the installer runs from that folder; the next start clears it
      await clean()
      if (!disposed) d.relaunch()
    } catch (err) {
      await clean()
      // Before the server is back: its page loads again then, and must read the outcome, not `installing`.
      if (err instanceof Cancelled) {
        log(`Updating the desktop app to v${o.version} was cancelled: ${err.message}`)
        show('available', CANCELLED)
      } else {
        log(`Updating the desktop app to v${o.version} failed: ${String(err)}`)
        const text = textOf(err, NOT_INSTALLED)
        show('failed', text)
        // The release may have been replaced since the last check: its files are then gone.
        if (err instanceof SiteError && err.status !== undefined) recheck = text
      }
      if (stopped && !disposed) await d.startServer().catch(() => console.error('starting the local server again failed'))
      installing = false
      if (recheck !== null && !disposed) void startCheck(recheck)
    }
  }

  return {
    status,
    check,
    install,
    onStatus(cb: (s: DesktopUpdateStatus) => void): () => void {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    dispose(): void {
      disposed = true
      if (timer) clearTimeout(timer)
      timer = null
      listeners.clear()
    }
  }
}
