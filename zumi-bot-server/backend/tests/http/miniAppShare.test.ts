import { afterEach, describe, expect, it } from 'vitest'
import { MINIAPP_CHANNEL } from '@zumibot/shared/miniApps'
import { createShareHost, SHARE_REFUSED } from '@zumibot/shared/miniAppShareHost'
import { SHELL_HOST_SOURCE, docNonce } from '../../src/http/miniAppShare'
import { allowGate, startRig, type Rig } from './helpers'

const TOKEN = 'a'.repeat(43)
const PAUSED_DATA = 'd'.repeat(43)
const PAUSED_CODE = 'c'.repeat(43)
const NONCE = 'host-nonce-1'
const GONE = 'This link has expired or was revoked.\n'
const DOC = (extra = ''): string =>
  `<!doctype html><html><head><script>\n(function () { var CHANNEL = "x"; var NONCE = ${JSON.stringify(NONCE)}; })();\n</script></head><body>${extra}</body></html>`

let doc = DOC()
const src = {
  doc: async (t: string) => (t === TOKEN || t === PAUSED_DATA ? doc : null),
  known: (t: string) => t === TOKEN || t === PAUSED_DATA || t === PAUSED_CODE,
  title: (t: string) => (t === TOKEN || t === PAUSED_DATA ? 'My <app>' : null),
  data: async (t: string) => (t === TOKEN ? { value: { n: 1 }, updatedAt: 5 } : t === PAUSED_DATA ? { paused: true as const } : undefined)
}

let rig: Rig | null = null
afterEach(async () => {
  await rig?.close()
  rig = null
  doc = DOC()
})
const start = async (): Promise<Rig> => (rig = await startRig({ gate: allowGate(false), miniAppShares: src }))

describe('GET /share/app/<token>', () => {
  it('answers an unknown token with the exact 404', async () => {
    await start()
    const res = await fetch(`${rig!.base}/share/app/${'b'.repeat(43)}`, { redirect: 'manual' })
    expect(res.status).toBe(404)
    expect(await res.text()).toBe(GONE)
    expect(res.headers.get('cache-control')).toBe('no-store, private')
  })

  it('answers a malformed token and a paused-for-code link with the same 404', async () => {
    await start()
    for (const p of ['/share/app/bad', `/share/app/${PAUSED_CODE}`, `/share/app/${TOKEN}/x`]) {
      const res = await fetch(`${rig!.base}${p}`, { redirect: 'manual' })
      expect(res.status, p).toBe(404)
      expect(await res.text(), p).toBe(GONE)
    }
  })

  it('M3: a paused live link never counts toward the limiter, so a valid viewer on the same address still gets in', async () => {
    await start()
    for (let n = 0; n < 12; n++) {
      const res = await fetch(`${rig!.base}/share/app/${PAUSED_CODE}/data`, { redirect: 'manual' })
      expect(res.status).toBe(404)
      expect(await res.text()).toBe(GONE)
    }
    expect((await fetch(`${rig!.base}/share/app/${TOKEN}/data`)).status).toBe(200)
    expect((await fetch(`${rig!.base}/share/app/${PAUSED_CODE}`)).status).toBe(404)
    expect((await fetch(`${rig!.base}/share/app/${TOKEN}`)).status).toBe(200)
  })

  it('an unknown token still counts, and a locked address gets the 404 even for a good link', async () => {
    await start()
    for (let n = 0; n < 12; n++) await fetch(`${rig!.base}/share/app/${'b'.repeat(43)}/data`)
    const res = await fetch(`${rig!.base}/share/app/${TOKEN}/data`)
    expect(res.status).toBe(404)
  })

  it('refuses writes', async () => {
    await start()
    expect((await fetch(`${rig!.base}/share/app/${TOKEN}`, { method: 'POST' })).status).toBe(405)
    expect((await fetch(`${rig!.base}/share/app/${TOKEN}/data`, { method: 'PUT' })).status).toBe(405)
  })

  it('serves the shell with the exact CSP and no framing', async () => {
    await start()
    const res = await fetch(`${rig!.base}/share/app/${TOKEN}`)
    expect(res.status).toBe(200)
    const csp = res.headers.get('content-security-policy')!
    const m =
      /^default-src 'none'; script-src 'nonce-([A-Za-z0-9+/]{22}==)'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'$/.exec(
        csp
      )
    expect(m, csp).not.toBeNull()
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    expect(res.headers.get('referrer-policy')).toBe('no-referrer')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
    const body = await res.text()
    expect(body).toContain(`<script nonce="${m![1]}">`)
    expect(body).toContain('sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="/miniapp-frame"')
    expect(body).toContain(`"nonce":"${NONCE}"`)
  })

  it('Review Focus 2: a </script> in the document never breaks out of the embedded JSON', async () => {
    doc = DOC('</script><script>alert(1)</script>')
    await start()
    const body = await (await fetch(`${rig!.base}/share/app/${TOKEN}`)).text()
    expect(body).toContain('\\u003c/script>\\u003cscript>alert(1)\\u003c/script>')
    expect(body).not.toContain('</script><script>alert(1)')
    expect(body.match(/<script/g)).toHaveLength(2)
    expect(body).toContain('<script type="application/json" id="zumi-share">')
    expect(body).toContain('"title":"My \\u003capp>"')
  })

  it('never names an owner or an agent', async () => {
    await start()
    const body = await (await fetch(`${rig!.base}/share/app/${TOKEN}`)).text()
    expect(body).not.toMatch(/createdBy|owner":|agent":/)
  })

  it('locks an IP out after 10 bad tokens, even for a good one', async () => {
    await start()
    for (let i = 0; i < 10; i++) await fetch(`${rig!.base}/share/app/${String.fromCharCode(98 + (i % 20)).repeat(43)}`)
    const res = await fetch(`${rig!.base}/share/app/${TOKEN}`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe(GONE)
  })
})

describe('GET /share/app/<token>/data', () => {
  it('returns the feed as JSON', async () => {
    await start()
    const res = await fetch(`${rig!.base}/share/app/${TOKEN}/data`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(await res.json()).toEqual({ value: { n: 1 }, updatedAt: 5 })
  })

  it('returns {paused:true} for a data-paused link and 404 for an unknown or code-paused one', async () => {
    await start()
    expect(await (await fetch(`${rig!.base}/share/app/${PAUSED_DATA}/data`)).json()).toEqual({ paused: true })
    const res = await fetch(`${rig!.base}/share/app/${PAUSED_CODE}/data`)
    expect(res.status).toBe(404)
    expect(await res.text()).toBe(GONE)
  })
})

describe('shell host parity with createShareHost', () => {
  const make = (): { post: unknown[]; host: { onPortMessage(m: unknown): void; pushData(): void } }[] => {
    const feed = { value: 1, updatedAt: 2 }
    const mk = (kind: 'ref' | 'shell') => {
      const post: unknown[] = []
      const d = { channel: MINIAPP_CHANNEL, nonce: NONCE, post: (m: unknown) => post.push(m), data: () => feed }
      const host =
        kind === 'ref' ? createShareHost(d) : (new Function(`return (${SHELL_HOST_SOURCE})`)()(d) as ReturnType<typeof createShareHost>)
      return { post, host }
    }
    return [mk('ref'), mk('shell')]
  }

  it('refuses the same four methods and round-trips state the same way', () => {
    const [ref, shell] = make()
    const msgs: unknown[] = [
      ...['readFile', 'sendPrompt', 'runWorkflow', 'ask'].map((method, i) => ({
        channel: MINIAPP_CHANNEL,
        nonce: NONCE,
        id: `r${i}`,
        method,
        params: {}
      })),
      { channel: MINIAPP_CHANNEL, nonce: NONCE, id: 's1', method: 'state.set', params: { key: 'k', value: 7 } },
      { channel: MINIAPP_CHANNEL, nonce: NONCE, id: 's2', method: 'state.get', params: { key: 'k' } },
      { channel: MINIAPP_CHANNEL, nonce: NONCE, id: 's3', method: 'state.get', params: {} },
      { channel: MINIAPP_CHANNEL, nonce: NONCE, id: 'd1', method: 'data.get' },
      { channel: MINIAPP_CHANNEL, nonce: NONCE, id: 'u1', method: 'nope' },
      { channel: MINIAPP_CHANNEL, nonce: 'wrong', id: 'w1', method: 'data.get' },
      { channel: 'other', nonce: NONCE, id: 'w2', method: 'data.get' },
      { channel: MINIAPP_CHANNEL, nonce: NONCE, type: 'error', message: 'x' }
    ]
    for (const m of msgs) {
      ref.host.onPortMessage(m)
      shell.host.onPortMessage(m)
    }
    ref.host.pushData()
    shell.host.pushData()
    expect(shell.post).toEqual(ref.post)
    expect(ref.post.filter((p) => (p as { error?: string }).error === SHARE_REFUSED)).toHaveLength(4)
    expect(ref.post).toHaveLength(msgs.length - 3 + 1) // wrong channel, wrong nonce and error are dropped; pushData adds one
  })

  it('reads the nonce from the stored bridge script', () => {
    expect(docNonce(DOC())).toBe(NONCE)
    expect(docNonce('<p>none</p>')).toBeNull()
  })
})
