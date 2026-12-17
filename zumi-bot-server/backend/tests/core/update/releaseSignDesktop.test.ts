import { afterEach, describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { desktopSignedText, dockerBundleSignedText, releaseSignedText } from '@zumibot/shared/update'

const SCRIPT = resolve(__dirname, '../../../../deploy/release-sign.mjs')
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

const key = generateKeyPairSync('ed25519')
const PEM = key.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
const PUB = key.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64')

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'release-sign-'))
  dirs.push(d)
  return d
}

const run = (args: string[], env: Record<string, string | undefined>) =>
  spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, ...args], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8'
  })
const testEnv = { NODE_ENV: 'test', RELEASE_SIGNING_KEY: PEM, RELEASE_SIGN_TEST_PUBLIC_KEY: PUB }
const sigOk = (file: string, text: string): boolean =>
  verify(null, Buffer.from(text), key.publicKey, Buffer.from(readFileSync(file, 'utf8').trim(), 'base64'))

describe('release-sign.mjs desktop mode', () => {
  it('signs the checksum list over desktopSignedText and writes base64 plus a newline', () => {
    const dir = temp()
    const sums = `${'ab'.repeat(32)}  ZumiBot-1.0.0.deb\n`
    writeFileSync(join(dir, 'SHA256SUMS-desktop'), sums)
    const r = run(['1.2.3', dir, 'desktop'], testEnv)
    expect(r.status, r.stderr).toBe(0)
    const raw = readFileSync(join(dir, 'SHA256SUMS-desktop.sig'), 'utf8')
    expect(raw).toMatch(/^[A-Za-z0-9+/]+=*\n$/)
    expect(sigOk(join(dir, 'SHA256SUMS-desktop.sig'), desktopSignedText('1.2.3', sha(sums)))).toBe(true)
    expect(r.stdout + r.stderr).not.toContain('PRIVATE KEY')
    expect(r.stdout + r.stderr).not.toContain(PEM.split('\n')[1]!)
  })

  it('exits 1 when SHA256SUMS-desktop is missing', () => {
    const dir = temp()
    const r = run(['1.2.3', dir, 'desktop'], testEnv)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('release-sign: SHA256SUMS-desktop is missing')
    expect(existsSync(join(dir, 'SHA256SUMS-desktop.sig'))).toBe(false)
  })

  it('ignores the test public key outside NODE_ENV=test: a foreign key still dies on the pinned mismatch', () => {
    for (const nodeEnv of [undefined, 'production']) {
      const dir = temp()
      writeFileSync(join(dir, 'SHA256SUMS-desktop'), 'x\n')
      const r = run(['1.2.3', dir, 'desktop'], { ...testEnv, NODE_ENV: nodeEnv })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('RELEASE_SIGNING_KEY does not match RELEASE_PUBLIC_KEY')
      expect(existsSync(join(dir, 'SHA256SUMS-desktop.sig'))).toBe(false)
      expect(r.stdout + r.stderr).not.toContain(PEM.split('\n')[1]!)
    }
  })

  it('refuses any third argument but desktop, with usage', () => {
    const dir = temp()
    writeFileSync(join(dir, 'SHA256SUMS-desktop'), 'x\n')
    const r = run(['1.2.3', dir, 'server'], testEnv)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('usage: release-sign.mjs')
    expect(existsSync(join(dir, 'SHA256SUMS-desktop.sig'))).toBe(false)
  })

  it('keeps the two-argument call signing the server tarball and the bundle', () => {
    const dir = temp()
    const tar = Buffer.from('tarball')
    const bundle = Buffer.from('bundle')
    writeFileSync(join(dir, 'zumibot-server.tar.gz'), tar)
    writeFileSync(join(dir, 'zumibot-docker.tar.gz'), bundle)
    writeFileSync(join(dir, 'SHA256SUMS'), `${sha(tar)}  zumibot-server.tar.gz\n${sha(bundle)}  zumibot-docker.tar.gz\n`)
    const r = run(['1.2.3', dir], testEnv)
    expect(r.status, r.stderr).toBe(0)
    expect(sigOk(join(dir, 'zumibot-server.tar.gz.sig'), releaseSignedText('1.2.3', sha(tar)))).toBe(true)
    expect(sigOk(join(dir, 'zumibot-docker.tar.gz.sig'), dockerBundleSignedText('1.2.3', sha(bundle)))).toBe(true)
  })
})
