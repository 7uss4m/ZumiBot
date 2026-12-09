import { afterEach, describe, expect, it } from 'vitest'
import { MINIAPP_FRAME_PATH } from '@zumibot/shared/miniApps'
import { MINIAPP_FRAME_CSP } from '../../src/http/miniAppFrame'
import { allowGate, startRig, type Rig } from './helpers'

let rig: Rig
afterEach(async () => {
  await rig?.close()
  rig = undefined as never
})

describe('mini-app frame page', () => {
  it('is served without a session, under its own sandbox CSP instead of the app page CSP', async () => {
    rig = await startRig({ gate: allowGate(false) })
    const res = await fetch(rig.base + MINIAPP_FRAME_PATH, { redirect: 'manual' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/^text\/html/)
    // A srcdoc frame inherits the app page's `script-src 'self'`, which blocks every inline script: the reason for this page.
    expect(res.headers.get('content-security-policy')).toBe(MINIAPP_FRAME_CSP)
    expect(MINIAPP_FRAME_CSP).toContain("script-src 'unsafe-inline'")
    expect(MINIAPP_FRAME_CSP).toContain("connect-src 'none'")
    expect(MINIAPP_FRAME_CSP).toContain("frame-ancestors 'self'")
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
    const body = await res.text()
    expect(body).toContain('zumi:frame-ready')
    expect(body).toContain('e.source !== window.parent')
  })

  it('answers HEAD and refuses other methods', async () => {
    rig = await startRig()
    expect((await fetch(rig.base + MINIAPP_FRAME_PATH, { method: 'HEAD' })).status).toBe(200)
    expect((await fetch(rig.base + MINIAPP_FRAME_PATH, { method: 'POST', body: 'x' })).status).toBe(405)
  })
})
