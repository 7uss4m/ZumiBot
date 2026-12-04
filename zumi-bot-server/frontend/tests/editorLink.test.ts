import { describe, expect, it } from 'vitest'
import { absolutePath, sshHostFor, targetFor, validSshHost, vscodeUrl } from '../src/state/editorLink'

describe('vscodeUrl', () => {
  it('opens a local path through vscode://file', () => {
    expect(vscodeUrl('/home/me/app/src/a.ts', { kind: 'local' })).toBe('vscode://file/home/me/app/src/a.ts')
  })
  it('adds a line when given a positive whole one', () => {
    expect(vscodeUrl('/a/b.ts', { kind: 'local' }, 12)).toBe('vscode://file/a/b.ts:12')
    expect(vscodeUrl('/a/b.ts', { kind: 'local' }, 0)).toBe('vscode://file/a/b.ts')
    expect(vscodeUrl('/a/b.ts', { kind: 'local' }, 1.5)).toBe('vscode://file/a/b.ts')
  })
  it('encodes each segment, so # ? and spaces stay in the path', () => {
    expect(vscodeUrl('/a b/c#1?.ts', { kind: 'local' })).toBe('vscode://file/a%20b/c%231%3F.ts')
  })
  it('keeps a Windows drive readable with forward slashes', () => {
    expect(vscodeUrl('C:\\Users\\me\\a.ts', { kind: 'local' })).toBe('vscode://file/C:/Users/me/a.ts')
  })
  it('opens a VPS path through Remote - SSH', () => {
    expect(vscodeUrl('/srv/app/a.ts', { kind: 'ssh', host: 'me@vps.example.com' }, 3)).toBe(
      'vscode://vscode-remote/ssh-remote+me@vps.example.com/srv/app/a.ts:3'
    )
  })
  it('refuses a relative path, a drive path on ssh, and a host that would break the URL', () => {
    expect(vscodeUrl('src/a.ts', { kind: 'local' })).toBeNull()
    expect(vscodeUrl('C:\\a.ts', { kind: 'ssh', host: 'vps' })).toBeNull()
    expect(vscodeUrl('/a.ts', { kind: 'ssh', host: 'vps/../x' })).toBeNull()
  })
})

describe('validSshHost', () => {
  it('takes aliases, names, addresses and user@', () => {
    for (const h of ['vps', 'my-vps', 'zumi.example.com', '10.0.0.2', 'root@vps']) expect(validSshHost(h)).toBe(true)
  })
  it('refuses spaces, ports, slashes and an empty name', () => {
    for (const h of ['', 'a b', 'vps:22', 'a/b', '@vps', 'a@b@c', '[::1]']) expect(validSshHost(h)).toBe(false)
  })
})

describe('sshHostFor', () => {
  it('prefers the saved host, trimmed', () => {
    expect(sshHostFor('  my-vps ', 'zumi.example.com')).toBe('my-vps')
  })
  it("falls back to the page's host name", () => {
    expect(sshHostFor('', 'zumi.example.com')).toBe('zumi.example.com')
  })
  it('gives null for a saved host that cannot be used, not the page host', () => {
    expect(sshHostFor('a b', 'zumi.example.com')).toBeNull()
  })
})

describe('targetFor', () => {
  it('is null until the mode is known', () => {
    expect(targetFor(null, '', 'x')).toBeNull()
  })
  it('is local for a local server, whatever the host', () => {
    expect(targetFor('local', 'vps', '127.0.0.1')).toEqual({ kind: 'local' })
  })
  it('is ssh for a VPS', () => {
    expect(targetFor('vps', '', 'zumi.example.com')).toEqual({ kind: 'ssh', host: 'zumi.example.com' })
  })
})

describe('absolutePath', () => {
  it('keeps an absolute path, tidied', () => {
    expect(absolutePath('/a/./b/../c.ts', null)).toBe('/a/c.ts')
  })
  it('resolves a relative path against the folder', () => {
    expect(absolutePath('src/a.ts', '/repo')).toBe('/repo/src/a.ts')
  })
  it('gives null for a relative path with no folder, a ~ path or nothing', () => {
    expect(absolutePath('src/a.ts', null)).toBeNull()
    expect(absolutePath('~/a.ts', '/repo')).toBeNull()
    expect(absolutePath('', '/repo')).toBeNull()
  })
})
