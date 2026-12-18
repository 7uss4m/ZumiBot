import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendLog, relaunchAfterExit, relaunchEnv, runInstaller } from '../src/main/desktopUpdateRun'

let dir: string
let log: string
beforeEach(() => {
  dir = mkdtempSync(join(os.tmpdir(), 'zumibot-update-run-'))
  log = join(dir, 'data', 'update-log.txt')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const node = (code: string): [string, string[]] => [process.execPath, ['-e', code]]

describe('runInstaller', () => {
  it('gives the exit code and appends both outputs to the log', async () => {
    appendLog(log, 'before')
    const [cmd, args] = node('console.log("out"); console.error("err"); process.exitCode = 126')
    expect(await runInstaller(cmd, args, { logFile: log, detached: false })).toBe(126)
    const text = readFileSync(log, 'utf8')
    expect(text).toMatch(/^before\n/)
    expect(text).toContain('out\n')
    expect(text).toContain('err\n')
  })

  it('passes arguments as they are, with no shell', async () => {
    const odd = '$(touch pwned); "a b"'
    await runInstaller(process.execPath, ['-e', 'console.log(process.argv[1])', odd], { logFile: log, detached: false })
    expect(readFileSync(log, 'utf8')).toBe(`${odd}\n`)
  })

  it('is null for a command that is not there, attached or not', async () => {
    for (const detached of [false, true]) expect(await runInstaller(join(dir, 'missing'), [], { logFile: log, detached })).toBeNull()
  })

  it('answers 0 for a detached one as soon as it has started', async () => {
    const [cmd, args] = node('setTimeout(() => process.exit(3), 300)')
    expect(await runInstaller(cmd, args, { logFile: log, detached: true })).toBe(0)
  })

  it('still runs when the log cannot be written', async () => {
    const [cmd, args] = node('process.exitCode = 4')
    expect(await runInstaller(cmd, args, { logFile: join(process.execPath, 'x', 'log'), detached: false })).toBe(4)
    expect(() => appendLog(join(process.execPath, 'x', 'log'), 'a')).not.toThrow()
    expect(existsSync(log)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('relaunchEnv', () => {
  const MOUNT = '/tmp/.mount_ZumiBxyz'
  const exe = `${MOUNT}/zumibot`
  // What AppRun (app-builder-lib, generateAppRunScript) exports over the user's own values.
  const appRun = (m: string, own: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
    const after = (k: string): string => (own[k] ? `:${own[k]}` : '')
    return {
      ...own,
      APPIMAGE: '/home/u/ZumiBot.AppImage',
      APPDIR: m,
      ARGV0: 'ZumiBot.AppImage',
      OWD: '/home/u',
      PATH: `${m}:${m}/usr/sbin${after('PATH')}`,
      XDG_DATA_DIRS: `${m}/usr/share/${after('XDG_DATA_DIRS')}:/usr/share/gnome:/usr/local/share/:/usr/share/`,
      LD_LIBRARY_PATH: `${m}/usr/lib${after('LD_LIBRARY_PATH')}`,
      GSETTINGS_SCHEMA_DIR: `${m}/usr/share/glib-2.0/schemas${after('GSETTINGS_SCHEMA_DIR')}`
    }
  }

  it('drops the old mount from every list and keeps the rest in order', () => {
    const own = {
      HOME: '/home/u',
      PATH: '/home/u/bin:/usr/bin',
      LD_LIBRARY_PATH: '/opt/cuda',
      GSETTINGS_SCHEMA_DIR: '/s',
      XDG_DATA_DIRS: '/x'
    }
    expect(relaunchEnv(appRun(MOUNT, own), exe)).toEqual({ ...own, XDG_DATA_DIRS: '/x:/usr/share/gnome:/usr/local/share/:/usr/share/' })
  })

  it('deletes a list that held nothing else', () => {
    const env = relaunchEnv(appRun(MOUNT, { PATH: '/usr/bin' }), exe)
    expect(env).not.toHaveProperty('LD_LIBRARY_PATH')
    expect(env).not.toHaveProperty('GSETTINGS_SCHEMA_DIR')
  })

  it('keeps a folder whose name only starts the same', () => {
    expect(relaunchEnv(appRun(MOUNT, { PATH: `${MOUNT}2/bin:/usr/bin` }), exe)['PATH']).toBe(`${MOUNT}2/bin:/usr/bin`)
  })

  it('drops both forms of a mount reached through a link', () => {
    const real = join(realpathSync(dir), 'real')
    const link = join(dir, 'link')
    mkdirSync(real)
    symlinkSync(real, link)
    const env = appRun(link, { PATH: `${real}/bin:/usr/bin` })
    // The exe's own path has its links resolved; a raw one must work as well.
    for (const e of [join(real, 'zumibot'), join(link, 'zumibot')]) {
      expect(relaunchEnv(env, e)['PATH']).toBe('/usr/bin')
      expect(relaunchEnv(env, e)).not.toHaveProperty('LD_LIBRARY_PATH')
    }
  })

  it('loses nothing of the user for a .deb, with no APPDIR or with an inherited one', () => {
    const deb = '/opt/ZumiBot/zumibot'
    const own = { PATH: '/home/u/bin::/usr/bin', LD_LIBRARY_PATH: '/opt/cuda', XDG_DATA_DIRS: '', KEEP: '1' }
    expect(relaunchEnv(own, deb)).toEqual(own)
    for (const APPDIR of ['/home/u', '/', '', 'home/u', '/tmp/.mount_Cursor'])
      expect(relaunchEnv({ ...own, APPDIR }, deb), APPDIR).toEqual(own)
  })
})

describe.skipIf(process.platform === 'win32')('relaunchAfterExit', () => {
  it('starts the target only once the process is gone, with its arguments, a clean env and its privileges', async () => {
    const out = join(dir, 'started.json')
    const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      const write = `const fs = require('fs')
        const nnp = process.platform === 'linux' ? /NoNewPrivs:\\s*(\\d)/.exec(fs.readFileSync('/proc/self/status', 'utf8'))[1] : '0'
        fs.writeFileSync(process.argv[1] + '.tmp', JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd(), nnp }))
        fs.renameSync(process.argv[1] + '.tmp', process.argv[1])`
      const args = ['--no-sandbox', 'a b', '$(touch pwned)', '"; exit 1']
      const env = { ...process.env, KEEP: 'yes', APPIMAGE: '/a', APPDIR: '/b', ARGV0: 'c', OWD: '/d', LD_LIBRARY_PATH: '/b/usr/lib' }
      expect(await relaunchAfterExit(process.execPath, ['-e', write, out, '--', ...args], { pid: old.pid!, env, exe: '/b/zumibot' })).toBe(
        true
      )
      await new Promise((r) => setTimeout(r, 600))
      expect(existsSync(out)).toBe(false)
      old.kill('SIGKILL')
      await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 5000 })
      const got = JSON.parse(readFileSync(out, 'utf8')) as { args: string[]; env: Record<string, string>; cwd: string; nnp: string }
      expect(got.args.slice(-args.length)).toEqual(args)
      expect(got.env['KEEP']).toBe('yes')
      for (const k of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD', 'LD_LIBRARY_PATH']) expect(got.env).not.toHaveProperty(k)
      expect(got.cwd).toBe('/')
      expect(got.nnp).toBe('0')
    } finally {
      old.kill('SIGKILL')
    }
  })

  it('hands on no open file of the old app, which would keep its AppImage mounted', async () => {
    const [out, held, shell] = [join(dir, 'fds'), join(dir, 'held'), join(dir, 'sh')]
    writeFileSync(shell, `#!/bin/sh\nexec 3>'${held}' 9>'${held}'\nexec /bin/sh "$@"\n`, { mode: 0o755 }) // as inherited from the app
    const list = `for n in 3 9; do if (: >&$n) 2>/dev/null; then echo "$n"; fi; done > "$0.tmp"; mv "$0.tmp" "$0"`
    // No process has this pid: above the kernel's highest.
    expect(await relaunchAfterExit('/bin/sh', ['-c', list, out], { pid: 2 ** 30, env: process.env, exe: '/b/zumibot', shell })).toBe(true)
    await vi.waitFor(() => expect(existsSync(out)).toBe(true), { timeout: 5000 })
    expect(existsSync(held)).toBe(true)
    expect(readFileSync(out, 'utf8')).toBe('')
  })

  it('is false when the helper cannot start', async () => {
    expect(await relaunchAfterExit('/bin/true', [], { pid: 1, env: {}, exe: '/opt/ZumiBot/zumibot', shell: join(dir, 'missing') })).toBe(
      false
    )
  })
})
