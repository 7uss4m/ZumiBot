import { afterEach, describe, expect, it } from 'vitest'
import { allowGate, startRig, type Rig } from './helpers'

const TOKEN = 'a'.repeat(43)
const shares = { page: async (t: string) => (t === TOKEN ? '<!doctype html><p>hi</p>' : null) }

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
})

describe('GET /share/<token>', () => {
  it('serves the page without a session, locked down', async () => {
    rig = await startRig({ gate: allowGate(false), shares })
    const res = await fetch(`${rig.base}/share/${TOKEN}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const csp = res.headers.get('content-security-policy')!
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain('sandbox')
    expect(csp).not.toContain('script-src')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('cache-control')).toBe('no-store, private')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await res.text()).toBe('<!doctype html><p>hi</p>')
  })

  it('answers the same 404 for an unknown or malformed token, never the sign-in page', async () => {
    rig = await startRig({ gate: allowGate(false), shares })
    for (const p of [`/share/${'b'.repeat(43)}`, '/share/short', '/share/', `/share/${TOKEN}/x`]) {
      const res = await fetch(`${rig.base}${p}`, { redirect: 'manual' })
      expect(res.status, p).toBe(404)
      expect(await res.text(), p).toBe('This link has expired or was revoked.\n')
    }
  })

  it('refuses writes', async () => {
    rig = await startRig({ gate: allowGate(false), shares })
    expect((await fetch(`${rig.base}/share/${TOKEN}`, { method: 'POST' })).status).toBe(405)
  })
})
