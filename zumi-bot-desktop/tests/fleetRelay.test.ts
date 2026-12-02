import { describe, expect, it } from 'vitest'
import type { FleetWaiting, Json } from '@zumibot/shared/fleet'
import { createFleetRelay, type RelayServer } from '../src/main/fleetRelay'

const A: RelayServer = { id: 'A', label: 'This PC' }
const B: RelayServer = { id: 'B', label: 'Mac' }
const C: RelayServer = { id: 'C', label: 'VPS' }

const entry = (key: string): Json => ({ key, kind: 'question' })
const reportWith = (entries: Json[], over: Partial<{ waiting: number; v: number }> = {}) => ({
  v: over.v ?? 1,
  counts: { waiting: over.waiting ?? entries.length, unread: false, running: false, newMessages: false },
  waiting: entries,
  chats: [],
  agents: []
})
const items = (serverId: string, label: string, entries: Json[]): FleetWaiting => ({
  serverId,
  label,
  v: 1,
  count: entries.length,
  entries,
  chats: [],
  agents: []
})

function setup(servers: RelayServer[] = [A, B, C], appPages: string[] = servers.map((s) => s.id)) {
  const calls: Array<[string, FleetWaiting[]]> = []
  const relay = createFleetRelay({ send: (target, others) => calls.push([target, others]) })
  relay.setServers(servers)
  for (const id of appPages) relay.setAppPage(id, true)
  return { relay, calls }
}

const e1 = entry('k1')
const e2 = entry('k2')
const e3 = entry('k3')

describe('fleet relay', () => {
  it("relays another server's entries to home only", () => {
    const { relay, calls } = setup()
    expect(relay.report('B', reportWith([e1]))).toBe(true)
    expect(calls).toEqual([['A', [items('B', 'Mac', [e1])]]])
  })

  it("never relays home's own entries", () => {
    const { relay, calls } = setup()
    expect(relay.report('A', reportWith([e1]))).toBe(true)
    expect(calls).toEqual([])
    expect(relay.counts('A')).toEqual(reportWith([e1]).counts)
  })

  it('sends nothing for an identical report', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.report('B', reportWith([e1]))
    expect(calls).toHaveLength(1)
  })

  it('sends again when a report changes', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.report('B', reportWith([e1, e2]))
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(['A', [items('B', 'Mac', [e1, e2])]])
  })

  it('refuses a bad envelope', () => {
    const { relay, calls } = setup()
    expect(relay.report('B', { v: 1 })).toBe(false)
    expect(calls).toEqual([])
    expect(relay.counts('B')).toBeNull()
  })

  it('refuses a report from an unknown server', () => {
    const { relay, calls } = setup()
    expect(relay.report('Z', reportWith([e1]))).toBe(false)
    expect(calls).toEqual([])
    expect(relay.counts('Z')).toBeNull()
  })

  it('relays an oversize report as unusable', () => {
    const { relay, calls } = setup()
    const entries = Array.from({ length: 101 }, (_, i) => entry(`k${i}`))
    expect(relay.report('B', reportWith(entries, { waiting: 101 }))).toBe(true)
    expect(calls).toEqual([['A', [{ serverId: 'B', label: 'Mac', v: 1, count: 101, unusable: 'size' }]]])
  })

  it("uses the sender's waiting count, which may exceed the entries it sent", () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1], { waiting: 250 }))
    expect(calls).toEqual([['A', [{ ...items('B', 'Mac', [e1]), count: 250 }]]])
  })

  it('refuses a report while the view is off its app page', () => {
    const { relay, calls } = setup([A, B, C], ['A', 'C'])
    expect(relay.report('B', reportWith([e1]))).toBe(false)
    expect(calls).toEqual([])
    expect(relay.counts('B')).toBeNull()
  })

  it('drops a report at once when the view leaves its app page', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.setAppPage('B', false)
    expect(calls[1]).toEqual(['A', []])
    expect(calls).toHaveLength(2)
    expect(relay.counts('B')).toBeNull()
  })

  it('sends nothing when a server without a report leaves its app page', () => {
    const { relay, calls } = setup()
    relay.setAppPage('B', false)
    expect(calls).toEqual([])
  })

  it('lists other servers in list order, not report order', () => {
    const { relay, calls } = setup()
    relay.report('C', reportWith([e2]))
    relay.report('B', reportWith([e1]))
    expect(calls[1][1]).toEqual([items('B', 'Mac', [e1]), items('C', 'VPS', [e2])])
  })

  it('moves the list when home changes', () => {
    const { relay, calls } = setup()
    relay.report('A', reportWith([e3]))
    relay.report('B', reportWith([e1]))
    relay.report('C', reportWith([e2]))
    calls.length = 0
    relay.setServers([B, A, C])
    expect(calls).toEqual([
      ['A', []],
      ['B', [items('A', 'This PC', [e3]), items('C', 'VPS', [e2])]]
    ])
  })

  it('clears the old home and gives the new home its list even when that list is empty', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    calls.length = 0
    relay.setServers([B, A])
    expect(calls).toEqual([
      ['A', []],
      ['B', []]
    ])
  })

  it('clears an old home even when it was sent nothing', () => {
    const { relay, calls } = setup()
    relay.setServers([B, A, C])
    expect(calls).toEqual([
      ['A', []],
      ['B', []]
    ])
  })

  it('clears an old home that is off its app page at reorder time', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    // Home starts a navigation that may never commit: its old document still shows the cards.
    relay.setAppPage('A', false)
    calls.length = 0
    relay.setServers([B, A, C])
    expect(calls).toEqual([
      ['A', []],
      ['B', []]
    ])
  })

  it('resends with a new label on rename', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.setServers([A, { id: 'B', label: 'Mac mini' }, C])
    expect(calls[1]).toEqual(['A', [items('B', 'Mac mini', [e1])]])
  })

  it('sends nothing when the list is set again unchanged', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.setServers([A, B, C])
    expect(calls).toHaveLength(1)
  })

  it('drops a removed server and resends home', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.report('C', reportWith([e2]))
    relay.setServers([A, C])
    expect(calls[2]).toEqual(['A', [items('C', 'VPS', [e2])]])
    expect(relay.counts('B')).toBeNull()
    expect(relay.report('B', reportWith([e1]))).toBe(false)
  })

  it('drops a removed home: the next server becomes home and gets the full list', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.report('C', reportWith([e2]))
    calls.length = 0
    relay.setServers([B, C])
    expect(calls).toEqual([['B', [items('C', 'VPS', [e2])]]])
  })

  it('forgets a removed server that is added again', () => {
    const { relay, calls } = setup()
    relay.report('B', reportWith([e1]))
    relay.setServers([A, C])
    relay.setServers([A, B, C])
    // Back in the list but not on an app page yet: no report, no entries.
    expect(relay.counts('B')).toBeNull()
    expect(calls[calls.length - 1]).toEqual(['A', []])
  })

  it("resends the full list when home's page loads again", () => {
    const { relay, calls } = setup()
    relay.setAppPage('A', false)
    relay.report('B', reportWith([e1]))
    expect(calls).toEqual([])
    relay.setAppPage('A', true)
    relay.homeLoaded()
    expect(calls).toEqual([['A', [items('B', 'Mac', [e1])]]])
    relay.homeLoaded()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0])
  })

  it('sends nothing for homeLoaded while home is off its app page', () => {
    const { relay, calls } = setup([A, B], ['B'])
    relay.report('B', reportWith([e1]))
    relay.homeLoaded()
    expect(calls).toEqual([])
  })

  it('keeps home counts when home leaves and returns only after a new report', () => {
    const { relay } = setup()
    relay.report('A', reportWith([e1]))
    relay.setAppPage('A', false)
    expect(relay.counts('A')).toBeNull()
  })
})
