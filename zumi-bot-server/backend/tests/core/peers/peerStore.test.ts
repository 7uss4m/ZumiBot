import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEER_CAPS, isPeerLabel, type PeerAgent } from '@zumibot/shared/peers'
import { PeerStore, PeerStoreError, normalizePeerLabel } from '../../../src/core/peers/peerStore'

// Lets a test make the next writes fail, to prove memory then still equals the disk.
const failing = vi.hoisted(() => ({ writes: false, onWrite: null as null | (() => void) }))
vi.mock('../../../src/core/fsutil', async (orig) => {
  const m = await orig<typeof import('../../../src/core/fsutil')>()
  return {
    ...m,
    writeFileAtomic: (...a: Parameters<typeof m.writeFileAtomic>) => {
      // Runs once, while a write is in flight: lets a test land a rename in that window.
      const hook = failing.onWrite
      failing.onWrite = null
      hook?.()
      return failing.writes ? Promise.reject(new Error('disk full')) : m.writeFileAtomic(...a)
    }
  }
})

// A reversible fake seal: hides the text from a plain grep and records which ids it was asked for.
function fakeVault() {
  const ids: string[] = []
  return {
    ids,
    sealExtra: async (id: string, at: number, body: unknown) => {
      ids.push(id)
      return `s:${id}:${at}:${Buffer.from(JSON.stringify(body)).reverse().toString('base64')}`
    },
    openExtra: (id: string, at: number, sealed: string): unknown => {
      const prefix = `s:${id}:${at}:`
      if (!sealed.startsWith(prefix)) return null
      return JSON.parse(Buffer.from(sealed.slice(prefix.length), 'base64').reverse().toString())
    }
  }
}

const SID_A = 'a'.repeat(16)
const SID_B = 'b'.repeat(16)
const AGENT: PeerAgent = { name: 'bob', description: 'd', color: null, icon: null }

let dir: string
let file: string
let clock: number
let seed: number
const random = (n: number) => createHash('sha256').update(`seed-${++seed}`).digest().subarray(0, n)
const make = (vault = fakeVault()) => new PeerStore({ file, vault, now: () => clock, random })
const text = () => fs.readFile(file, 'utf8')

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'peerstore-'))
  file = join(dir, 'peers.json')
  clock = Date.UTC(2026, 11, 6, 12, 0, 0)
  seed = 0
})
afterEach(async () => {
  failing.writes = false
  failing.onWrite = null
  await fs.rm(dir, { recursive: true, force: true })
})

describe('serverId and file', () => {
  it('creates the file 0600 with a 16-hex id kept across instances', async () => {
    const s = make()
    const id = await s.serverId()
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    // Windows has no POSIX modes: stat reports 0666 whatever was asked.
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    const f = JSON.parse(await text())
    expect(f).toMatchObject({ v: 1, serverId: id, inbound: [], outbound: [], invites: [] })
    expect(await make().serverId()).toBe(id)
  })

  it('moves an unreadable file aside instead of overwriting it', async () => {
    await fs.writeFile(file, '{nope')
    const s = make()
    await s.serverId()
    expect(await fs.readFile(`${file}.bad`, 'utf8')).toBe('{nope')
  })
})

describe('invites and redeem', () => {
  it('redeems once, never twice, and stores only the hash', async () => {
    const s = make()
    const { code, expiresAt } = await s.invite('https://mac.example.ts.net', { agents: ['bob'], auto: true, mine: true })
    const [origin, secret] = code.split('#')
    expect(origin).toBe('https://mac.example.ts.net')
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(expiresAt).toBe(clock + PEER_CAPS.inviteMs)
    expect(await text()).not.toContain(secret)
    const r = await s.redeem(secret, { serverId: SID_A, label: 'My VPS' })
    expect(r?.inboundId).toBe(SID_A)
    expect(r?.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(await s.redeem(secret, { serverId: SID_B, label: 'x' })).toBeNull()
    expect((await s.view()).invites).toEqual([])
  })

  it('carries agents, auto and mine onto the inbound entry, with defaults', async () => {
    const s = make()
    const a = await s.invite('https://o', { agents: ['bob', 'eve'], auto: true, mine: true })
    const b = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    await s.redeem(a.code.split('#')[1], { serverId: SID_A, label: 'one' })
    await s.redeem(b.code.split('#')[1], { serverId: SID_B, label: 'two' })
    const v = (await s.view()).inbound
    expect(v.find((p) => p.id === SID_A)).toMatchObject({
      agents: ['bob', 'eve'],
      auto: true,
      mine: true,
      sendWithoutOk: true,
      dailyCap: PEER_CAPS.dailyAsks,
      lastUsedAt: null
    })
    expect(v.find((p) => p.id === SID_B)).toMatchObject({ agents: ['bob'], auto: false, mine: false, sendWithoutOk: false })
  })

  it('refuses a wrong secret and one older than 10 minutes', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: [], auto: false, mine: false })
    const secret = code.split('#')[1]
    expect(await s.redeem('x'.repeat(43), { serverId: SID_A, label: 'a' })).toBeNull()
    clock += PEER_CAPS.inviteMs
    expect(await s.redeem(secret, { serverId: SID_A, label: 'a' })).toBeNull()
  })

  it('refuses a 4th pending invite, but expired ones do not count', async () => {
    const s = make()
    for (let i = 0; i < PEER_CAPS.invites; i++) await s.invite('https://o', { agents: [], auto: false, mine: false })
    await expect(s.invite('https://o', { agents: [], auto: false, mine: false })).rejects.toMatchObject({ code: 'invites' })
    clock += PEER_CAPS.inviteMs + 1
    await expect(s.invite('https://o', { agents: [], auto: false, mine: false })).resolves.toBeTruthy()
  })

  it('normalizes the asker label and de-duplicates with -2, -3', async () => {
    const s = make()
    const labels: string[] = []
    for (const [i, raw] of ['My VPS!!', 'my vps', 'MY-VPS'].entries()) {
      const { code } = await s.invite('https://o', { agents: [], auto: false, mine: false })
      await s.redeem(code.split('#')[1], { serverId: `${i}`.repeat(16), label: raw })
    }
    for (const p of (await s.view()).inbound) labels.push(p.label)
    expect(labels).toEqual(['my-vps', 'my-vps-2', 'my-vps-3'])
  })

  it('refuses a serverId that is already paired, keeps the old entry and token, and does not burn the invite', async () => {
    const s = make()
    const removed: string[] = []
    s.onInboundRemoved((id) => removed.push(id))
    const a = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    const r1 = await s.redeem(a.code.split('#')[1], { serverId: SID_A, label: 'vps' })
    const b = await s.invite('https://o', { agents: ['eve'], auto: false, mine: true })
    const secret = b.code.split('#')[1]
    expect(await s.redeem(secret, { serverId: SID_A, label: 'other' })).toBeNull()
    expect(removed).toEqual([])
    expect((await s.view()).inbound).toHaveLength(1)
    expect((await s.view()).inbound[0]).toMatchObject({ label: 'vps', agents: ['bob'], mine: false })
    expect((await s.view()).invites).toHaveLength(1)
    expect((await s.inboundByToken(r1!.token))?.id).toBe(SID_A)
    // After the owner removes the old entry, the same invite pairs it again.
    await s.removeInbound(SID_A)
    const r2 = await s.redeem(secret, { serverId: SID_A, label: 'vps' })
    expect((await s.inboundByToken(r2!.token))?.id).toBe(SID_A)
    expect(await s.inboundByToken(r1!.token)).toBeNull()
  })
})

describe('inbound tokens', () => {
  async function paired(s: PeerStore) {
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    return (await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' }))!
  }

  it('finds by token, refuses a wrong one, never stores it in clear, survives reload', async () => {
    const s = make()
    const { token } = await paired(s)
    expect(await text()).not.toContain(token)
    expect((await s.inboundByToken(token))?.id).toBe(SID_A)
    expect(await s.inboundByToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull()
    expect(await s.inboundByToken('')).toBeNull()
    expect((await make().inboundByToken(token))?.id).toBe(SID_A)
  })

  it('does not hand out the hash', async () => {
    const s = make()
    const { token } = await paired(s)
    expect(JSON.stringify(await s.inboundByToken(token))).not.toContain('tokenHash')
  })

  it('removeInbound revokes at once and fires the listener', async () => {
    const s = make()
    const removed: string[] = []
    s.onInboundRemoved((id) => removed.push(id))
    const { token } = await paired(s)
    await s.removeInbound(SID_A)
    expect(removed).toEqual([SID_A])
    expect(await s.inboundByToken(token)).toBeNull()
  })

  it('sets lastUsedAt on use', async () => {
    const s = make()
    const { token } = await paired(s)
    clock += 5000
    await s.inboundByToken(token)
    expect((await s.view()).inbound[0].lastUsedAt).toBe(clock)
  })
})

describe('lastUsedAt', () => {
  it('a failed write of it does not fail the call: the peer is still found', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    const { token } = (await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' }))!
    clock += 5000
    failing.writes = true
    expect((await s.inboundByToken(token))?.id).toBe(SID_A)
    // Not retried on every call while the disk stays full.
    const again = await s.inboundByToken(token)
    expect(again?.id).toBe(SID_A)
    failing.writes = false
    expect(await s.inboundByToken('x'.repeat(43))).toBeNull()
  })
})

describe('daily cap', () => {
  async function paired(s: PeerStore) {
    const { code } = await s.invite('https://o', { agents: [], auto: false, mine: false })
    await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' })
  }

  it('allows 20, then refuses, then resets the next UTC day', async () => {
    const s = make()
    await paired(s)
    for (let i = 0; i < 20; i++) expect(await s.countAsk(SID_A)).toBe(true)
    expect(await s.countAsk(SID_A)).toBe(false)
    clock = Date.UTC(2026, 11, 7, 0, 0, 1)
    expect(await s.countAsk(SID_A)).toBe(true)
  })

  it('keeps the count on disk and honors an edited cap', async () => {
    const s = make()
    await paired(s)
    await s.updateInbound(SID_A, { dailyCap: 2 })
    expect(await s.countAsk(SID_A)).toBe(true)
    const again = make()
    expect(await again.countAsk(SID_A)).toBe(true)
    expect(await again.countAsk(SID_A)).toBe(false)
  })

  it('refuses an unknown peer', async () => {
    expect(await make().countAsk(SID_B)).toBe(false)
  })
})

describe('outbound', () => {
  const add = (s: PeerStore, id: string, label: string, token = 'T'.repeat(43)) =>
    s.addOutbound({ serverId: id, label, url: 'https://mac.example', token, agents: [AGENT], mine: false })

  it('seals the token under peer-token:<id>, never in clear, and reads it back after reload', async () => {
    const vault = fakeVault()
    const s = make(vault)
    const token = 'Q'.repeat(43)
    await add(s, SID_A, 'mac', token)
    expect(vault.ids).toEqual([`peer-token:${SID_A}`])
    expect(await text()).not.toContain(token)
    expect(await make(vault).tokenOf(SID_A)).toBe(token)
    expect(await s.tokenOf(SID_B)).toBeNull()
  })

  it('exposes tokens to the scrub set through secrets()', async () => {
    const s = make()
    await add(s, SID_A, 'mac', 'Z'.repeat(43))
    expect(s.secrets()).toEqual(['Z'.repeat(43)])
    await s.removeOutbound(SID_A)
    expect(s.secrets()).toEqual([])
  })

  it('refuses a bad or taken label', async () => {
    const s = make()
    await add(s, SID_A, 'mac')
    await expect(add(s, SID_B, 'mac')).rejects.toMatchObject({ code: 'label' })
    await expect(add(s, SID_B, 'Bad Label')).rejects.toBeInstanceOf(PeerStoreError)
  })

  it('refuses a 10th peer; adding the same server again replaces it', async () => {
    const s = make()
    for (let i = 0; i < PEER_CAPS.peers; i++) await add(s, `${i}`.repeat(16), `p${i}`)
    await expect(add(s, 'f'.repeat(16), 'extra')).rejects.toMatchObject({ code: 'peers' })
    await add(s, '3'.repeat(16), 'p3', 'N'.repeat(43))
    expect(await s.outbound()).toHaveLength(PEER_CAPS.peers)
    expect(await s.tokenOf('3'.repeat(16))).toBe('N'.repeat(43))
  })

  it('updates and removes', async () => {
    const s = make()
    await add(s, SID_A, 'mac')
    await s.updateOutbound(SID_A, { label: 'home', mine: true, agents: [], agentsAt: 5, state: 'revoked' })
    expect((await s.outbound())[0]).toMatchObject({ label: 'home', mine: true, agents: [], agentsAt: 5, state: 'revoked' })
    await s.removeOutbound(SID_A)
    expect(await s.outbound()).toEqual([])
    expect(await s.tokenOf(SID_A)).toBeNull()
  })
})

describe('agent names', () => {
  it('renameAgent moves names synchronously in every inbound list and invite', async () => {
    const s = make()
    for (const [i, agents] of [['bob', 'eve'], ['bob']].entries()) {
      const { code } = await s.invite('https://o', { agents, auto: false, mine: false })
      await s.redeem(code.split('#')[1], { serverId: `${i}`.repeat(16), label: `p${i}` })
    }
    await s.invite('https://o', { agents: ['bob', 'carl'], auto: false, mine: false })
    s.renameAgent('bob', 'robert')
    // Nothing awaited yet: the move is already in memory.
    expect(s.exposedAgents().sort()).toEqual(['carl', 'eve', 'robert'])
    await s.flush()
    const f = JSON.parse(await text())
    expect(f.inbound.map((p: { agents: string[] }) => p.agents)).toEqual([['robert', 'eve'], ['robert']])
    expect(f.invites.map((i: { agents: string[] }) => i.agents)).toEqual([['robert', 'carl']])
  })

  it('renameAgent does not duplicate when the new name is already exposed', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob', 'robert'], auto: false, mine: false })
    await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'p' })
    s.renameAgent('bob', 'robert')
    expect((await s.view()).inbound[0].agents).toEqual(['robert'])
  })

  it('dropAgent removes the name everywhere', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob', 'eve'], auto: false, mine: false })
    await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'p' })
    await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    await s.dropAgent('bob')
    expect((await s.view()).inbound[0].agents).toEqual(['eve'])
    expect(JSON.parse(await text()).invites[0].agents).toEqual([])
  })
})

describe('updateInbound and view', () => {
  it('updates fields and refuses a taken label', async () => {
    const s = make()
    for (const [i, l] of ['one', 'two'].entries()) {
      const { code } = await s.invite('https://o', { agents: [], auto: false, mine: false })
      await s.redeem(code.split('#')[1], { serverId: `${i}`.repeat(16), label: l })
    }
    await s.updateInbound('0'.repeat(16), { label: 'uno', mine: true, auto: true, sendWithoutOk: true, dailyCap: 5, agents: ['x'] })
    expect((await s.view()).inbound[0]).toMatchObject({
      label: 'uno',
      mine: true,
      auto: true,
      sendWithoutOk: true,
      dailyCap: 5,
      agents: ['x']
    })
    await expect(s.updateInbound('0'.repeat(16), { label: 'two' })).rejects.toMatchObject({ code: 'label' })
    expect(isPeerLabel((await s.view()).inbound[0].label)).toBe(true)
  })

  it('view never includes a token or hash and lists unexpired invites', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    const r = await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'p' })
    await s.addOutbound({ serverId: SID_B, label: 'mac', url: 'https://m', token: 'K'.repeat(43), agents: [AGENT], mine: false })
    await s.invite('https://o', { agents: [], auto: false, mine: false })
    const v = await s.view()
    const j = JSON.stringify(v)
    expect(j).not.toContain(r!.token)
    expect(j).not.toContain('K'.repeat(43))
    expect(j).not.toMatch(/hash|sealed|token/i)
    expect(v).toMatchObject({ serverId: await s.serverId(), ownerAllowed: true })
    expect(v.invites).toEqual([{ expiresAt: clock + PEER_CAPS.inviteMs }])
    expect(v.outbound[0]).toMatchObject({ id: SID_B, label: 'mac', url: 'https://m', state: 'ok', agentsAt: null })
  })
})

describe('normalizePeerLabel', () => {
  it('lowercases, dashes, trims, cuts to 24 and falls back to peer', () => {
    expect(normalizePeerLabel('  Mac Studio (home) ')).toBe('mac-studio-home')
    expect(normalizePeerLabel('x'.repeat(40))).toBe('x'.repeat(24))
    expect(normalizePeerLabel('ab-' + 'c'.repeat(30))).toHaveLength(24)
    expect(normalizePeerLabel('###')).toBe('peer')
    expect(normalizePeerLabel('مرحبا')).toBe('peer')
  })
})

describe('damaged or unreadable storage', () => {
  it('a stored hash of the wrong length reads as no match and does not throw', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: [], auto: false, mine: false })
    const r = await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'good' })
    const other = await s.invite('https://o', { agents: [], auto: false, mine: false })
    await s.flush()
    const f = JSON.parse(await text())
    f.inbound.push({ ...f.inbound[0], id: SID_B, label: 'bad', tokenHash: 'ab'.repeat(31) + 'a' })
    f.invites.push({ codeHash: 'ab'.repeat(31) + 'a', agents: [], auto: false, mine: false, expiresAt: clock + 1000 })
    await fs.writeFile(file, JSON.stringify(f))
    const s2 = make()
    expect((await s2.inboundByToken(r!.token))?.id).toBe(SID_A)
    expect(await s2.inboundByToken('nope')).toBeNull()
    expect((await s2.view()).inbound.map((p) => p.id)).toEqual([SID_A])
    expect((await s2.redeem(other.code.split('#')[1], { serverId: SID_B, label: 'x' }))?.inboundId).toBe(SID_B)
    expect(await s2.redeem('y'.repeat(43), { serverId: SID_B, label: 'x' })).toBeNull()
  })

  it('a read error other than a missing file rejects and leaves the file alone', async () => {
    await fs.mkdir(file) // reading a directory fails with EISDIR, not ENOENT
    const s = make()
    await expect(s.serverId()).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(s.view()).rejects.toBeTruthy()
    expect((await fs.stat(file)).isDirectory()).toBe(true)
  })

  // Root reads anything, and Windows chmod cannot take read access away.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
    'an unreadable peers.json (EACCES) is not replaced by a fresh store',
    async () => {
      const first = make()
      const id = await first.serverId()
      await fs.chmod(file, 0o000)
      await expect(make().serverId()).rejects.toMatchObject({ code: 'EACCES' })
      await fs.chmod(file, 0o600)
      expect(JSON.parse(await text()).serverId).toBe(id)
    }
  )

  it('a failed write leaves state unchanged: removeInbound does not revoke in memory only', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    const { token } = (await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' }))!
    const removed: string[] = []
    s.onInboundRemoved((id) => removed.push(id))
    failing.writes = true
    await expect(s.removeInbound(SID_A)).rejects.toThrow('disk full')
    await expect(s.countAsk(SID_A)).rejects.toThrow('disk full')
    await expect(s.updateInbound(SID_A, { label: 'renamed' })).rejects.toThrow('disk full')
    await expect(s.invite('https://o', { agents: [], auto: false, mine: false })).rejects.toThrow('disk full')
    expect(removed).toEqual([])
    failing.writes = false
    expect((await s.view()).inbound[0]).toMatchObject({ label: 'vps' })
    expect((await s.view()).invites).toEqual([])
    expect((await s.inboundByToken(token))?.id).toBe(SID_A)
    expect((await make().inboundByToken(token))?.id).toBe(SID_A)
    // The ask the failed write would have counted was not counted.
    await s.updateInbound(SID_A, { dailyCap: 1 })
    expect(await s.countAsk(SID_A)).toBe(true)
  })

  it('a failed first write leaves no store in memory, and a failed outbound add leaves no token', async () => {
    failing.writes = true
    const s = make()
    await expect(s.serverId()).rejects.toThrow('disk full')
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
    failing.writes = false
    const id = await s.serverId()
    expect(JSON.parse(await text()).serverId).toBe(id)
    failing.writes = true
    await expect(
      s.addOutbound({ serverId: SID_B, label: 'mac', url: 'https://m', token: 'K'.repeat(43), agents: [], mine: false })
    ).rejects.toThrow('disk full')
    expect(await s.outbound()).toEqual([])
    expect(s.secrets()).toEqual([])
    expect(await s.tokenOf(SID_B)).toBeNull()
  })

  it('a rename that lands while a draft that adds the old name is being written reaches the file', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' })
    await s.flush()
    // The write of the draft is in flight when 'eve' (not yet in memory) is renamed.
    failing.onWrite = () => s.renameAgent('eve', 'evelyn')
    await s.updateInbound(SID_A, { agents: ['bob', 'eve'] })
    await s.flush()
    expect(s.exposedAgents()).toEqual(['bob', 'evelyn'])
    expect(JSON.parse(await text()).inbound[0].agents).toEqual(['bob', 'evelyn'])
    expect((await make().view()).inbound[0].agents).toEqual(['bob', 'evelyn'])
  })

  it('a rename that lands during a write is not lost', async () => {
    const s = make()
    const { code } = await s.invite('https://o', { agents: ['bob'], auto: false, mine: false })
    await s.redeem(code.split('#')[1], { serverId: SID_A, label: 'vps' })
    const pending = s.updateInbound(SID_A, { auto: true })
    s.renameAgent('bob', 'robert')
    await pending
    await s.flush()
    expect(s.exposedAgents()).toEqual(['robert'])
    expect(JSON.parse(await text()).inbound[0].agents).toEqual(['robert'])
  })
})

describe('teleport permission', () => {
  it('defaults off, persists both permissions, and revokes them with mine', async () => {
    const s = make()
    const inv = await s.invite('https://b.test', { agents: [], auto: false, mine: true })
    await s.redeem(inv.code.split('#')[1]!, { serverId: SID_A, label: 'a' })
    await s.addOutbound({ serverId: SID_B, label: 'b', url: 'https://b.test', token: 'secret', agents: [], mine: true })
    expect((await s.view()).inbound[0].teleport).toBe(false)
    await s.updateInbound(SID_A, { teleport: true })
    await s.updateOutbound(SID_B, { teleport: true })
    expect((await make().view()).inbound[0].teleport).toBe(true)
    expect((await make().view()).outbound[0].teleport).toBe(true)
    await s.updateInbound(SID_A, { mine: false })
    await s.updateOutbound(SID_B, { mine: false })
    expect((await s.view()).inbound[0].teleport).toBe(false)
    expect((await s.view()).outbound[0].teleport).toBe(false)
    await expect(s.updateInbound(SID_A, { teleport: true })).rejects.toThrow()
    await expect(s.updateOutbound(SID_B, { teleport: true })).rejects.toThrow()
  })
})
