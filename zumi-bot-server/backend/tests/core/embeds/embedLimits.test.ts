import { describe, expect, it } from 'vitest'
import { EMBED_COPY, EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import { EmbedGate, EmbedLimits, IP_KEYS_MAX, ipKey } from '../../../src/core/embeds/embedLimits'

const embed = (o: Partial<Embed> = {}): Embed => ({
  id: 'e1',
  publicKey: 'pk_aaaaaaaaaaaaaaaaaaaaaa',
  name: 'Shop',
  agent: 'a',
  folder: '/srv/docs',
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30,
  createdAt: 0,
  ...o
})

const NOON = Date.UTC(2026, 5, 10, 12, 0, 0)
const V = 'v'.repeat(22)
const SWEEP_AFTER = 10_001
const limits = (tz: string | undefined = 'UTC') => new EmbedLimits({ timeZone: () => tz })
const ask = (l: EmbedLimits, o: Partial<{ embed: Embed; visitorId: string; ip: string | null; text: string; now: number }> = {}) =>
  l.check({ embed: embed(), visitorId: V, ip: '1.1.1.1', text: 'hi', now: NOON, ...o })

describe('EmbedLimits', () => {
  it('lets a normal message through', () => {
    expect(ask(limits())).toBeNull()
  })

  it('refuses empty and over-long text with 400', () => {
    const l = limits()
    expect(ask(l, { text: '' })?.status).toBe(400)
    expect(ask(l, { text: 'x'.repeat(EMBED_DEFAULTS.textMax) })).toBeNull()
    expect(ask(l, { text: 'x'.repeat(EMBED_DEFAULTS.textMax + 1) })?.status).toBe(400)
  })

  it('refuses the 21st message from one IP inside the window, with when it frees up', () => {
    const l = limits()
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++) expect(ask(l, { now: NOON + i * 1000 })).toBeNull()
    const r = ask(l, { now: NOON + 30_000 })
    expect(r).toEqual({ status: 429, copy: EMBED_COPY.busy, until: NOON + EMBED_DEFAULTS.ipWindowMs })
    // the window slides: the first hit has aged out
    expect(ask(l, { now: NOON + EMBED_DEFAULTS.ipWindowMs + 1 })).toBeNull()
  })

  it('does not count refused attempts against the window', () => {
    const l = limits()
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++) ask(l, { now: NOON })
    for (let i = 0; i < 50; i++) ask(l, { now: NOON + 100_000 })
    expect(ask(l, { now: NOON + EMBED_DEFAULTS.ipWindowMs })).toBeNull()
  })

  it('skips the IP check when the IP is unknown', () => {
    const l = limits()
    for (let i = 0; i < EMBED_DEFAULTS.ipMax + 5; i++) expect(ask(l, { ip: null })).toBeNull()
  })

  it('keeps IPs apart', () => {
    const l = limits()
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++) ask(l, { ip: '1.1.1.1' })
    expect(ask(l, { ip: '2.2.2.2' })).toBeNull()
  })

  it('refuses the 31st visitor message of the day until the next day starts', () => {
    const l = limits()
    for (let i = 0; i < 30; i++) l.counted('e1', V, NOON)
    expect(ask(l, { ip: null })).toEqual({ status: 429, copy: EMBED_COPY.cap, until: Date.UTC(2026, 5, 11) })
    // another visitor, another embed and the next day are unaffected
    expect(ask(l, { ip: null, visitorId: 'w'.repeat(22) })).toBeNull()
    expect(ask(l, { ip: null, embed: embed({ id: 'e2' }) })).toBeNull()
    expect(ask(l, { ip: null, now: Date.UTC(2026, 5, 11, 0, 0, 1) })).toBeNull()
  })

  it('uses the embed own message limit', () => {
    const l = limits()
    const e = embed({ visitorDailyMessages: 2 })
    l.counted('e1', V, NOON)
    expect(ask(l, { embed: e, ip: null })).toBeNull()
    l.counted('e1', V, NOON)
    expect(ask(l, { embed: e, ip: null })?.status).toBe(429)
  })

  it('refuses a visitor who spent the day cap', () => {
    const l = limits()
    l.spent('e1', V, 0.49, NOON)
    expect(ask(l, { ip: null })).toBeNull()
    l.spent('e1', V, 0.01, NOON)
    expect(l.visitorSpend('e1', V, NOON)).toBeCloseTo(0.5)
    expect(ask(l, { ip: null })).toEqual({ status: 429, copy: EMBED_COPY.cap, until: Date.UTC(2026, 5, 11) })
  })

  it('sums embed spend over its visitors, per day', () => {
    const l = limits()
    l.spent('e1', V, 0.2, NOON)
    l.spent('e1', 'w'.repeat(22), 0.3, NOON)
    expect(l.embedSpend('e1', NOON)).toBeCloseTo(0.5)
    expect(l.embedSpend('e2', NOON)).toBe(0)
    expect(l.embedSpend('e1', NOON + 86_400_000)).toBe(0)
    expect(l.visitorSpend('e1', V, NOON + 86_400_000)).toBe(0)
  })

  it('refuses a tripped embed until the next day starts in the settings time zone, then clears', () => {
    const l = limits('Asia/Baghdad') // UTC+3, no DST
    l.trip('e1', NOON)
    expect(l.tripped('e1', NOON)).toBe(true)
    // 12:00 UTC is 15:00 in Baghdad; local midnight is 21:00 UTC
    const midnight = Date.UTC(2026, 5, 10, 21)
    expect(ask(l, { ip: null })).toEqual({ status: 429, copy: EMBED_COPY.cap, until: midnight })
    expect(l.tripped('e1', midnight - 1)).toBe(true)
    expect(l.tripped('e1', midnight)).toBe(false)
    expect(ask(l, { ip: null, now: midnight })).toBeNull()
    expect(l.tripped('e2', NOON)).toBe(false)
  })

  it('falls back to UTC without a time zone setting', () => {
    const l = limits(undefined)
    l.trip('e1', NOON)
    expect(ask(l, { ip: null })?.until).toBe(Date.UTC(2026, 5, 11))
  })

  it('finds the next day start across a DST change', () => {
    const l = limits('America/New_York')
    // 2026-03-08 is the 23-hour spring-forward day; local midnight 03-09 is 04:00 UTC
    const now = Date.UTC(2026, 2, 8, 12)
    l.trip('e1', now)
    expect(ask(l, { ip: null, now })?.until).toBe(Date.UTC(2026, 2, 9, 4))
  })

  it('checks in order: length, IP, visitor messages, visitor spend, embed', () => {
    const l = limits()
    l.trip('e1', NOON)
    l.spent('e1', V, 1, NOON)
    for (let i = 0; i < 30; i++) l.counted('e1', V, NOON)
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++)
      l.check({ embed: embed(), visitorId: 'z'.repeat(22), ip: '9.9.9.9', text: 'hi', now: NOON })
    expect(ask(l, { text: '' })?.status).toBe(400)
    expect(ask(l, { ip: '9.9.9.9' })?.copy).toBe(EMBED_COPY.busy)
    expect(ask(l, { ip: null })?.copy).toBe(EMBED_COPY.cap)
    expect(ask(l, { ip: null, visitorId: 'q'.repeat(22) })?.copy).toBe(EMBED_COPY.cap) // embed tripped
  })

  it('drops counters of past days so memory stays bounded', () => {
    const l = limits()
    for (let i = 0; i < 500; i++) l.counted('e1', `v${i}`.padEnd(22, '_'), NOON)
    expect(l.size().visitors).toBe(500)
    const next = NOON + 86_400_000
    for (let i = 0; i < 150; i++) l.counted('e1', `n${i}`.padEnd(22, '_'), next)
    expect(l.size().visitors).toBeLessThanOrEqual(150)
  })

  it('does not make visitor entries when checking, so random visitor ids cannot grow memory', () => {
    const l = limits()
    for (let i = 0; i < 1000; i++) ask(l, { ip: null, visitorId: `r${i}`.padEnd(22, '_') })
    expect(l.size().visitors).toBe(0)
    l.counted('e1', V, NOON)
    expect(l.size().visitors).toBe(1)
  })

  it('limits IPv6 addresses of one /64 together, and other /64s apart', () => {
    const l = limits()
    for (let i = 0; i < EMBED_DEFAULTS.ipMax; i++) expect(ask(l, { ip: `2001:db8:1:2:${i.toString(16)}::${i + 1}` })).toBeNull()
    expect(ask(l, { ip: '2001:db8:1:2:ffff:ffff:ffff:ffff' })?.copy).toBe(EMBED_COPY.busy)
    expect(ask(l, { ip: '2001:db8:1:3::1' })).toBeNull()
    expect(l.size().ips).toBe(2)
  })

  it('keys IPs: IPv4 as is, mapped IPv4 as IPv4, IPv6 by /64', () => {
    expect(ipKey('1.2.3.4')).toBe('1.2.3.4')
    expect(ipKey('::ffff:1.2.3.4')).toBe('1.2.3.4')
    expect(ipKey('2001:DB8::1')).toBe(ipKey('2001:db8:0:0:aaaa::2'))
    expect(ipKey('2001:db8::1')).not.toBe(ipKey('2001:db8:0:1::1'))
    expect(ipKey('fe80::1%eth0')).toBe(ipKey('fe80::2'))
    expect(ipKey('not-an-ip:::x')).toBe('not-an-ip:::x')
  })

  it('refuses a new IP at the key cap and keeps every tracked IP window', () => {
    const l = limits()
    for (let i = 0; i < IP_KEYS_MAX; i++)
      l.check({ embed: embed(), visitorId: V, ip: `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`, text: 'hi', now: NOON })
    expect(l.size().ips).toBe(IP_KEYS_MAX)
    expect(ask(l, { ip: '192.168.0.1' })).toEqual({ status: 429, copy: EMBED_COPY.busy, until: NOON + EMBED_DEFAULTS.ipWindowMs })
    expect(l.size().ips).toBe(IP_KEYS_MAX)
    expect(ask(l, { ip: '10.0.0.5' })).toBeNull() // a tracked IP still works
    // once old windows age out the cap lifts
    expect(ask(l, { ip: '192.168.0.1', now: NOON + EMBED_DEFAULTS.ipWindowMs + SWEEP_AFTER })).toBeNull()
  })

  it('sweeps by time, not by call count', () => {
    const l = limits()
    const W = EMBED_DEFAULTS.ipWindowMs
    for (let i = 0; i < 300; i++) ask(l, { ip: `10.0.${i >> 8}.${i & 255}`, now: NOON })
    ask(l, { ip: null, now: NOON + W - 5000 }) // sweeps (nothing expired yet)
    // the windows are over, but many calls inside the 10 s interval do not sweep
    for (let i = 0; i < 500; i++) ask(l, { ip: null, now: NOON + W + 1 })
    expect(l.size().ips).toBe(300)
    ask(l, { ip: null, now: NOON + W + 5000 })
    expect(l.size().ips).toBe(0)
  })

  it('drops idle IPs', () => {
    const l = limits()
    for (let i = 0; i < 300; i++) ask(l, { ip: `10.0.0.${i}`, now: NOON })
    expect(l.size().ips).toBe(300)
    for (let i = 0; i < 150; i++) ask(l, { ip: `10.1.0.${i}`, now: NOON + EMBED_DEFAULTS.ipWindowMs + 1 })
    expect(l.size().ips).toBeLessThanOrEqual(150)
  })
})

const deferred = <T = void>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('EmbedGate', () => {
  it('runs 3 at once, queues the next 20 in order, answers busy past that', async () => {
    const gate = new EmbedGate()
    const started: number[] = []
    const gates = Array.from({ length: 23 }, () => deferred())
    const results = gates.map((g, i) =>
      gate.run(async () => {
        started.push(i)
        await g.promise
        return i
      })
    )
    expect(gate.run(async () => 99)).toBe('busy')
    await tick()
    expect(started).toEqual([0, 1, 2])
    gates[1].resolve()
    await tick()
    expect(started).toEqual([0, 1, 2, 3])
    gates[0].resolve()
    gates[2].resolve()
    await tick()
    expect(started).toEqual([0, 1, 2, 3, 4, 5])
    for (const g of gates) g.resolve()
    expect(await Promise.all(results as Promise<number>[])).toEqual(gates.map((_, i) => i))
    expect(started).toEqual(gates.map((_, i) => i))
  })

  it('frees a slot again after the queue drains', async () => {
    const gate = new EmbedGate()
    for (let i = 0; i < 3; i++) await (gate.run(async () => i) as Promise<number>)
    expect(await (gate.run(async () => 7) as Promise<number>)).toBe(7)
  })

  it('a rejected fn frees its slot and starts the next waiter', async () => {
    const gate = new EmbedGate()
    const hold = [deferred(), deferred()]
    const bad = deferred()
    const p1 = gate.run(() => hold[0].promise)
    const p2 = gate.run(() => hold[1].promise)
    const p3 = gate.run(() => bad.promise)
    let ran = false
    const p4 = gate.run(async () => {
      ran = true
      return 'next'
    })
    await tick()
    expect(ran).toBe(false)
    bad.reject(new Error('boom'))
    await expect(p3).rejects.toThrow('boom')
    expect(await p4).toBe('next')
    hold.forEach((h) => h.resolve())
    await Promise.all([p1, p2])
  })

  it('a fn that throws synchronously also frees its slot', async () => {
    const gate = new EmbedGate()
    const bad = gate.run((() => {
      throw new Error('sync')
    }) as () => Promise<void>)
    await expect(bad).rejects.toThrow('sync')
    for (let i = 0; i < 3; i++) expect(gate.run(() => new Promise<void>(() => {}))).not.toBe('busy')
    expect(gate.run(async () => 1)).not.toBe('busy') // queued, not busy
  })
})
