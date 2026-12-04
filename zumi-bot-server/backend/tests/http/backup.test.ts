import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_DOWNLOAD_ROUTE, BACKUP_STATUS_ROUTE, RESTORE_CHUNK_BYTES, RESTORE_UPLOAD_ROUTE } from '@zumibot/shared/backup'
import { RestoreService } from '../../src/core/backup/restoreService'
import { unpackBackup } from '../../src/core/backup/unpackBackup'
import type { BackupRoutes } from '../../src/http/backup'
import { expectTooLarge } from '../support/chatTooLarge'
import { allowGate, startRig, type Rig } from './helpers'

let rig: Rig | null = null
let dir: string
let routes: BackupRoutes
let restore: RestoreService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-backup-http-'))
  const dataDir = join(dir, 'data')
  await mkdir(dataDir, { recursive: true })
  await writeFile(join(dataDir, 'chats.json'), '{"chats":[]}')
  await writeFile(join(dataDir, 'auth.json'), 'SECRET')
  restore = new RestoreService({ dataDir, home: '/h', now: () => 1, busy: () => 0, relaunch: vi.fn(), free: async () => 1e15 })
  routes = { source: { dataDir, claudeDir: join(dir, 'claude'), home: '/h', version: '1.0.0', now: () => 1 }, restore }
})
afterEach(async () => {
  await rig?.close()
  rig = null
  await rm(dir, { recursive: true, force: true })
})

describe('backup routes', () => {
  it('need the session', async () => {
    rig = await startRig({ gate: allowGate(false), backup: routes })
    expect((await fetch(`${rig.base}${BACKUP_DOWNLOAD_ROUTE}`)).status).toBe(401)
    expect((await fetch(`${rig.base}${RESTORE_UPLOAD_ROUTE}?id=x&offset=0`, { method: 'POST', body: 'x' })).status).toBe(401)
  })

  it('streams a backup zip that a restore reads, without the sign-in', async () => {
    rig = await startRig({ backup: routes })
    const res = await fetch(`${rig.base}${BACKUP_DOWNLOAD_ROUTE}`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/zip')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="zumibot-backup-.*\.zip"$/)
    const file = join(dir, 'b.zip')
    await writeFile(file, Buffer.from(await res.arrayBuffer()))
    const stage = join(dir, 'stage')
    const r = await unpackBackup(file, stage, async () => 1e15)
    expect(r.files).toBe(1)
  })

  it('takes upload pieces in order, answers 409 with the size for a wrong offset, 404 for an unknown upload, 413 past a piece', async () => {
    rig = await startRig({ backup: routes })
    const { id } = await restore.start()
    const post = (offset: number, body: string, upload = id) =>
      fetch(`${rig!.base}${RESTORE_UPLOAD_ROUTE}?id=${upload}&offset=${offset}`, { method: 'POST', body })
    let res = await post(0, 'abc')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ size: 3 })
    res = await post(0, 'abc')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ size: 3 })
    expect((await post(0, 'x', '00000000-0000-0000-0000-000000000000')).status).toBe(404)
    expect((await post(-1, 'x')).status).toBe(400)
    await expectTooLarge(post(3, 'x'.repeat(RESTORE_CHUNK_BYTES + 1)))
  })

  it('reports the status', async () => {
    rig = await startRig({ backup: routes })
    const res = await fetch(`${rig.base}${BACKUP_STATUS_ROUTE}`)
    expect(await res.json()).toEqual({ pending: false, last: null })
  })
})
