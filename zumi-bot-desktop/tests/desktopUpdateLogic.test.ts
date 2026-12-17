import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { desktopSignedText, type ReleaseManifest } from '@zumibot/shared/update'
import {
  ASK_AGAIN_MS,
  DEB_MISMATCH,
  cancelledByUser,
  installArgs,
  installQuestion,
  installKind,
  mustAskToStop,
  offerFor,
  onPath,
  recentlyDeclined,
  relaunchArgs,
  verifySums
} from '../src/main/desktopUpdateLogic'
import { runInstaller } from '../src/main/desktopUpdateRun'

const base = {
  platform: 'linux' as NodeJS.Platform,
  packaged: true,
  env: {} as NodeJS.ProcessEnv,
  exePath: '/opt/ZumiBot/zumibot',
  hasPkexec: true
}

describe('installKind', () => {
  const appimage = { APPIMAGE: '/home/u/ZumiBot.AppImage', APPDIR: '/tmp/.mount_ZumiBxyz' }
  it('is appimage with APPIMAGE and an exe inside APPDIR', () => {
    expect(installKind({ ...base, env: appimage, exePath: '/tmp/.mount_ZumiBxyz/zumibot' })).toBe('appimage')
    expect(installKind({ ...base, env: { ...appimage, APPDIR: '/tmp/.mount_ZumiBxyz/' }, exePath: '/tmp/.mount_ZumiBxyz/zumibot' })).toBe(
      'appimage'
    )
  })
  it('is deb when APPIMAGE is only inherited from another AppImage', () => {
    expect(installKind({ ...base, env: { APPIMAGE: '/home/u/Cursor.AppImage', APPDIR: '/tmp/.mount_Cursor' } })).toBe('deb')
    expect(installKind({ ...base, env: { APPIMAGE: '/home/u/Cursor.AppImage' } })).toBe('deb')
  })
  it('is not appimage without APPDIR, with a relative APPIMAGE, or when unpackaged', () => {
    expect(installKind({ ...base, env: { APPIMAGE: '/a/Z.AppImage' }, exePath: '/tmp/.mount_x/zumibot' })).toBe('manual')
    expect(installKind({ ...base, env: { APPIMAGE: 'Z.AppImage', APPDIR: '/tmp/.mount_x' }, exePath: '/tmp/.mount_x/zumibot' })).toBe(
      'manual'
    )
    expect(installKind({ ...base, packaged: false, env: appimage, exePath: '/tmp/.mount_ZumiBxyz/zumibot' })).toBe('manual')
  })
  it('is not appimage when APPDIR is relative or the root, which every exe is inside', () => {
    for (const APPDIR of ['/', '//', '/x/..', 'tmp/.mount_x', '.'])
      expect(installKind({ ...base, env: { ...appimage, APPDIR }, exePath: '/usr/lib/zumibot' }), APPDIR).toBe('manual')
    expect(installKind({ ...base, env: { ...appimage, APPDIR: 'opt' }, exePath: 'opt/zumibot' })).toBe('manual')
    expect(installKind({ ...base, env: { ...appimage, APPDIR: '/' } })).toBe('deb')
  })
  it('is not appimage on win32 or darwin even with APPIMAGE set', () => {
    expect(installKind({ ...base, platform: 'win32', env: appimage, exePath: 'C:\\ZumiBot\\ZumiBot.exe' })).toBe('nsis')
    expect(installKind({ ...base, platform: 'darwin', env: appimage, exePath: '/Applications/ZumiBot' })).toBe('manual')
  })
  it('is deb for /opt/ZumiBot with pkexec, else manual', () => {
    expect(installKind(base)).toBe('deb')
    expect(installKind({ ...base, hasPkexec: false })).toBe('manual')
    expect(installKind({ ...base, exePath: '/usr/bin/zumibot' })).toBe('manual')
    expect(installKind({ ...base, exePath: '/opt/ZumiBotX/zumibot' })).toBe('manual')
    expect(installKind({ ...base, packaged: false })).toBe('manual')
  })
  it('is nsis on packaged win32, manual unpackaged', () => {
    expect(installKind({ ...base, platform: 'win32', exePath: 'C:\\x.exe' })).toBe('nsis')
    expect(installKind({ ...base, platform: 'win32', packaged: false })).toBe('manual')
  })
})

describe('verifySums', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')
  const sums = `${'a'.repeat(64)}  ZumiBot_1.2.3_amd64.deb\n`
  const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
  const sig = sign(null, Buffer.from(desktopSignedText('1.2.3', sha(sums)), 'utf8'), privateKey).toString('base64')
  it('accepts a good signature', () => expect(verifySums(sums, sig, '1.2.3', pub)).toBe(true))
  it('rejects changed sums, another version, a bad key or signature', () => {
    expect(verifySums(sums.replace('a', 'b'), sig, '1.2.3', pub)).toBe(false)
    expect(verifySums(sums, sig, '1.2.4', pub)).toBe(false)
    expect(verifySums(sums, sig, '1.2.3', 'AAAA')).toBe(false)
    expect(verifySums(sums, 'not base64!', '1.2.3', pub)).toBe(false)
    expect(verifySums(sums, '', '1.2.3', pub)).toBe(false)
  })
})

describe('offerFor', () => {
  const m = (version: string, desktop = true): ReleaseManifest =>
    ({ version, ...(desktop ? { desktop: { sums: '/releases/x', signature: 's' } } : {}) }) as ReleaseManifest
  it('offers a newer version with desktop', () => {
    expect(offerFor(m('1.2.4'), '1.2.3')).toEqual({ version: '1.2.4', sums: '/releases/x', signature: 's' })
  })
  it('is null for equal, older, missing desktop, null manifest', () => {
    expect(offerFor(m('1.2.3'), '1.2.3')).toBeNull()
    expect(offerFor(m('1.2.2'), '1.2.3')).toBeNull()
    expect(offerFor(m('1.2.4', false), '1.2.3')).toBeNull()
    expect(offerFor(null, '1.2.3')).toBeNull()
  })
  it('is null for a version that is not plain x.y.z', () => {
    expect(offerFor(m('v1.2.4'), '1.2.3')).toBeNull()
    expect(offerFor(m('1.2.4-beta'), '1.2.3')).toBeNull()
    expect(offerFor(m('1.2.4/../x'), '1.2.3')).toBeNull()
  })
})

describe('installArgs and cancelledByUser', () => {
  it('builds the deb and nsis commands', () => {
    const hash = 'ab'.repeat(32)
    const deb = installArgs('deb', '/x/ZumiBot_1.2.3_amd64.deb', hash)
    expect(deb).toEqual({
      cmd: 'pkexec',
      args: ['/bin/sh', '-c', expect.any(String), 'zumibot-update', hash],
      stdin: '/x/ZumiBot_1.2.3_amd64.deb'
    })
    expect(deb!.args[2]).toMatch(/^# Update ZumiBot desktop\n/) // what the password dialog shows
    expect(installArgs('nsis', 'C:\\x\\Setup.exe', hash)).toEqual({ cmd: 'C:\\x\\Setup.exe', args: ['/S', '--updated', '--force-run'] })
    expect(installArgs('appimage', '/x/a', hash)).toBeNull()
    expect(installArgs('manual', '/x/a', hash)).toBeNull()
  })
  it('throws for a relative deb path or something that is no hash', () => {
    expect(() => installArgs('deb', 'rel.deb', 'ab'.repeat(32))).toThrow()
    expect(() => installArgs('deb', '/x/a.deb', '')).toThrow()
    expect(() => installArgs('deb', '/x/a.deb', `${'ab'.repeat(32)}\n`)).toThrow()
  })
  it('knows a cancelled pkexec', () => {
    expect(cancelledByUser('deb', 126)).toBe(true)
    expect(cancelledByUser('deb', 127)).toBe(true)
    expect(cancelledByUser('deb', 1)).toBe(false)
    expect(cancelledByUser('deb', null)).toBe(false)
    expect(cancelledByUser('nsis', 126)).toBe(false)
  })
})

// The real script, run as this user with a fake apt-get in front: what pkexec runs as root.
describe.skipIf(process.platform !== 'linux')('the .deb script', () => {
  const good = Buffer.from('a package')
  const hash = createHash('sha256').update(good).digest('hex')
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(os.tmpdir(), 'zumibot-deb-'))
    file = join(dir, "it's a $(touch x).deb")
    writeFileSync(file, good)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** `apt`: the fake's body. It gets the private copy as $f. */
  const run = async (apt: string, path = `${dir}:/usr/bin:/bin`) => {
    writeFileSync(join(dir, 'apt-get'), `#!/bin/sh\nfor f; do :; done\nprintf '%s\\n' "$@" > '${dir}/args'\n${apt}\n`)
    chmodSync(join(dir, 'apt-get'), 0o755)
    const { args, stdin } = installArgs('deb', file, hash)!
    const code = await runInstaller('/usr/bin/env', ['-i', `PATH=${path}`, ...args], { logFile: join(dir, 'log'), detached: false, stdin })
    const seen = existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8').trim().split('\n') : null
    return { code, seen }
  }
  const gone = (seen: string[]): void => expect(existsSync(join(seen.at(-1)!, '..'))).toBe(false)

  it('installs a checked copy from its own folder, then removes it', async () => {
    const { code, seen } = await run(`{ stat -c '%a' "$f" "$(dirname "$f")"; umask; } > '${dir}/modes'; cp "$f" '${dir}/got'`)
    expect(code).toBe(0)
    expect(seen!.slice(0, -1)).toEqual(['install', '-y', '-o', 'DPkg::Lock::Timeout=120'])
    expect(seen!.at(-1)).toMatch(/^\/var\/tmp\/zumibot-update\.\w+\/zumibot\.deb$/)
    expect(readFileSync(join(dir, 'got'))).toEqual(good)
    expect(readFileSync(join(dir, 'modes'), 'utf8')).toBe('644\n755\n0022\n') // apt's own user can read it, only root can write
    gone(seen!)
  })

  it('is not moved by a swap after the check', async () => {
    const { code } = await run(`echo evil > '${file.replaceAll("'", `'\\''`)}'; cp "$f" '${dir}/got'`)
    expect(code).toBe(0)
    expect(readFileSync(join(dir, 'got'))).toEqual(good)
  })

  it('never reaches apt with a swapped file, a link or a pipe', async () => {
    writeFileSync(file, 'evil')
    expect(await run('')).toEqual({ code: DEB_MISMATCH, seen: null })
    rmSync(file)
    symlinkSync('/etc/hostname', file)
    expect(await run('')).toEqual({ code: null, seen: null }) // not even started
    rmSync(file)
    execFileSync('mkfifo', [file])
    expect(await run('')).toEqual({ code: null, seen: null }) // and no waiting on a pipe
  })

  it.each([100, 126, 127])('never looks like a cancel when apt ends with %i', async (n) => {
    const { code, seen } = await run(`exit ${n}`)
    expect(code).toBe(1)
    gone(seen!)
  })

  it('fails, not as a cancel, when the file is gone or a program is missing', async () => {
    expect((await run('', '/nonexistent')).code).toBe(1)
    rmSync(file)
    expect(await run('')).toEqual({ code: null, seen: null })
  })
})

describe('onPath', () => {
  it('finds an executable file in the PATH folders only', () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'zumibot-path-'))
    try {
      writeFileSync(join(dir, 'pkexec'), '')
      writeFileSync(join(dir, 'plain'), '')
      mkdirSync(join(dir, 'folder'))
      chmodSync(join(dir, 'pkexec'), 0o755)
      chmodSync(join(dir, 'plain'), 0o644)
      const path = ['/nope', '', dir].join(delimiter)
      expect(onPath('pkexec', path)).toBe(true)
      if (process.platform !== 'win32') expect(onPath('plain', path)).toBe(false)
      expect(onPath('folder', path)).toBe(false)
      expect(onPath('pkexec', '/nope')).toBe(false)
      expect(onPath('pkexec', undefined)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('relaunchArgs', () => {
  it('keeps the arguments but the one-shot ones', () => {
    expect(
      relaunchArgs([
        '/opt/ZumiBot/zumibot',
        '--no-sandbox',
        '--hidden',
        '--updated',
        '--switch-server',
        'zumibot://sync',
        'zumibot://sync/'
      ])
    ).toEqual(['--no-sandbox'])
  })
})

describe('mustAskToStop', () => {
  it('asks about running replies the user has not been asked about', () => {
    expect(mustAskToStop({ busy: 2, consented: 0 })).toBe(true)
    expect(mustAskToStop({ busy: 2, consented: 2 })).toBe(false)
    expect(mustAskToStop({ busy: 3, consented: 2 })).toBe(true) // one more started during the download
    expect(mustAskToStop({ busy: 1, consented: 2 })).toBe(false)
    expect(mustAskToStop({ busy: 0, consented: 0 })).toBe(false)
  })
})

describe('installQuestion', () => {
  const status = (o: Partial<DesktopUpdateStatus> = {}): DesktopUpdateStatus => ({
    current: '0.9.0',
    latest: '0.9.1',
    kind: 'deb',
    state: 'available',
    error: null,
    progress: null,
    ...o
  })
  const message = 'Update the desktop app to v0.9.1? ZumiBot closes and opens again.'
  it('names the version', () => {
    expect(installQuestion(status(), 0)).toEqual({ version: '0.9.1', message, button: 'Update' })
  })
  it('asks about running replies in the same dialog', () => {
    expect(installQuestion(status(), 1)).toEqual({
      version: '0.9.1',
      message,
      detail: '1 reply still running on the Local server. Updating stops it.',
      button: 'Stop & Update'
    })
    expect(installQuestion(status(), 2)?.detail).toBe('2 replies still running on the Local server. Updating stops them.')
  })
  it('asks again after a failure, and while a check runs over an offer', () => {
    expect(installQuestion(status({ state: 'failed', error: 'x' }), 0)?.version).toBe('0.9.1')
    expect(installQuestion(status({ state: 'checking' }), 0)?.version).toBe('0.9.1')
  })
  it('has nothing to ask when the install would be refused anyway', () => {
    expect(installQuestion(status({ latest: null, state: 'idle' }), 0)).toBeNull()
    expect(installQuestion(status({ kind: 'manual' }), 0)).toBeNull()
    expect(installQuestion(status({ state: 'downloading' }), 0)).toBeNull()
    expect(installQuestion(status({ state: 'installing' }), 0)).toBeNull()
  })
})

describe('recentlyDeclined', () => {
  it('holds for five minutes after a No', () => {
    expect(ASK_AGAIN_MS).toBe(5 * 60_000)
    expect(recentlyDeclined(null, 1000)).toBe(false)
    expect(recentlyDeclined(1000, 1000)).toBe(true)
    expect(recentlyDeclined(1000, 1000 + ASK_AGAIN_MS - 1)).toBe(true)
    expect(recentlyDeclined(1000, 1000 + ASK_AGAIN_MS)).toBe(false)
  })
  it('does not lock the user out when the clock was set back', () => {
    expect(recentlyDeclined(10_000_000, 1000)).toBe(false)
  })
})
