import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WELCOME_AWAY_MS, type WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { WELCOME_FILE, WelcomeBack } from '../../../src/core/welcome/welcomeBack'

const digest = (since: number, until: number, lines = 1): WelcomeDigest => ({
  since,
  until,
  shipped: { lines: Array.from({ length: lines }, () => ({ text: 't', at: since, target: { kind: 'chat', chatId: 'c' } })), more: 0 },
  waiting: { lines: [], more: 0 },
  failed: { lines: [], more: 0 },
  cost: { totalUsd: 0, agents: [] }
})

describe('WelcomeBack', () => {
  let dir: string
  let now: number
  let enabled: boolean
  let collected: [number, number][]
  let told: (WelcomeDigest | null)[]
  let lines: number

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'welcome-'))
    now = 1_000_000
    enabled = true
    collected = []
    told = []
    lines = 1
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const make = (): WelcomeBack =>
    new WelcomeBack({
      file: join(dir, WELCOME_FILE),
      now: () => now,
      enabled: async () => enabled,
      collect: async (s, u) => {
        collected.push([s, u])
        return digest(s, u, lines)
      },
      changed: (d) => told.push(d),
      log: () => {}
    })

  it('makes no card on the first ping ever, nor after a short gap', async () => {
    const w = make()
    await w.load()
    await w.active()
    now += WELCOME_AWAY_MS - 1
    await w.active()
    expect(collected).toEqual([])
    expect(await w.get()).toBeNull()
  })

  it('makes the card for the gap after hours away, tells every tab, and keeps it across a restart', async () => {
    const w = make()
    await w.load()
    await w.active()
    const left = now
    now += WELCOME_AWAY_MS
    await w.active()
    expect(collected).toEqual([[left, now]])
    expect(told).toEqual([digest(left, now)])
    const again = make()
    await again.load()
    expect(await again.get()).toEqual(digest(left, now))
  })

  it('makes no card when nothing happened', async () => {
    lines = 0
    const w = make()
    await w.load()
    await w.active()
    now += WELCOME_AWAY_MS
    await w.active()
    expect(told).toEqual([])
    expect(await w.get()).toBeNull()
  })

  it('grows a card still up to cover a second return', async () => {
    const w = make()
    await w.load()
    await w.active()
    const first = now
    now += WELCOME_AWAY_MS
    await w.active()
    now += WELCOME_AWAY_MS
    await w.active()
    expect(collected[1]).toEqual([first, now])
  })

  it('dismiss drops the card on every tab and in the file', async () => {
    const w = make()
    await w.load()
    await w.active()
    now += WELCOME_AWAY_MS
    await w.active()
    await w.dismiss()
    expect(told.at(-1)).toBeNull()
    expect(JSON.parse(await readFile(join(dir, WELCOME_FILE), 'utf8')).digest).toBeNull()
  })

  it('with the switch off makes no card and shows none, but still tracks use', async () => {
    enabled = false
    const w = make()
    await w.load()
    await w.active()
    now += WELCOME_AWAY_MS
    await w.active()
    expect(collected).toEqual([])
    enabled = true
    now += 1
    await w.active()
    expect(collected).toEqual([])
  })

  it('keeps the gap when the build fails, so the next ping tries again', async () => {
    let fail = true
    const w = new WelcomeBack({
      file: join(dir, WELCOME_FILE),
      now: () => now,
      enabled: async () => true,
      collect: async (s, u) => {
        if (fail) throw new Error('store down')
        collected.push([s, u])
        return digest(s, u)
      },
      changed: (d) => told.push(d),
      log: () => {}
    })
    await w.load()
    await w.active()
    const left = now
    now += WELCOME_AWAY_MS
    await w.active()
    fail = false
    now += 60_000
    await w.active()
    expect(collected).toEqual([[left, now]])
  })

  it('reads a damaged file as never seen', async () => {
    await writeFile(join(dir, WELCOME_FILE), '{nope')
    const w = make()
    await w.load()
    await w.active()
    expect(collected).toEqual([])
  })
})
