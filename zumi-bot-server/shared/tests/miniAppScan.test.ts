import { describe, expect, it } from 'vitest'
import { bridgeCalls, dataFingerprints, mask, maskSecrets, scanCode, scanData } from '../src/miniAppScan'

const SECRETS = [
  'sk-ant-api03-abcdefghijklmnop1234',
  'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
  'xoxb-1234567890-abcdefghij',
  'AKIAABCDEFGHIJKLMNOP',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk',
  '-----BEGIN PRIVATE KEY-----'
]

describe('scanCode', () => {
  it.each(SECRETS)('flags %s as high in code, with the match masked', (secret) => {
    const out = scanCode(`const k = "${secret}"`)
    const hit = out.find((i) => i.severity === 'high')
    expect(hit?.where).toBe('code')
    expect(hit?.source).toBe('scan')
    expect(out.every((i) => !i.detail.includes(secret))).toBe(true)
    expect(hit?.detail).toContain(mask(secret))
  })

  it('flags a hardcoded password', () => {
    const out = scanCode('const c = { password: "hunter2" }')
    expect(out.some((i) => i.severity === 'high' && !i.detail.includes('hunter2'))).toBe(true)
  })

  it('flags a long random value right after a key-like name', () => {
    const v = 'Zx9aB3kQ7mP2wL8vN5tR1yC4uE6iO0sD'
    const out = scanCode(`const apiKey = '${v}'`)
    expect(out.some((i) => i.severity === 'high')).toBe(true)
    expect(out.every((i) => !i.detail.includes(v))).toBe(true)
  })

  it.each(['http://10.0.0.5/x', 'fetch("http://192.168.1.4")', 'http://localhost:3000/api', 'read("/home/user/notes")'])(
    'flags internal address %s as medium',
    (code) => {
      expect(scanCode(code).some((i) => i.severity === 'medium' && i.where === 'code')).toBe(true)
    }
  )

  it('flags an email as medium without echoing it', () => {
    const out = scanCode('// ping alice@example.com')
    const hit = out.find((i) => i.severity === 'medium')
    expect(hit).toBeTruthy()
    expect(hit?.detail).not.toContain('alice@example.com')
  })

  it('is quiet on clean code', () => {
    expect(scanCode('const x = 1 + 2; document.title = "hi"')).toEqual([])
  })

  it.each(['readFile', 'ask', 'sendPrompt', 'runWorkflow'])('notes zumi.%s as low', (call) => {
    const out = scanCode(`zumi.${call}("x")`)
    expect(out.some((i) => i.severity === 'low' && i.title === `Uses zumi.${call}, which is off in a shared app`)).toBe(true)
  })
})

describe('scanData', () => {
  it('flags an email in data as medium', () => {
    const out = scanData({ users: [{ email: 'a@b.co' }] })
    expect(out.some((i) => i.severity === 'medium' && i.where === 'data')).toBe(true)
  })
  it('flags a token in data as high', () => {
    const t = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const out = scanData({ token: t })
    expect(out.some((i) => i.severity === 'high' && i.where === 'data')).toBe(true)
    expect(out.every((i) => !i.detail.includes(t))).toBe(true)
  })
  it('is quiet on plain data', () => {
    expect(scanData({ n: 1, list: ['a', 'b'] })).toEqual([])
  })
})

describe('bridgeCalls', () => {
  it('lists calls in order of first use, once each', () => {
    expect(bridgeCalls('zumi.readFile("x"); zumi.ask("q"); zumi.readFile("y")')).toEqual(['readFile', 'ask'])
  })
  it('finds data and state too', () => {
    expect(bridgeCalls('zumi.data.get(); zumi.state.set()')).toEqual(['data', 'state'])
  })
})

describe('mask and fingerprints', () => {
  it('keeps four characters', () => {
    expect(mask('sk-ant-123456')).toBe('sk-a…')
    expect(mask('ab')).toBe('…')
  })
  it('gives stable keys per data finding', () => {
    const a = scanData({ e: 'a@b.co' })
    expect(dataFingerprints(a)).toEqual(dataFingerprints(scanData({ e: 'a@b.co' })))
    expect(dataFingerprints(a)).not.toEqual(dataFingerprints(scanData({ e: 'z@y.co' })))
    expect(dataFingerprints(a).join()).not.toContain('a@b.co')
  })
})

describe('scan cost and fingerprints', () => {
  it.each(['a', 'a.', 'password'])('scans 200 KiB of %j quickly', (unit) => {
    const big = unit.repeat(Math.ceil(204_800 / unit.length))
    for (const f of [() => scanCode(big), () => scanData({ v: big })]) {
      const t = Date.now()
      f()
      expect(Date.now() - t).toBeLessThan(500)
    }
  })
  it('tells two tokens with the same prefix apart without storing them', () => {
    const a = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const b = 'ghp_abcdefghijklmnopqrstuvwxyz012345678X'
    const fa = dataFingerprints(scanData({ t: a }))
    const fb = dataFingerprints(scanData({ t: b }))
    expect(fa).not.toEqual(fb)
    expect(dataFingerprints(scanData({ t: a, u: b }))).toHaveLength(2)
    expect(fa.join()).not.toContain(a)
    const i = scanData({ t: a })[0]
    expect(`${i.title}${i.detail}${i.fix}`).not.toContain(a)
  })
  it('tells two emails with the same prefix apart', () => {
    expect(dataFingerprints(scanData({ a: 'john.a@x.co', b: 'john.b@x.co' }))).toHaveLength(2)
  })
  it('I1: a secret past the node budget is flagged high, not skipped', () => {
    const gh = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const found = scanData([...Array.from({ length: 25_000 }, (_, n) => n), { api_key: gh }])
    expect(found.some((x) => x.severity === 'high' && x.title === 'Data too large or deep to scan' && x.where === 'data')).toBe(true)
    expect(found.some((x) => x.title === 'GitHub token')).toBe(true)
  })
  it('I1: nesting deeper than 40 is flagged high with a stable fingerprint', () => {
    let v: unknown = { api_key: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' }
    for (let n = 0; n < 50; n++) v = { a: v }
    const found = scanData(v).filter((x) => x.title === 'Data too large or deep to scan')
    expect(found).toHaveLength(1)
    expect(found[0].severity).toBe('high')
    expect(dataFingerprints(found)).toEqual(dataFingerprints(scanData(v).filter((x) => x.title === found[0].title)))
  })
  it('does not flag data inside the limits', () => {
    expect(scanData({ a: [1, 2, 3] }).some((x) => x.title === 'Data too large or deep to scan')).toBe(false)
  })
  it('M7: maskSecrets masks a quoted secret', () => {
    const gh = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'
    const out = maskSecrets(`The token ${gh} is exposed`)
    expect(out).not.toContain(gh)
    expect(out).toContain('ghp_…')
  })
})
