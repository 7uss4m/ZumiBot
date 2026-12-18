import { describe, expect, it } from 'vitest'
import { DESKTOP_DOWNLOAD_URL, pickInstaller } from '../src/desktopUpdate'

const h = (c: string): string => c.repeat(64)
const sums = `${h('b')}  ZumiBot_1.2.3_amd64.deb\n${h('c')}  ZumiBot_1.2.3_x86_64.AppImage\n${h('d')}  ZumiBot-Setup-1.2.3-x64.exe\n`

describe('pickInstaller', () => {
  it('picks by kind and arch', () => {
    expect(pickInstaller(sums, '1.2.3', 'deb', 'x64')).toEqual({ file: 'ZumiBot_1.2.3_amd64.deb', sha256: h('b') })
    expect(pickInstaller(sums, '1.2.3', 'appimage', 'x64')?.file).toBe('ZumiBot_1.2.3_x86_64.AppImage')
    expect(pickInstaller(sums, '1.2.3', 'nsis', 'x64')?.file).toBe('ZumiBot-Setup-1.2.3-x64.exe')
    expect(pickInstaller(sums, '1.2.3', 'deb', 'arm64')).toBeNull()
    expect(pickInstaller(sums, '1.2.4', 'deb', 'x64')).toBeNull()
    expect(pickInstaller(sums, '1.2.3', 'manual', 'x64')).toBeNull()
  })
  it('names the arm64 files', () => {
    const s = `${h('e')}  ZumiBot_1.2.3_arm64.deb\n${h('f')}  ZumiBot_1.2.3_arm64.AppImage\n`
    expect(pickInstaller(s, '1.2.3', 'deb', 'arm64')?.file).toBe('ZumiBot_1.2.3_arm64.deb')
    expect(pickInstaller(s, '1.2.3', 'appimage', 'arm64')?.file).toBe('ZumiBot_1.2.3_arm64.AppImage')
    expect(pickInstaller(s, '1.2.3', 'nsis', 'arm64')).toBeNull()
  })
  it('handles binary-mode lines, CRLF and uppercase hex', () => {
    const s = `${'AB'.repeat(32)} *ZumiBot_1.2.3_amd64.deb\r\n`
    expect(pickInstaller(s, '1.2.3', 'deb', 'x64')).toEqual({ file: 'ZumiBot_1.2.3_amd64.deb', sha256: 'ab'.repeat(32) })
  })
  it('does not match a name that merely contains the file name', () => {
    expect(pickInstaller(`${h('b')}  evil_ZumiBot_1.2.3_amd64.deb\n`, '1.2.3', 'deb', 'x64')).toBeNull()
    expect(pickInstaller(`${h('b')}  ZumiBot_1.2.3_amd64.deb.sig\n`, '1.2.3', 'deb', 'x64')).toBeNull()
  })
  it('exports the download page', () => {
    expect(DESKTOP_DOWNLOAD_URL).toBe('https://zumibot.run/#download')
  })
})
