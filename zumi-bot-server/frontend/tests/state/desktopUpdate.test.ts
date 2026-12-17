import { describe, expect, it } from 'vitest'
import type { DesktopUpdateStatus } from '@zumibot/shared/desktopUpdate'
import { ALREADY_UPDATING, type UpdateRelease, type UpdateStatus } from '@zumibot/shared/update'
import {
  asksBusy,
  desktopErrorKey,
  desktopRow,
  desktopToastError,
  desktopWorking,
  fallbackNotice,
  installTarget,
  ipcErrorText,
  needsNewerDesktop,
  settledDesktop,
  shellBehind,
  shellVersion,
  toastOffer,
  uaShellVersion
} from '../../src/state/desktopUpdate'

const release = (version: string): UpdateRelease => ({ version, publishedAt: '2026-12-01T00:00:00Z', notes: '' })

const server = (over: Partial<UpdateStatus> = {}): UpdateStatus => ({
  current: '0.8.0',
  availability: 'ok',
  local: true,
  latest: release('0.9.0'),
  newer: true,
  checkedAt: 1000,
  checking: false,
  error: null,
  installing: false,
  lastResult: null,
  canRollBack: false,
  minDesktop: '0.8.0',
  ...over
})
const nothingNew = (over: Partial<UpdateStatus> = {}): UpdateStatus => server({ current: '0.9.0', newer: false, ...over })

const desktop = (over: Partial<DesktopUpdateStatus> = {}): DesktopUpdateStatus => ({
  current: '0.8.0',
  latest: '0.9.0',
  kind: 'deb',
  state: 'available',
  error: null,
  progress: null,
  ...over
})

describe('desktopRow', () => {
  it('offers the install for every kind that can install itself', () => {
    for (const kind of ['deb', 'appimage', 'nsis'] as const)
      expect(desktopRow(desktop({ kind }))).toEqual({
        line: 'Version 0.9.0 is available',
        action: 'install',
        label: 'Update to v0.9.0'
      })
  })
  it('offers the download page to a manual install', () => {
    expect(desktopRow(desktop({ kind: 'manual' }))).toEqual({
      line: 'Version 0.9.0 is available',
      action: 'download',
      label: 'Download v0.9.0'
    })
  })
  it('shows the progress, or no number when the size is unknown', () => {
    expect(desktopRow(desktop({ state: 'downloading', progress: 42 }))).toEqual({ line: 'Downloading… 42%', action: null, label: null })
    expect(desktopRow(desktop({ state: 'downloading', progress: 0 })).line).toBe('Downloading… 0%')
    expect(desktopRow(desktop({ state: 'downloading' })).line).toBe('Downloading…')
  })
  it('says why it failed and lets the user try again', () => {
    expect(desktopRow(desktop({ state: 'failed', error: 'The update could not be installed' }))).toEqual({
      line: 'The update could not be installed',
      action: 'install',
      label: 'Update to v0.9.0'
    })
  })
  it('has no button after a failure with no release to install', () => {
    expect(desktopRow(desktop({ state: 'failed', error: 'x', latest: null }))).toEqual({ line: 'x', action: null, label: null })
  })
  it('keeps the button after a cancel', () => {
    expect(desktopRow(desktop({ error: 'Update cancelled' }))).toEqual({
      line: 'Update cancelled',
      action: 'install',
      label: 'Update to v0.9.0'
    })
  })
  it('has plain lines for the rest', () => {
    expect(desktopRow(desktop({ state: 'installing' }))).toEqual({ line: 'Installing…', action: null, label: null })
    expect(desktopRow(desktop({ state: 'checking' }))).toEqual({ line: 'Checking…', action: null, label: null })
    expect(desktopRow(desktop({ state: 'idle', latest: null }))).toEqual({ line: 'Up to date', action: null, label: null })
    expect(desktopRow(desktop({ state: 'idle', latest: null, error: 'Could not check for updates' })).line).toBe(
      'Could not check for updates'
    )
  })
})

describe('installTarget', () => {
  it('is the desktop app on its own server when both have the version, or the desktop has a newer one', () => {
    expect(installTarget(server(), desktop())).toBe('desktop')
    expect(installTarget(server(), desktop({ latest: '0.9.1' }))).toBe('desktop')
  })
  it('is the server when the desktop release is older', () => {
    expect(installTarget(server({ latest: release('0.9.1') }), desktop())).toBe('server')
  })
  it('is the server when the desktop cannot install', () => {
    expect(installTarget(server(), desktop({ kind: 'manual' }))).toBe('server')
    expect(installTarget(server(), desktop({ latest: null }))).toBe('server')
    for (const state of ['idle', 'checking', 'downloading', 'installing', 'failed'] as const)
      expect(installTarget(server(), desktop({ state }))).toBe('server')
    expect(installTarget(server(), null)).toBe('server')
  })
  it('stays the server on a VPS page that has an update of its own', () => {
    expect(installTarget(server({ local: false }), desktop())).toBe('server')
    expect(installTarget(server({ local: false }), desktop({ latest: '0.9.1' }))).toBe('server')
  })
  it('is the desktop app when the server offers nothing, on any page', () => {
    for (const local of [true, false]) {
      expect(installTarget(nothingNew({ local }), desktop())).toBe('desktop')
      expect(installTarget(server({ local, latest: null }), desktop())).toBe('desktop')
      expect(installTarget(server({ local, availability: 'container' }), desktop())).toBe('desktop')
    }
    expect(installTarget(null, desktop())).toBe('desktop')
  })
  it('is null when neither has anything', () => {
    expect(installTarget(null, null)).toBeNull()
    expect(installTarget(nothingNew(), null)).toBeNull()
    expect(installTarget(nothingNew(), desktop({ kind: 'manual' }))).toBeNull()
    expect(installTarget(null, desktop({ state: 'failed' }))).toBeNull()
  })
})

describe('toastOffer', () => {
  it('is one offer when both have the version', () => {
    expect(toastOffer(server(), desktop(), null)).toEqual({ version: '0.9.0', text: 'ZumiBot v0.9.0 is available', notes: true })
  })
  it("offers the desktop app's version when it is the newer one", () => {
    expect(toastOffer(server(), desktop({ latest: '0.9.1' }), null)?.version).toBe('0.9.1')
  })
  it('names the desktop app when the server already runs that version', () => {
    for (const local of [true, false])
      expect(toastOffer(nothingNew({ local }), desktop(), null)).toEqual({
        version: '0.9.0',
        text: 'ZumiBot desktop app v0.9.0 is available',
        notes: false
      })
  })
  it("offers the server's without a desktop update, as before", () => {
    expect(toastOffer(server(), null, null)).toEqual({ version: '0.9.0', text: 'ZumiBot v0.9.0 is available', notes: true })
    expect(toastOffer(server({ installing: true }), null, null)).toBeNull()
    expect(toastOffer(nothingNew(), null, null)).toBeNull()
  })
  it("says it is the server's after the desktop install failed on its own server's page", () => {
    const failed = desktop({ state: 'failed', error: 'x' })
    expect(toastOffer(server(), failed, null)?.text).toBe('ZumiBot server v0.9.0 is available')
    expect(toastOffer(server({ local: false }), failed, null)?.text).toBe('ZumiBot v0.9.0 is available')
  })
  it('remembers a dismissed version whoever offers it', () => {
    expect(toastOffer(server(), desktop(), '0.9.0')).toBeNull()
    expect(toastOffer(server({ local: false }), desktop(), '0.9.0')).toBeNull()
    expect(toastOffer(server(), desktop({ latest: '0.9.1' }), '0.9.0')?.version).toBe('0.9.1')
  })
  it('waits for the server, so the offer does not change under the pointer', () => {
    expect(toastOffer(null, desktop(), null)).toBeNull()
  })
  it('gives way to the progress line while the desktop app updates', () => {
    for (const state of ['downloading', 'installing'] as const) expect(toastOffer(server(), desktop({ state }), null)).toBeNull()
  })
  it('offers nothing to a manual install', () => {
    expect(toastOffer(nothingNew(), desktop({ kind: 'manual' }), null)).toBeNull()
  })
})

describe('shellBehind', () => {
  const idle = desktop({ state: 'idle', latest: null })
  it('is true while the shell has not seen the release its own server offers', () => {
    expect(shellBehind(server(), idle)).toBe(true)
    expect(shellBehind(server(), desktop({ state: 'checking', latest: null }))).toBe(true)
    expect(shellBehind(server({ latest: release('0.9.1') }), desktop({ state: 'checking' }))).toBe(true)
  })
  it('is true while the shell still offers an older release', () => {
    expect(shellBehind(server({ latest: release('0.9.1') }), desktop())).toBe(true)
    expect(shellBehind(server(), desktop())).toBe(false)
    expect(shellBehind(server(), desktop({ latest: '0.9.1' }))).toBe(false)
  })
  it('is false when the shell knows it, already runs it, cannot install it, or failed to', () => {
    expect(shellBehind(server(), desktop({ state: 'checking' }))).toBe(false)
    expect(shellBehind(server(), { ...idle, current: '0.9.0' })).toBe(false)
    expect(shellBehind(server(), { ...idle, kind: 'manual' })).toBe(false)
    for (const state of ['downloading', 'installing', 'failed'] as const)
      expect(shellBehind(server({ latest: release('0.9.1') }), desktop({ state }))).toBe(false)
  })
  it('is false on a VPS page, with no offer, or with no shell', () => {
    expect(shellBehind(server({ local: false }), idle)).toBe(false)
    expect(shellBehind(nothingNew(), idle)).toBe(false)
    expect(shellBehind(null, idle)).toBe(false)
    expect(shellBehind(server(), null)).toBe(false)
  })
})

describe('desktopToastError', () => {
  it('shows a failed and a cancelled install', () => {
    expect(desktopToastError(desktop({ state: 'failed', error: 'No space' }), null)).toBe('No space')
    expect(desktopToastError(desktop({ error: 'Update cancelled' }), null)).toBe('Update cancelled')
  })
  it('keeps a failed background check out of the toast', () => {
    expect(desktopToastError(desktop({ state: 'idle', latest: null, error: 'Could not check for updates' }), null)).toBeNull()
  })
  it('is null with nothing wrong', () => {
    expect(desktopToastError(null, null)).toBeNull()
    expect(desktopToastError(desktop(), null)).toBeNull()
  })
  it('stays closed once closed, but another error shows', () => {
    const s = desktop({ error: 'Update cancelled' })
    expect(desktopToastError(s, desktopErrorKey(s))).toBeNull()
    expect(desktopToastError(desktop({ state: 'failed', error: 'No space' }), desktopErrorKey(s))).toBe('No space')
    expect(desktopToastError(desktop({ latest: '0.9.1', error: 'Update cancelled' }), desktopErrorKey(s))).toBe('Update cancelled')
  })
})

describe('settledDesktop', () => {
  it('keeps the last answer while a check runs', () => {
    expect(settledDesktop(desktop(), desktop({ state: 'checking' }))).toEqual(desktop())
  })
  it('takes every other state, and a first one that is a check', () => {
    const idle = desktop({ state: 'idle', latest: null })
    expect(settledDesktop(desktop(), idle)).toBe(idle)
    const first = desktop({ state: 'checking', latest: null })
    expect(settledDesktop(null, first)).toBe(first)
  })
})

describe('desktopWorking', () => {
  it('is true only while it downloads or installs', () => {
    expect(desktopWorking(desktop({ state: 'downloading' }))).toBe(true)
    expect(desktopWorking(desktop({ state: 'installing' }))).toBe(true)
    for (const state of ['idle', 'checking', 'available', 'failed'] as const) expect(desktopWorking(desktop({ state }))).toBe(false)
    expect(desktopWorking(null)).toBe(false)
  })
})

describe('asksBusy', () => {
  it('asks the Local server, and one not known yet, but never a VPS', () => {
    expect(asksBusy(server())).toBe(true)
    expect(asksBusy(null)).toBe(true)
    expect(asksBusy(server({ local: false }))).toBe(false)
  })
})

describe('the shell version', () => {
  const ua = (app: string): string =>
    `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${app} Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36`
  it('reads the user agent in any casing', () => {
    expect(uaShellVersion(ua('ZumiBot/0.7.5'))).toBe('0.7.5')
    expect(uaShellVersion(ua('zumibot/0.7.5'))).toBe('0.7.5')
  })
  it('is null when it is not there', () => {
    expect(uaShellVersion(ua(''))).toBeNull()
    expect(uaShellVersion(ua('NotZumiBot/0.7.5'))).toBeNull()
    expect(uaShellVersion(ua('ZumiBot/0.7'))).toBeNull()
    expect(uaShellVersion(ua('ZumiBot/0.7.5-beta.1'))).toBeNull()
    expect(uaShellVersion('')).toBeNull()
  })
  it("prefers the shell's own answer, and a browser has none", () => {
    expect(shellVersion(true, desktop({ current: '0.8.1' }), ua('ZumiBot/0.7.5'))).toBe('0.8.1')
    expect(shellVersion(true, null, ua('ZumiBot/0.7.5'))).toBe('0.7.5')
    expect(shellVersion(false, null, ua('ZumiBot/0.7.5'))).toBeNull()
  })
})

describe('needsNewerDesktop', () => {
  it('compares the shell with the oldest one the server supports', () => {
    expect(needsNewerDesktop('0.7.5', '0.8.0')).toBe(true)
    expect(needsNewerDesktop('0.8.0', '0.8.0')).toBe(false)
    expect(needsNewerDesktop('0.10.0', '0.8.0')).toBe(false)
    expect(needsNewerDesktop(null, '0.8.0')).toBe(false)
  })
})

describe('fallbackNotice', () => {
  const text = 'Some features need the desktop app v0.8.0. '
  it('shows to an old shell that cannot update itself', () => {
    expect(fallbackNotice('0.7.5', '0.8.0', null, false)).toBe(text)
    expect(fallbackNotice('0.7.5', '0.8.0', desktop({ current: '0.7.5', kind: 'manual' }), true)).toBe(text)
  })
  it('is null when the Update button does it, the shell has not answered yet, or it is new enough', () => {
    expect(fallbackNotice('0.7.5', '0.8.0', desktop({ current: '0.7.5' }), true)).toBeNull()
    expect(fallbackNotice('0.7.5', '0.8.0', null, true)).toBeNull()
    expect(fallbackNotice('0.8.0', '0.8.0', null, false)).toBeNull()
    expect(fallbackNotice(null, '0.8.0', null, false)).toBeNull()
  })
  it('is null before the server answered', () => {
    expect(fallbackNotice('0.7.5', undefined, null, false)).toBeNull()
  })
})

describe('ipcErrorText', () => {
  const wrap = (text: string): Error => new Error(`Error invoking remote method 'desktop:update:install': ${text}`)
  it("drops Electron's prefix", () => {
    expect(ipcErrorText(wrap('Error: Save your changes first.'))).toBe('Save your changes first.')
    expect(ipcErrorText(wrap('TypeError: bad'))).toBe('bad')
  })
  it("shows a No in the shell's own dialog, and the wait after it, as one plain line", () => {
    expect(ipcErrorText(wrap('Error: Update cancelled'))).toBe('Update cancelled')
    const wait = 'You cancelled this update a moment ago. Try again in a few minutes.'
    expect(ipcErrorText(wrap(`Error: ${wait}`))).toBe(wait)
  })
  it('keeps a text that has none', () => {
    expect(ipcErrorText(new Error('Disconnected'))).toBe('Disconnected')
    expect(ipcErrorText(new Error('Error: kept'))).toBe('Error: kept')
  })
  it('says an update already runs', () => {
    expect(ipcErrorText(wrap(`Error: ${ALREADY_UPDATING}`))).toBe('An update is already running')
  })
  it('never shows an empty line', () => {
    expect(ipcErrorText(wrap('Error: '))).toBe('Could not start the update')
    expect(ipcErrorText('x')).toBe('Could not start the update')
  })
})
