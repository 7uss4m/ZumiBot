import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { INVITE_MAX } from '@zumibot/shared/invite'
import { InviteStore, INVITES_FILE } from '../../../src/core/invites/inviteStore'

let dir: string
let now: number
let logs: string[]
const store = () => new InviteStore(dir, { now: () => now, log: (l) => logs.push(l) })
const HOUR = 3_600_000
const spec = (chatId = 'c1', expiresIn = HOUR) => ({
  scope: { kind: 'chat' as const, chatId },
  guestName: 'Sam',
  expiresAt: now + expiresIn,
  spendCapUsd: null,
  allowPlans: false
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-invites-'))
  now = 1_000_000
  logs = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('InviteStore', () => {
  it('creates an invite whose token is never written, only its hash, in a 0600 file', async () => {
    const s = store()
    const { invite, token } = await s.create(spec())
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(invite.tokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(invite.spentUsd).toBe(0)
    expect(invite.createdAt).toBe(now)
    const text = await readFile(join(dir, INVITES_FILE), 'utf8')
    expect(text).not.toContain(token)
    expect(text).toContain(invite.tokenHash)
    // Windows has no mode bits.
    if (process.platform !== 'win32') expect((await stat(join(dir, INVITES_FILE))).mode & 0o777).toBe(0o600)
  })

  it('finds a live invite by its token, and not by a wrong one', async () => {
    const s = store()
    const { invite, token } = await s.create(spec())
    expect(s.byToken(token)?.id).toBe(invite.id)
    expect(s.byToken(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull()
    expect(s.byToken(invite.tokenHash)).toBeNull()
    expect(s.get(invite.id)?.id).toBe(invite.id)
  })

  it('an expired invite opens nothing and leaves the list', async () => {
    const s = store()
    const { invite, token } = await s.create(spec())
    now += HOUR
    expect(s.byToken(token)).toBeNull()
    expect(s.get(invite.id)).toBeNull()
    expect(s.list()).toEqual([])
  })

  it('revoke turns an invite off at once', async () => {
    const s = store()
    const { invite, token } = await s.create(spec())
    expect(await s.revoke(invite.id)).toBe(true)
    expect(s.byToken(token)).toBeNull()
    expect(s.get(invite.id)).toBeNull()
    expect(await s.revoke(invite.id)).toBe(false)
    expect(await s.revoke('nope')).toBe(false)
  })

  it('revokeWhere revokes the matching live invites and returns their ids', async () => {
    const s = store()
    const a = await s.create(spec('c1'))
    const b = await s.create(spec('c1'))
    const c = await s.create(spec('c2'))
    const ids = await s.revokeWhere((i) => i.scope.kind === 'chat' && i.scope.chatId === 'c1')
    expect(ids.sort()).toEqual([a.invite.id, b.invite.id].sort())
    expect(s.list().map((i) => i.id)).toEqual([c.invite.id])
  })

  it('a revoke survives a reload: still off, and still on file with revokedAt', async () => {
    const s = store()
    const { invite, token } = await s.create(spec())
    await s.revoke(invite.id)
    const again = store()
    await again.load()
    expect(again.byToken(token)).toBeNull()
    expect(again.get(invite.id)).toBeNull()
    const items = (JSON.parse(await readFile(join(dir, INVITES_FILE), 'utf8')) as { items: { id: string; revokedAt?: number }[] }).items
    expect(items.find((i) => i.id === invite.id)?.revokedAt).toBe(now)
  })

  it('a revokeWhere survives a reload for the invites it hit only', async () => {
    const s = store()
    const a = await s.create(spec('c1'))
    const b = await s.create(spec('c2'))
    await s.revokeWhere((i) => i.scope.kind === 'chat' && i.scope.chatId === 'c1')
    const again = store()
    await again.load()
    expect(again.byToken(a.token)).toBeNull()
    expect(again.get(a.invite.id)).toBeNull()
    expect(again.byToken(b.token)?.id).toBe(b.invite.id)
    const items = (JSON.parse(await readFile(join(dir, INVITES_FILE), 'utf8')) as { items: { id: string; revokedAt?: number }[] }).items
    expect(items.find((i) => i.id === a.invite.id)?.revokedAt).toBe(now)
    expect(items.find((i) => i.id === b.invite.id)?.revokedAt).toBeUndefined()
  })

  it('lists live invites newest first, as copies', async () => {
    const s = store()
    const a = await s.create(spec('c1'))
    now += 1000
    const b = await s.create(spec('c2'))
    const list = s.list()
    expect(list.map((i) => i.id)).toEqual([b.invite.id, a.invite.id])
    list[0]!.spentUsd = 99
    expect(s.list()[0]!.spentUsd).toBe(0)
  })

  it('keeps invites, and their token lookup, across a reload', async () => {
    const { invite, token } = await store().create(spec())
    const again = store()
    await again.load()
    expect(again.list().map((i) => i.id)).toEqual([invite.id])
    expect(again.byToken(token)?.id).toBe(invite.id)
  })

  it('refuses the 51st live invite', async () => {
    const s = store()
    for (let i = 0; i < INVITE_MAX; i++) await s.create(spec(`c${i}`))
    await expect(s.create(spec('extra'))).rejects.toThrow('Too many live invites (50)')
  })

  it('revoked and expired invites do not count toward the cap', async () => {
    const s = store()
    const first = await s.create(spec('c0'))
    for (let i = 1; i < INVITE_MAX; i++) await s.create(spec(`c${i}`))
    await s.revoke(first.invite.id)
    await expect(s.create(spec('again'))).resolves.toBeDefined()
  })

  it('an unreadable file reads as no invites and says so without its content', async () => {
    await writeFile(join(dir, INVITES_FILE), '{nope')
    const s = store()
    await s.load()
    expect(s.list()).toEqual([])
    expect(logs).toEqual(['invites: file was not readable, every invite is off'])
  })

  it('drops malformed entries on load', async () => {
    const good = await store().create(spec())
    const file = join(dir, INVITES_FILE)
    const body = JSON.parse(await readFile(file, 'utf8')) as { items: unknown[] }
    body.items.push({ id: 'x', tokenHash: 'not-a-hash' })
    await writeFile(file, JSON.stringify(body))
    const s = store()
    await s.load()
    expect(s.list().map((i) => i.id)).toEqual([good.invite.id])
  })

  it('sweep drops expired invites and revoked ones older than a day', async () => {
    const s = store()
    const expired = await s.create(spec('c1', HOUR))
    const revoked = await s.create(spec('c2', 7 * 24 * HOUR))
    const kept = await s.create(spec('c3', 7 * 24 * HOUR))
    await s.revoke(revoked.invite.id)
    now += HOUR
    await s.sweep()
    let ids = (JSON.parse(await readFile(join(dir, INVITES_FILE), 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id)
    expect(ids.sort()).toEqual([revoked.invite.id, kept.invite.id].sort()) // the revoke is fresh: still on file
    expect(ids).not.toContain(expired.invite.id)
    now += 24 * HOUR
    await s.sweep()
    ids = (JSON.parse(await readFile(join(dir, INVITES_FILE), 'utf8')) as { items: { id: string }[] }).items.map((i) => i.id)
    expect(ids).toEqual([kept.invite.id])
  })

  it('addSpend accumulates and persists', async () => {
    const s = store()
    const { invite } = await s.create(spec())
    expect((await s.addSpend(invite.id, 0.25))?.spentUsd).toBe(0.25)
    expect((await s.addSpend(invite.id, 0.5))?.spentUsd).toBe(0.75)
    expect(s.get(invite.id)?.spentUsd).toBe(0.75)
    const again = store()
    await again.load()
    expect(again.get(invite.id)?.spentUsd).toBe(0.75)
    expect(await s.addSpend('nope', 1)).toBeNull()
  })

  it('addSpend ignores amounts that would corrupt the file', async () => {
    const s = store()
    const { invite } = await s.create(spec())
    await s.addSpend(invite.id, Number.NaN)
    await s.addSpend(invite.id, -1)
    expect(s.get(invite.id)?.spentUsd).toBe(0)
  })
})
