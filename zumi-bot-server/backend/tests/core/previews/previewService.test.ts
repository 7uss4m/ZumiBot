import { createPreviewsHandlers } from '../../../src/rpc/handlers/previewsHandlers'
import { describe, expect, it, vi } from 'vitest'
import type { ProcessInfo } from '@zumibot/shared/processes'
import { parsePreviewHost, type PreviewHostConfig } from '@zumibot/shared/preview'
import { PreviewService, type PreviewDeps } from '../../../src/core/previews/previewService'
import type { FoundPort } from '../../../src/core/previews/portScan'

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function setup(over: Partial<PreviewDeps> = {}) {
  let t = 1_000_000
  let ctr = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let tid = 0
  let ports: FoundPort[] = []
  let until: number | null = t + 10 * 3600_000
  let session = true
  const sessionsChecked: string[] = []
  const scan = vi.fn(async (_pgid: number, _ex: ReadonlySet<number>) => ports)
  const push = vi.fn()
  const audit = vi.fn()
  const clearTimer = vi.fn((h: unknown) => void timers.delete(h as number))
  const deps: PreviewDeps = {
    mode: 'subdomain',
    domain: 'preview.example.com',
    slots: [],
    origin: 'https://zumibot.example.com',
    scan,
    pgidOf: () => 4242,
    untilOf: () => until,
    ownPort: 4317,
    sessionValid: async (k) => {
      sessionsChecked.push(k)
      return session
    },
    push,
    audit,
    now: () => t,
    random: (n) => Buffer.alloc(n, ++ctr % 251),
    setTimer: (fn, ms) => {
      timers.set(++tid, { at: t + ms, fn })
      return tid
    },
    clearTimer,
    ...over
  }
  const svc = new PreviewService(deps)
  const cfg = (): PreviewHostConfig => ({
    domain: deps.mode === 'subdomain' ? deps.domain : null,
    slots: deps.mode === 'port' ? deps.slots : [],
    originHost: 'zumibot.example.com',
    originPort: null
  })
  const host = (h: string) => parsePreviewHost(h, cfg())
  /** Fire the next due timer after moving the clock by ms. */
  const advance = async (ms: number): Promise<void> => {
    t += ms
    for (const [id, tm] of [...timers]) {
      if (tm.at <= t) {
        timers.delete(id)
        tm.fn()
      }
    }
    await flush()
  }
  const proc = (over: Partial<ProcessInfo> = {}): ProcessInfo =>
    ({ id: 'p1', chatId: 'c1', state: 'running', restarts: 0, startedAt: 1, until: 0, ...over }) as ProcessInfo
  return {
    svc,
    deps,
    sessionsChecked,
    scan,
    push,
    audit,
    timers,
    host,
    advance,
    proc,
    clearTimer,
    setPorts: (p: FoundPort[]) => (ports = p),
    setUntil: (u: number | null) => (until = u),
    setSession: (v: boolean) => (session = v),
    clock: () => t
  }
}
const lo = (port: number): FoundPort => ({ port, address: '127.0.0.1' })

describe('scan schedule', () => {
  it('scans every 1 s for 60 s, then every 10 s, and stops at exit', async () => {
    const s = setup()
    s.svc.processChanged(s.proc())
    await flush()
    expect(s.scan).toHaveBeenCalledTimes(1)
    await s.advance(1000)
    expect(s.scan).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 59; i++) await s.advance(1000)
    const at60 = s.scan.mock.calls.length
    await s.advance(5000)
    expect(s.scan).toHaveBeenCalledTimes(at60)
    await s.advance(5000)
    expect(s.scan).toHaveBeenCalledTimes(at60 + 1)
    s.svc.processChanged(s.proc({ state: 'exited' }))
    expect(s.timers.size).toBe(0)
    await s.advance(60_000)
    expect(s.scan).toHaveBeenCalledTimes(at60 + 1)
  })

  it('does not overlap scans', async () => {
    const s = setup()
    let release!: () => void
    s.scan.mockImplementation(() => new Promise<FoundPort[]>((r) => (release = () => r([]))))
    s.svc.processChanged(s.proc())
    await s.advance(1000)
    await s.advance(1000)
    expect(s.scan).toHaveBeenCalledTimes(1)
    release()
    await flush()
    await s.advance(1000)
    expect(s.scan.mock.calls.length).toBeGreaterThan(1)
  })

  it('shutdown clears timers', async () => {
    const s = setup()
    s.svc.processChanged(s.proc())
    s.svc.shutdown()
    expect(s.timers.size).toBe(0)
  })
})

describe('detection', () => {
  it('first port is main, a 4th is ignored, ownPort and other previews are excluded', async () => {
    const s = setup()
    s.setPorts([lo(3000), lo(3001), lo(3002), lo(3003)])
    s.svc.processChanged(s.proc())
    await flush()
    expect(s.scan.mock.calls[0][1].has(4317)).toBe(true)
    const v = s.svc.list('c1')
    expect(v.map((x) => x.port)).toEqual([3000, 3001, 3002])
    expect(v.map((x) => x.main)).toEqual([true, false, false])
    s.svc.processChanged(s.proc({ id: 'p2', chatId: 'c2' }))
    await flush()
    const ex = s.scan.mock.calls.at(-1)?.[1] as ReadonlySet<number>
    expect([3000, 3001, 3002].every((p) => ex.has(p))).toBe(true)
  })

  it('keeps first-seen order: a later lower port never takes main', async () => {
    const s = setup()
    s.setPorts([lo(5000)])
    s.svc.processChanged(s.proc())
    await flush()
    s.setPorts([lo(3000), lo(5000)])
    await s.advance(1000)
    const v = s.svc.list('c1')
    expect(v.find((x) => x.main)?.port).toBe(5000)
    expect(v).toHaveLength(2)
  })

  it('marks a vanished port down', async () => {
    const s = setup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    s.setPorts([])
    await s.advance(1000)
    expect(s.svc.list('c1')[0].state).toBe('down')
  })
})

describe('restart', () => {
  it('follows the new port and keeps label and link expiry', async () => {
    const s = setup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const id = s.svc.list('c1')[0].id
    const pub = await s.svc.makePublic(id, '1h', null)
    const label = pub.url.split('/')[2].split('.')[0]
    const before = s.svc.list('c1')[0].publicLinks[0].expiresAt
    const pvLabel = s.svc.byHost(s.host(`${label}.preview.example.com`))?.preview.label
    s.setPorts([lo(3500)])
    s.svc.processChanged(s.proc({ restarts: 1, startedAt: 5 }))
    await flush()
    expect(s.svc.target(id)).toEqual({ port: 3500, address: '127.0.0.1' })
    const v = s.svc.list('c1')
    expect(v).toHaveLength(1)
    expect(v[0].publicLinks[0].expiresAt).toBe(before)
    expect(s.svc.byHost(s.host(`${pvLabel}.preview.example.com`))?.preview.id).toBe(id)
  })
})

describe('target gating and restart races', () => {
  it('target is null once a preview is down', async () => {
    const s = setup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const id = s.svc.list('c1')[0].id
    expect(s.svc.target(id)).not.toBeNull()
    s.setPorts([])
    await s.advance(1000)
    expect(s.svc.target(id)).toBeNull()
  })

  it('target is null right after a Restart until the new group is scanned', async () => {
    const s = setup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const id = s.svc.list('c1')[0].id
    let release!: (f: FoundPort[]) => void
    s.scan.mockImplementation(() => new Promise<FoundPort[]>((r) => (release = r)))
    s.svc.processChanged(s.proc({ restarts: 1 }))
    expect(s.svc.target(id)).toBeNull()
    release([lo(3500)])
    await flush()
    expect(s.svc.target(id)).toEqual({ port: 3500, address: '127.0.0.1' })
  })

  it('previews go down when pgidOf is null', async () => {
    let pg: number | null = 4242
    const s = setup({ pgidOf: () => pg })
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    pg = null
    await s.advance(1000)
    const v = s.svc.list('c1')[0]
    expect(v.state).toBe('down')
    expect(s.svc.target(v.id)).toBeNull()
  })

  it('a Restart mid-scan discards the old result and rescans', async () => {
    const s = setup()
    const waiting: Array<(f: FoundPort[]) => void> = []
    s.scan.mockImplementation(() => new Promise<FoundPort[]>((r) => waiting.push(r)))
    s.svc.processChanged(s.proc())
    await flush()
    s.svc.processChanged(s.proc({ restarts: 1 }))
    expect(waiting).toHaveLength(1)
    waiting[0]([lo(3000)]) // old group's result
    await flush()
    expect(s.svc.list('c1')).toEqual([])
    expect(waiting).toHaveLength(2)
    waiting[1]([lo(3500)])
    await flush()
    expect(s.svc.list('c1').map((x) => x.port)).toEqual([3500])
  })
})

describe('makePublic order', () => {
  it('validates before hashing the password', async () => {
    const s = setup()
    s.setPorts([lo(3000), lo(3001)])
    s.svc.processChanged(s.proc())
    await flush()
    const second = s.svc.list('c1')[1]
    // A rejection without ever hashing: resolves in microtasks, well under a scrypt run.
    const t0 = performance.now()
    await expect(s.svc.makePublic(second.id, '1h', 'pw-pw-pw-pw-pw-pw')).rejects.toThrow()
    expect(performance.now() - t0).toBeLessThan(20)
  })
})

describe('process exit', () => {
  it('drops access and pushes', async () => {
    const s = setup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const pv = s.svc.list('c1')[0]
    const code = s.svc.enterCode(pv.id, true, 'k')
    const cookie = s.svc.redeemCode(pv.id, code) as string
    const label = (s as unknown as { svc: { previews: Map<string, { label: string }> } }).svc['previews'].get(pv.id)?.label
    const h = s.host(`${label}.preview.example.com`)
    expect(await s.svc.checkCookie(h, cookie)).toBe(true)
    expect(s.svc.tlsAsk(`${label}.preview.example.com`)).toBe(true)
    s.push.mockClear()
    s.svc.processChanged(s.proc({ state: 'exited' }))
    expect(s.svc.byHost(h)).toBeNull()
    expect(await s.svc.checkCookie(h, cookie)).toBe(false)
    expect(s.svc.tlsAsk(`${label}.preview.example.com`)).toBe(false)
    expect(s.push).toHaveBeenCalledWith('c1')
    expect(s.svc.list('c1')).toEqual([])
  })
})

async function withPreview(s: ReturnType<typeof setup>) {
  s.setPorts([lo(3000)])
  s.svc.processChanged(s.proc())
  await flush()
  const pv = s.svc.list('c1')[0]
  const label = (s.svc as unknown as { previews: Map<string, { label: string }> })['previews'].get(pv.id)?.label as string
  return { pv, label, h: s.host(`${label}.preview.example.com`) }
}

describe('private access', () => {
  it('codes are single use and last 60 s', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    const c1 = s.svc.enterCode(pv.id, true, 'k')
    expect(c1).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(s.svc.redeemCode(pv.id, c1)).not.toBeNull()
    expect(s.svc.redeemCode(pv.id, c1)).toBeNull()
    const c2 = s.svc.enterCode(pv.id, true, 'k')
    await s.advance(60_001)
    expect(s.svc.redeemCode(pv.id, c2)).toBeNull()
    expect(() => s.svc.enterCode(pv.id, false, 'k')).toThrow()
  })

  it('a code does not work for another preview', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    const c = s.svc.enterCode(pv.id, true, 'k')
    expect(s.svc.redeemCode('pv_other', c)).toBeNull()
  })

  it('cookie needs a valid session and the right host', async () => {
    const s = setup()
    const { pv, h } = await withPreview(s)
    const cookie = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'k')) as string
    expect(await s.svc.checkCookie(h, cookie)).toBe(true)
    expect(await s.svc.checkCookie(s.host('aaaaaaaaaaaaaaaaaaaaaaaaaa.preview.example.com'), cookie)).toBe(false)
    expect(await s.svc.checkCookie(h, 'nope')).toBe(false)
    s.setSession(false)
    expect(await s.svc.checkCookie(h, cookie)).toBe(false)
  })

  it('a redeemed cookie is bound to the session given at enterCode', async () => {
    const s = setup()
    const { pv, h } = await withPreview(s)
    const cookie = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'sess-1')) as string
    expect(await s.svc.checkCookie(h, cookie)).toBe(true)
    expect(s.sessionsChecked).toEqual(['sess-1'])
    s.svc.sessionEnded('sess-1')
    expect(await s.svc.checkCookie(h, cookie)).toBe(false)
  })

  it('sessionEnded drops matching entries', async () => {
    const s = setup()
    const { pv, h } = await withPreview(s)
    const a = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'a')) as string
    const b = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'b')) as string
    s.svc.sessionEnded('a')
    expect(await s.svc.checkCookie(h, a)).toBe(false)
    expect(await s.svc.checkCookie(h, b)).toBe(true)
    s.svc.sessionEnded('all')
    expect(await s.svc.checkCookie(h, b)).toBe(false)
  })

  it('cookie expires after 12 h', async () => {
    const s = setup()
    const { pv, h } = await withPreview(s)
    const c = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'k')) as string
    await s.advance(12 * 3600_000 + 1)
    expect(await s.svc.checkCookie(h, c)).toBe(false)
  })
})

describe('makePublic and openPublic', () => {
  it.each([
    { mode: 'port' as const, origin: 'http://127.0.0.1:4317', expected: /^http:\/\/127\.0\.0\.1:9101\/__zumi\/open\/[A-Za-z0-9_-]+$/ },
    { mode: 'port' as const, origin: 'https://127.0.0.1:4317', expected: /^https:\/\/127\.0\.0\.1:9101\/__zumi\/open\/[A-Za-z0-9_-]+$/ },
    {
      mode: 'subdomain' as const,
      origin: 'http://127.0.0.1:4317',
      expected: /^https:\/\/[a-z2-7]+\.preview\.example\.com\/__zumi\/open\/[A-Za-z0-9_-]+$/
    }
  ])('uses the public origin protocol for $mode with $origin', async ({ mode, origin, expected }) => {
    const s = setup({ mode, origin, slots: [9100, 9101] })
    const { pv } = await withPreview(s)
    const { url } = await s.svc.makePublic(pv.id, '1h', null)
    expect(url).toMatch(expected)
  })

  const tokenOf = (url: string): string => url.split('/__zumi/open/')[1]
  const hostOf = (url: string): string => new URL(url).host

  it('refuses a non-main preview', async () => {
    const s = setup()
    s.setPorts([lo(3000), lo(3001)])
    s.svc.processChanged(s.proc())
    await flush()
    const second = s.svc.list('c1')[1]
    await expect(s.svc.makePublic(second.id, '1h', null)).rejects.toThrow()
  })

  it('refuses a 6th live link', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    for (let i = 0; i < 5; i++) await s.svc.makePublic(pv.id, '1h', null)
    await expect(s.svc.makePublic(pv.id, '1h', null)).rejects.toThrow()
  })

  it('caps the expiry at the process end', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    s.setUntil(s.clock() + 3600_000)
    await s.svc.makePublic(pv.id, '4h', null)
    expect(s.svc.list('c1')[0].publicLinks[0].expiresAt).toBe(s.clock() + 3600_000)
  })

  it('checks token and password, then revoke and expiry', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    const { url } = await s.svc.makePublic(pv.id, '1h', 'hunter2hunter2')
    expect(url).toMatch(/^https:\/\/[a-z2-7]{26}\.preview\.example\.com\/__zumi\/open\/[A-Za-z0-9_-]{43}$/)
    const h = s.host(hostOf(url))
    const tok = tokenOf(url)
    expect(await s.svc.openPublic(h, 'x'.repeat(43), null)).toBe('bad')
    expect(await s.svc.openPublic(h, tok, null)).toBe('password')
    expect(await s.svc.openPublic(h, tok, 'wrong')).toBe('bad')
    expect(await s.svc.openPublic(h, tok, 'hunter2hunter2')).toBe('ok')

    const linkId = s.svc.byHost(h)?.link?.id as string
    const cookie = s.svc.cookieForLink(linkId)
    expect(await s.svc.checkCookie(h, cookie)).toBe(true)
    s.svc.revoke(pv.id, linkId)
    expect(await s.svc.openPublic(h, tok, 'hunter2hunter2')).toBe('bad')
    expect(await s.svc.checkCookie(h, cookie)).toBe(false)
    expect(s.svc.tlsAsk(hostOf(url))).toBe(false)
    expect(s.audit).toHaveBeenCalledWith({ kind: 'preview-revoke', chatId: 'c1', previewId: pv.id })

    const two = await s.svc.makePublic(pv.id, '1h', null)
    const h2 = s.host(hostOf(two.url))
    expect(await s.svc.openPublic(h2, tokenOf(two.url), null)).toBe('ok')
    await s.advance(3600_001)
    expect(await s.svc.openPublic(h2, tokenOf(two.url), null)).toBe('bad')
  })

  it('a public cookie does not work on the private host', async () => {
    const s = setup()
    const { pv, h } = await withPreview(s)
    const { url } = await s.svc.makePublic(pv.id, '1h', null)
    const linkId = s.svc.byHost(s.host(hostOf(url)))?.link?.id as string
    expect(await s.svc.checkCookie(h, s.svc.cookieForLink(linkId))).toBe(false)
  })

  it('audits ids only', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    const handlers = createPreviewsHandlers({ service: s.svc, chat: async () => ({}), previewChat: (id) => s.svc.chatOf(id) })
    const { url } = (await handlers['previews:makePublic'](
      { id: 'conn', sessionKey: 'secret-session' },
      { id: pv.id, ttl: '1h', password: 'pw-pw-pw-pw-pw-pw', ack: true }
    )) as { url: string }
    s.svc.noteLockout(pv.id)
    const blob = JSON.stringify(s.audit.mock.calls)
    expect(blob).not.toContain(tokenOf(url))
    expect(blob).not.toContain('pw-pw')
    expect(blob).not.toContain('secret-session')
    expect(s.audit).toHaveBeenCalledWith({ kind: 'preview-public', chatId: 'c1', previewId: pv.id })
    expect(s.audit).toHaveBeenCalledWith({ kind: 'preview-lockout', chatId: 'c1', previewId: pv.id })
  })
})

describe('port mode', () => {
  const portSetup = () => setup({ mode: 'port', domain: null, slots: [9100, 9101] })

  it('fills slots, then url is null, and a reused slot clears site data once', async () => {
    const s = portSetup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const pv = s.svc.list('c1')[0]
    expect(pv.url).toBe(`https://zumibot.example.com/preview/${pv.id}`)
    expect(s.svc.listStatus('other')).toEqual({
      mode: 'port',
      publicVia: 'proxy',
      tunnelAvailable: false,
      slotsInUse: 1,
      slotsFree: true,
      previews: []
    })
    const { url } = await s.svc.makePublic(pv.id, '1h', null)
    expect(s.svc.listStatus('other')).toEqual({
      mode: 'port',
      publicVia: 'proxy',
      tunnelAvailable: false,
      slotsInUse: 2,
      slotsFree: false,
      previews: []
    })
    expect(url).toMatch(/^https:\/\/zumibot\.example\.com:910[01]\/__zumi\/open\//)

    s.setPorts([lo(4000)])
    s.svc.processChanged(s.proc({ id: 'p2', chatId: 'c2' }))
    await flush()
    expect(s.svc.list('c2')[0].url).toBeNull()

    // Revoking frees the link's slot; the waiting preview takes it, and it is a reused one.
    const linkId = s.svc.list('c1')[0].publicLinks[0].id
    s.svc.revoke(pv.id, linkId)
    const v2 = s.svc.list('c2')[0]
    expect(v2.url).not.toBeNull()
    const slot = Number(new URL(url).port)
    const held = s.svc.byHost(
      parsePreviewHost(`zumibot.example.com:${slot}`, {
        domain: null,
        slots: [9100, 9101],
        originHost: 'zumibot.example.com',
        originPort: null
      })
    )
    expect(held?.preview.id).toBe(v2.id)
    expect(s.svc.takeClearSiteData(held!.preview)).toBe(true)
    expect(s.svc.takeClearSiteData(held!.preview)).toBe(false)
  })

  it('a first-use slot does not clear site data and the full text is available', async () => {
    const s = portSetup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const pv = s.svc.list('c1')[0]
    const hit = s.svc.byHost({ kind: 'slot', slot: 9100 }) ?? s.svc.byHost({ kind: 'slot', slot: 9101 })
    expect(hit && s.svc.takeClearSiteData(hit.preview)).toBe(false)
    await s.svc.makePublic(pv.id, '1h', null)
    await expect(s.svc.makePublic(pv.id, '1h', null)).rejects.toThrow('No preview slot free (2 in use)')
  })

  it('picks the least recently used free slot', async () => {
    const s = portSetup()
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc()) // takes 9100
    await flush()
    const pv = s.svc.list('c1')[0]
    const a = await s.svc.makePublic(pv.id, '1h', null) // 9101
    const linkId = s.svc.list('c1')[0].publicLinks[0].id
    s.svc.revoke(pv.id, linkId)
    const b = await s.svc.makePublic(pv.id, '1h', null)
    expect(new URL(a.url).port).toBe('9101')
    expect(new URL(b.url).port).toBe('9101') // only free one
  })
})

describe('direct and off modes', () => {
  it('direct gives the loopback url, off gives none', async () => {
    const d = setup({ mode: 'direct', domain: null })
    d.setPorts([{ port: 3000, address: '::1' }])
    d.svc.processChanged(d.proc())
    await flush()
    expect(d.svc.list('c1')[0].url).toBe('http://[::1]:3000')
    const o = setup({ mode: 'off', domain: null })
    o.setPorts([lo(3000)])
    o.svc.processChanged(o.proc())
    await flush()
    expect(o.svc.list('c1')[0].url).toBeNull()
  })
})

describe('secrets', () => {
  it('list() holds no token, code or hash', async () => {
    const s = setup()
    const { pv } = await withPreview(s)
    const handlers = createPreviewsHandlers({ service: s.svc, chat: async () => ({}), previewChat: (id) => s.svc.chatOf(id) })
    const { url } = (await handlers['previews:makePublic'](
      { id: 'conn', sessionKey: 'secret-session' },
      { id: pv.id, ttl: '1h', password: 'pw-pw-pw-pw-pw-pw', ack: true }
    )) as { url: string }
    const code = s.svc.enterCode(pv.id, true, 'k')
    const cookie = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'k')) as string
    const blob = JSON.stringify(s.svc.list('c1'))
    expect(blob).not.toContain(url.split('/__zumi/open/')[1])
    expect(blob).not.toContain(code)
    expect(blob).not.toContain(cookie)
    expect(blob).not.toMatch(/scrypt|hash|token/i)
  })
})

describe('preview list status outside port mode', () => {
  for (const mode of ['off', 'direct', 'subdomain'] as const) {
    it(mode + ' reports no slot constraints', async () => {
      const s = setup({ mode })
      s.setPorts([lo(3000)])
      s.svc.processChanged(s.proc())
      await flush()
      expect(s.svc.listStatus('c1')).toEqual({
        mode,
        publicVia: mode === 'subdomain' ? 'proxy' : 'tunnel',
        tunnelAvailable: false,
        slotsInUse: 0,
        slotsFree: true,
        previews: s.svc.list('c1')
      })
    })
  }
})

describe('upgraded connection lifetime', () => {
  it.each(['revoke', 'expiry', 'session', 'all', 'exit', 'shutdown', 'close'] as const)(
    '%s closes only the authorized pair and clears its timer',
    async (trigger) => {
      const s = setup()
      const { pv, h } = await withPreview(s)
      const pub = trigger === 'revoke' || trigger === 'expiry'
      let cookie: string
      let host = h
      let linkId = ''
      if (pub) {
        const { url } = await s.svc.makePublic(pv.id, '1h', null)
        host = s.host(new URL(url).host)
        linkId = s.svc.byHost(host)!.link!.id
        cookie = s.svc.cookieForLink(linkId)
      } else cookie = s.svc.redeemCode(pv.id, s.svc.enterCode(pv.id, true, 'k'))!
      const client = { destroy: vi.fn() },
        upstream = { destroy: vi.fn() }
      const unregister = s.svc.trackUpgrade(host, cookie, client, upstream)!
      expect(unregister).toBeTypeOf('function')
      if (trigger === 'revoke') s.svc.revoke(pv.id, linkId)
      if (trigger === 'expiry') await s.advance(3600_000)
      if (trigger === 'session') {
        s.svc.sessionEnded('other')
        expect(client.destroy).not.toHaveBeenCalled()
        s.svc.sessionEnded('k')
      }
      if (trigger === 'all') s.svc.sessionEnded('all')
      if (trigger === 'exit') s.svc.processChanged(s.proc({ state: 'exited' }))
      if (trigger === 'shutdown') s.svc.shutdown()
      if (trigger === 'close') unregister()
      expect(client.destroy).toHaveBeenCalledTimes(trigger === 'close' ? 0 : 1)
      expect(upstream.destroy).toHaveBeenCalledTimes(trigger === 'close' ? 0 : 1)
      const cleared = s.clearTimer.mock.calls.length
      unregister()
      expect(s.clearTimer.mock.calls.length).toBe(cleared)
    }
  )
})

describe('settle', () => {
  it('finds a preview on an immediate scan and resolves without advancing time', async () => {
    const s = setup()
    s.svc.processChanged(s.proc())
    await flush()
    s.setPorts([lo(3000)])
    await s.svc.settle('p1', 1500)
    expect(s.scan).toHaveBeenCalledTimes(2)
    expect(s.svc.list('c1')[0].url).toBeTruthy()
    expect(s.timers.size).toBe(1)
  })
  it('resolves at maxMs when no preview appears', async () => {
    const s = setup()
    s.svc.processChanged(s.proc())
    await flush()
    let done = false
    const pending = s.svc.settle('p1', 1500).then(() => {
      done = true
    })
    await s.advance(1499)
    expect(done).toBe(false)
    await s.advance(1)
    await pending
    expect(done).toBe(true)
  })
  it('does not overlap an in-flight scan and rescans when it finishes', async () => {
    const s = setup()
    let release!: (ports: FoundPort[]) => void
    s.scan.mockImplementationOnce(
      () =>
        new Promise<FoundPort[]>((r) => {
          release = r
        })
    )
    s.svc.processChanged(s.proc())
    const pending = s.svc.settle('p1', 1500)
    expect(s.scan).toHaveBeenCalledTimes(1)
    s.setPorts([lo(3000)])
    release([])
    await pending
    expect(s.scan).toHaveBeenCalledTimes(2)
    expect(s.svc.list('c1')[0].url).toBeTruthy()
  })
  it.each(['off', 'port'] as const)('does not wait in %s mode without usable URLs', async (mode) => {
    const s = setup({ mode, slots: [] })
    s.svc.processChanged(s.proc())
    await flush()
    await s.svc.settle('p1', 1500)
    expect(s.timers.size).toBe(1)
  })
  it.each(['exit', 'shutdown'] as const)('finishes pending settle on %s', async (event) => {
    const s = setup()
    s.svc.processChanged(s.proc())
    await flush()
    const pending = s.svc.settle('p1', 1500)
    if (event === 'exit') s.svc.processChanged(s.proc({ state: 'exited' }))
    else s.svc.shutdown()
    await pending
    expect(s.timers.size).toBe(0)
  })
  it('resolves immediately for an untracked process', async () => {
    const s = setup()
    await s.svc.settle('missing', 1500)
    expect(s.timers.size).toBe(0)
    expect(s.scan).not.toHaveBeenCalled()
  })
})

describe('tunnel links', () => {
  it.each(['revoke', 'expiry', 'end', 'shutdown'])('closes resources on %s', async (action) => {
    const close = vi.fn()
    const closeListener = vi.fn()
    const s = setup({
      listen: async () => ({ port: 12345, pin: vi.fn(), close: closeListener }),
      mode: 'direct',
      tunnelAvailable: true,
      openTunnel: async () => ({ url: 'https://fake.trycloudflare.com', close })
    })
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    expect(s.svc.listStatus('c1').publicVia).toBe('tunnel')
    const p = s.svc.list('c1')[0]
    const { url } = await s.svc.makePublic(p.id, '1h', null)
    expect(url).toMatch(/^https:\/\/fake.trycloudflare.com\/__zumi\/open\//)
    const link = s.svc.list('c1')[0].publicLinks[0]
    if (action === 'revoke') s.svc.revoke(p.id, link.id)
    if (action === 'expiry') await s.advance(3600_000)
    if (action === 'end') s.svc.processChanged(s.proc({ state: 'exited' }))
    if (action === 'shutdown') s.svc.shutdown()
    expect(close).toHaveBeenCalledTimes(1)
    expect(closeListener).toHaveBeenCalledTimes(1)
    s.svc.shutdown()
  })
})

it('revokes a public link whose tunnel dies', async () => {
  const closeListener = vi.fn()
  let died: (() => void) | undefined
  const s = setup({
    listen: async () => ({ port: 12345, pin: vi.fn(), close: closeListener }),
    mode: 'direct',
    tunnelAvailable: true,
    openTunnel: async (_port, _signal, onExit) => {
      died = onExit
      return { url: 'https://fake.trycloudflare.com', close: vi.fn() }
    }
  })
  s.setPorts([lo(3000)])
  s.svc.processChanged(s.proc())
  await flush()
  const p = s.svc.list('c1')[0]
  await s.svc.makePublic(p.id, '1h', null)
  died?.()
  expect(s.svc.list('c1')[0].publicLinks[0].revoked).toBe(true)
  expect(closeListener).toHaveBeenCalledTimes(1)
  s.svc.shutdown()
})

it('reads tunnel availability on each list', async () => {
  let found = false
  const s = setup({ mode: 'direct', tunnelAvailable: () => found })
  expect(s.svc.listStatus('c1').tunnelAvailable).toBe(false)
  found = true
  expect(s.svc.listStatus('c1').tunnelAvailable).toBe(true)
  s.svc.shutdown()
})

it('isolates tunnel routes, authenticates passwords, and trusts CF IP only at the dedicated listener', async () => {
  const { request } = await import('node:http')
  const { connect } = await import('node:net')
  let listenerPort = 0
  const s = setup({
    mode: 'direct',
    tunnelAvailable: true,
    openTunnel: async (port) => {
      listenerPort = port
      return { url: 'https://fake.trycloudflare.com', close: vi.fn() }
    }
  })
  s.setPorts([lo(3000)])
  s.svc.processChanged(s.proc())
  await flush()
  const p = s.svc.list('c1')[0]
  const exchange = (path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; cookie: string; text: string }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port: listenerPort,
          path,
          method: body ? 'POST' : 'GET',
          headers: { host: 'fake.trycloudflare.com', ...headers }
        },
        (res) => {
          let text = ''
          res.on('data', (b: Buffer) => {
            text += b.toString()
          })
          res.on('end', () => resolve({ status: res.statusCode!, cookie: res.headers['set-cookie']?.[0] ?? '', text }))
        }
      )
      req.on('error', reject)
      req.end(body)
    })
  try {
    const { url } = await s.svc.makePublic(p.id, '1h', 'sixteen chars password')
    const path = new URL(url).pathname
    for (const route of ['/api/settings', '/ws', '/', '/__zumi/tls-ask', '/preview/' + p.id])
      expect((await exchange(route)).status).toBe(404)
    expect((await exchange(path, { host: 'wrong.trycloudflare.com' })).status).toBe(404)
    const upgrade = connect(listenerPort, '127.0.0.1')
    let handshake = ''
    upgrade.on('data', (data: Buffer) => {
      handshake += data.toString()
    })
    await new Promise<void>((resolve, reject) => {
      upgrade.once('error', reject)
      upgrade.once('close', () => resolve())
      upgrade.once('connect', () =>
        upgrade.write('GET /ws HTTP/1.1\r\nHost: fake.trycloudflare.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
      )
    })
    expect(handshake).not.toContain('101 Switching Protocols')

    expect((await exchange(path)).text).toContain('This preview needs a password')
    const opened = await exchange(path, {}, 'password=sixteen+chars+password')
    expect(opened.status).toBe(303)
    expect(opened.cookie).toMatch(/^__Host-zumi_pv=/)
    expect(opened.cookie).toContain('; Secure')
    for (let i = 0; i < 3; i++) expect((await exchange('/__zumi/open/wrong', { 'cf-connecting-ip': '192.0.2.1' })).status).toBe(404)
    expect((await exchange(path, { 'cf-connecting-ip': '192.0.2.1' })).status).toBe(429)
    expect((await exchange(path, { 'cf-connecting-ip': '192.0.2.2' })).status).toBe(200)
    const socket = connect(listenerPort, '127.0.0.1')
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
    })
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    s.svc.revoke(p.id, s.svc.list('c1')[0].publicLinks[0].id)
    await closed
    expect(socket.destroyed).toBe(true)
  } finally {
    s.svc.shutdown()
  }
})

it('cancels a tunnel during startup on shutdown', async () => {
  const closed = vi.fn()
  let signal: AbortSignal | undefined
  let rejectOpen: ((error: Error) => void) | undefined
  const s = setup({
    mode: 'direct',
    tunnelAvailable: true,
    listen: async () => ({ port: 12345, pin: vi.fn(), close: closed }),
    openTunnel: async (_port, abort) => {
      signal = abort
      return new Promise((_resolve, reject) => {
        rejectOpen = reject
        abort?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      })
    }
  })
  s.setPorts([lo(3000)])
  s.svc.processChanged(s.proc())
  await flush()
  const opening = s.svc.makePublic(s.svc.list('c1')[0].id, '1h', null)
  await flush()
  const rejected = expect(opening).rejects.toThrow("Couldn't open a tunnel")
  s.svc.shutdown()
  expect(signal?.aborted).toBe(true)
  rejectOpen?.(new Error('cancelled'))
  await rejected
  expect(closed).toHaveBeenCalled()
})

it('caps tunnel reservations across previews', async () => {
  const close = vi.fn()
  const s = setup({
    mode: 'off',
    tunnelAvailable: true,
    listen: async () => ({ port: 12345, pin: vi.fn(), close: vi.fn() }),
    openTunnel: async () => ({ url: 'https://fake.trycloudflare.com', close })
  })
  try {
    s.setPorts([lo(3000)])
    s.svc.processChanged(s.proc())
    await flush()
    const first = s.svc.list('c1')[0]
    for (let i = 0; i < 3; i++) await s.svc.makePublic(first.id, '1h', null)
    s.setPorts([lo(4000)])
    s.svc.processChanged(s.proc({ id: 'p2', chatId: 'c2' }))
    await flush()
    const second = s.svc.list('c2')[0]
    for (let i = 0; i < 2; i++) await s.svc.makePublic(second.id, '1h', null)
    await expect(s.svc.makePublic(second.id, '1h', null)).rejects.toThrow('Too many public tunnels')
    expect(s.svc.list('c2')[0].publicLinks).toHaveLength(2)
    s.svc.revoke(first.id, s.svc.list('c1')[0].publicLinks[0].id)
    await s.svc.makePublic(second.id, '1h', null)
  } finally {
    s.svc.shutdown()
  }
})
