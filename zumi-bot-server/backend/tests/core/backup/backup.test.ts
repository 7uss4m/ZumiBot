import { execFileSync } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_MANIFEST, BACKUP_TEXT } from '@zumibot/shared/backup'
import { applyPendingRestore, readRestoreResult } from '../../../src/core/backup/applyRestore'
import { claudeIncluded, keptHere, safeRelPath } from '../../../src/core/backup/backupScope'
import { RestoreService } from '../../../src/core/backup/restoreService'
import { stagePathOf, unpackBackup } from '../../../src/core/backup/unpackBackup'
import { writeBackup } from '../../../src/core/backup/writeBackup'
import { ZipWriter } from '../../../src/core/backup/zipWriter'

let root: string
const BIG = 1e15

// One result write can be made to fail, as a crash between the data swap and the end would.
const failResultWrite = vi.hoisted(() => ({ on: false }))
vi.mock('../../../src/core/fsutil', async (orig) => {
  const real = await orig<typeof import('../../../src/core/fsutil')>()
  return {
    ...real,
    writeFileAtomic: async (path: string, ...rest: [string | Uint8Array, number?]) => {
      if (failResultWrite.on && path.endsWith('restore-result.json')) {
        failResultWrite.on = false
        throw new Error('crash')
      }
      return real.writeFileAtomic(path, ...rest)
    }
  }
})

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

async function zipTo(file: string, fill: (z: ZipWriter) => Promise<void>): Promise<void> {
  const out = createWriteStream(file)
  const z = new ZipWriter(out)
  await fill(z)
  await z.finish()
  out.end()
  await finished(out)
}

async function makeBackup(data: string, claude: string, file: string, home = '/home/a'): Promise<void> {
  const out = createWriteStream(file)
  await writeBackup(out, { dataDir: data, claudeDir: claude, home, version: '0.4.4', now: () => 1_700_000_000_000 })
  out.end()
  await finished(out)
}

async function filesUnder(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = []
  let names: string[]
  try {
    names = await readdir(join(dir, rel), { withFileTypes: true }).then((d) => d.map((x) => (x.isDirectory() ? `${x.name}/` : x.name)))
  } catch {
    return out
  }
  for (const n of names.sort()) {
    if (n.endsWith('/')) out.push(...(await filesUnder(dir, `${rel}${n}`)))
    else out.push(`${rel}${n}`)
  }
  return out
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'zb-backup-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('backupScope', () => {
  it('keeps the portal restore token local', () => {
    expect(keptHere('host-desktops')).toBe(true)
  })
  it('keeps proofs local', () => {
    expect(keptHere('proofs')).toBe(true)
  })
  it('keeps this machine’s own files out', () => {
    for (const top of [
      'auth.json',
      'Auth.JSON',
      'jev.json',
      'local.json',
      'voice.json',
      'audit',
      'processes',
      'browsers',
      'notify-vapid.json',
      'channel-tokens.json',
      'peers.json',
      'web-pick.json',
      'peer-chats',
      'night-shift.json',
      'remembering.json',
      'Remembering.JSON',
      'terminals.json',
      'restore',
      'vault.key',
      'before-restore-20260101-000000'
    ])
      expect(keptHere(top)).toBe(true)
    for (const top of [
      'chats',
      'chats.json',
      'todos.json',
      'vault.json',
      'settings.json',
      'attachments',
      'routines.json',
      'workflows.json',
      'miniapps.json',
      'miniapps-state',
      'miniapps-data',
      'whiteboards',
      'quiet-hours.json',
      // The website embeds (their keys and caps) go with a backup, so a restore brings the widgets back.
      'embeds.json'
    ])
      expect(keptHere(top)).toBe(false)
  })
  it('keeps the quiet-hours summary mark here but backs up the shared schedule', () => {
    expect(keptHere('quiet-summary.json')).toBe(true)
    expect(keptHere('Quiet-Summary.JSON')).toBe(true)
    expect(keptHere('quiet-hours.json')).toBe(false)
  })
  it('carries the Claude setup and session logs, never credentials or throwaway folders', () => {
    expect(claudeIncluded('agents/a.md')).toBe(true)
    expect(claudeIncluded('skills/x/SKILL.md')).toBe(true)
    expect(claudeIncluded('projects/-home-a-repo/s.jsonl')).toBe(true)
    expect(claudeIncluded('CLAUDE.md')).toBe(true)
    expect(claudeIncluded('.credentials.json')).toBe(false)
    expect(claudeIncluded('settings.json')).toBe(false)
    expect(claudeIncluded('skills/synced/x.md')).toBe(false)
    expect(claudeIncluded('skills/.trash/x.md')).toBe(false)
    expect(claudeIncluded('projects/-tmp-e2e/s.jsonl')).toBe(false)
    expect(claudeIncluded('agents')).toBe(false)
  })
  it('refuses paths that leave the folder', () => {
    for (const p of ['../x', 'a/../b', '/etc/passwd', 'a\\b', 'C:/x', 'a//b', './a', '']) expect(safeRelPath(p)).toBe(false)
    expect(safeRelPath('a/b.json')).toBe(true)
  })
})

describe('writeBackup and unpackBackup', () => {
  it('round-trips the data folder and ~/.claude, leaving out what stays on this machine', async () => {
    const data = join(root, 'data')
    const claude = join(root, 'claude')
    await put(join(data, 'chats.json'), JSON.stringify({ chats: [{ id: 'a' }, { id: 'b' }] }))
    await put(join(data, 'chats', 'a.json'), '[1]')
    await put(join(data, 'vault.json'), '{}')
    await put(join(data, 'auth.json'), 'SECRET')
    await put(join(data, 'audit', 'audit-1.jsonl'), 'log')
    await put(join(data, 'processes', 'index.json'), '{}')
    await put(join(data, 'host-desktops', 'portal.json'), '{"token":"restore-token"}')
    await put(join(claude, 'agents', 'helper.md'), '---\nname: helper\n---')
    await put(join(claude, 'skills', 'synced', 'x.md'), 'no')
    await put(join(claude, 'projects', '-home-a', 's.jsonl'), '{"x":1}\n')
    await put(join(claude, 'projects', '-tmp-x', 's.jsonl'), 'no')
    await put(join(claude, '.credentials.json'), 'TOKEN')
    await put(join(claude, 'CLAUDE.md'), '# me')
    const file = join(root, 'b.zip')
    await makeBackup(data, claude, file)

    const stage = join(root, 'stage')
    const r = await unpackBackup(file, stage, async () => BIG)
    expect(r.manifest).toMatchObject({ format: 1, version: '0.4.4', home: '/home/a', createdAt: 1_700_000_000_000 })
    expect(await filesUnder(stage)).toEqual([
      'claude/CLAUDE.md',
      'claude/agents/helper.md',
      'claude/projects/-home-a/s.jsonl',
      'data/chats.json',
      'data/chats/a.json',
      'data/vault.json'
    ])
    expect(await readFile(join(stage, 'data/chats/a.json'), 'utf8')).toBe('[1]')
  })

  it.skipIf(!existsSync('/usr/bin/unzip'))('writes a zip that unzip reads', async () => {
    const data = join(root, 'data')
    await put(join(data, 'chats.json'), 'x'.repeat(100_000))
    const file = join(root, 'b.zip')
    await makeBackup(data, join(root, 'none'), file)
    const out = execFileSync('/usr/bin/unzip', ['-t', file]).toString()
    expect(out).toContain('No errors detected')
  })

  it.skipIf(process.platform === 'win32')('skips links in the data folder and follows them in ~/.claude', async () => {
    const data = join(root, 'data')
    const claude = join(root, 'claude')
    const outside = join(root, 'outside')
    await put(join(outside, 'secret.txt'), 'no')
    await put(join(outside, 'agents', 'linked.md'), 'yes')
    await put(join(data, 'chats.json'), '{}')
    await symlink(join(outside, 'secret.txt'), join(data, 'link.txt'))
    await mkdir(claude, { recursive: true })
    await symlink(join(outside, 'agents'), join(claude, 'agents'))
    const file = join(root, 'b.zip')
    await makeBackup(data, claude, file)
    const stage = join(root, 'stage')
    await unpackBackup(file, stage, async () => BIG)
    expect(await filesUnder(stage)).toEqual(['claude/agents/linked.md', 'data/chats.json'])
  })

  it('refuses a zip without the manifest first, a newer format, and too little disk', async () => {
    const plain = join(root, 'plain.zip')
    await zipTo(plain, (z) => z.addBuffer('data/chats.json', Buffer.from('{}'), new Date()))
    await expect(unpackBackup(plain, join(root, 's1'), async () => BIG)).rejects.toThrow(BACKUP_TEXT.notBackup)

    const newer = join(root, 'newer.zip')
    await zipTo(newer, (z) => z.addBuffer(BACKUP_MANIFEST, Buffer.from(JSON.stringify({ format: 99 })), new Date()))
    await expect(unpackBackup(newer, join(root, 's2'), async () => BIG)).rejects.toThrow(BACKUP_TEXT.newerFormat)

    const ok = join(root, 'ok.zip')
    await makeBackup(join(root, 'none'), join(root, 'none'), ok)
    await expect(unpackBackup(ok, join(root, 's3'), async () => 0)).rejects.toThrow(BACKUP_TEXT.noSpace)

    await writeFile(join(root, 'junk.zip'), 'not a zip')
    await expect(unpackBackup(join(root, 'junk.zip'), join(root, 's4'), async () => BIG)).rejects.toThrow(BACKUP_TEXT.damaged)
  })

  it('never writes outside the stage, nor what this server keeps its own', async () => {
    const file = join(root, 'evil.zip')
    const manifest = JSON.stringify({ format: 1, createdAt: 1, version: 'x', home: '/h' })
    await zipTo(file, async (z) => {
      await z.addBuffer(BACKUP_MANIFEST, Buffer.from(manifest), new Date())
      await z.addBuffer('data/auth.json', Buffer.from('mine'), new Date())
      await z.addBuffer('claude/.credentials.json', Buffer.from('t'), new Date())
      await z.addBuffer('other/x', Buffer.from('t'), new Date())
      await z.addBuffer('data/todos.json', Buffer.from('[]'), new Date())
    })
    const stage = join(root, 'stage')
    await unpackBackup(file, stage, async () => BIG)
    expect(await filesUnder(stage)).toEqual(['data/todos.json'])
    // yauzl itself refuses a `..` name (strictFileNames); stagePathOf is the second guard.
    const entry = (fileName: string, type = 0o100000) => ({ fileName, externalFileAttributes: (type | 0o644) << 16, versionMadeBy: 3 << 8 })
    expect(stagePathOf(entry('data/../x'))).toBeNull()
    expect(stagePathOf(entry('data/a/'))).toBeNull()
    expect(stagePathOf(entry('data/link', 0o120000))).toBeNull()
    expect(stagePathOf(entry('data/Auth.json'))).toBeNull() // a case-insensitive disk would land it on auth.json
    expect(stagePathOf(entry('data/chats.json'))).toBe('data/chats.json')
  })
})

describe('RestoreService and applyPendingRestore', () => {
  async function setup() {
    const src = join(root, 'src')
    await put(join(src, 'data', 'chats.json'), JSON.stringify({ chats: [{ id: 'restored' }] }))
    await put(join(src, 'data', 'todos.json'), 'from-backup')
    await put(join(src, 'claude', 'agents', 'a.md'), 'backup a')
    await put(join(src, 'claude', 'agents', 'b.md'), 'backup b')
    const zip = join(root, 'b.zip')
    await makeBackup(join(src, 'data'), join(src, 'claude'), zip)

    const dataDir = join(root, 'data')
    const claudeDir = join(root, 'claude')
    await put(join(dataDir, 'chats.json'), JSON.stringify({ chats: [{ id: 'old' }] }))
    await put(join(dataDir, 'routines.json'), 'old routines')
    await put(join(dataDir, 'auth.json'), 'this machine sign-in')
    await put(join(dataDir, 'audit', 'audit-1.jsonl'), 'this machine log')
    await put(join(claudeDir, 'agents', 'a.md'), 'mine a')
    await put(join(claudeDir, 'agents', 'only-here.md'), 'mine only')
    const relaunch = vi.fn()
    let busy = 0
    const svc = new RestoreService({ dataDir, home: '/home/a', now: () => 5, busy: () => busy, relaunch, free: async () => BIG })
    return { svc, zip, dataDir, claudeDir, relaunch, setBusy: (n: number) => (busy = n) }
  }

  async function upload(svc: RestoreService, zip: string, piece = 1000): Promise<string> {
    const { id } = await svc.start()
    const bytes = await readFile(zip)
    for (let at = 0; at < bytes.length; at += piece) {
      expect(await svc.append(id, at, bytes.subarray(at, at + piece))).toEqual({ size: Math.min(at + piece, bytes.length), appended: true })
    }
    return id
  }

  it('uploads in pieces, answers a wrong offset with its size, and summarises the backup', async () => {
    const { svc, zip } = await setup()
    const { id } = await svc.start()
    const bytes = await readFile(zip)
    expect(await svc.append(id, 0, bytes.subarray(0, 10))).toEqual({ size: 10, appended: true })
    expect(await svc.append(id, 0, bytes.subarray(0, 10))).toEqual({ size: 10, appended: false }) // sent twice: not appended again
    expect(await svc.append(id, 10, bytes.subarray(10))).toEqual({ size: bytes.length, appended: true })
    expect(await svc.append('00000000-0000-0000-0000-000000000000', 0, bytes)).toBeNull()
    const s = await svc.inspect(id)
    expect(s).toMatchObject({ id, version: '0.4.4', home: '/home/a', sameHome: true, chats: 1, agents: 2, files: 4 })
  })

  it('asks while replies run, then restores at the next start: data replaced, own files kept, ~/.claude merged', async () => {
    const { svc, zip, relaunch, setBusy } = await setup()
    const id = await upload(svc, zip)
    await svc.inspect(id)
    // Only the relaunch delay: file streams need real timers.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      setBusy(2)
      expect(await svc.restore(id, { force: false })).toEqual({ busy: 2 })
      expect(await svc.restore(id, { force: true })).toEqual({ started: true })
      expect((await svc.status()).pending).toBe(true)
      vi.advanceTimersByTime(300)
      expect(relaunch).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
    const dataDir = join(root, 'data')
    const claudeDir = join(root, 'claude')
    const result = await applyPendingRestore({ dataDir, claudeDir, now: () => new Date(2026, 0, 2, 3, 4, 5).getTime(), out: () => {} })
    expect(result).toMatchObject({ ok: true, aside: 'before-restore-20260102-030405' })
    expect(result?.error).toBeUndefined()
    expect(JSON.parse(await readFile(join(dataDir, 'chats.json'), 'utf8')).chats[0].id).toBe('restored')
    expect(await readFile(join(dataDir, 'todos.json'), 'utf8')).toBe('from-backup')
    expect(existsSync(join(dataDir, 'routines.json'))).toBe(false)
    expect(await readFile(join(dataDir, 'auth.json'), 'utf8')).toBe('this machine sign-in')
    expect(await readFile(join(dataDir, 'audit', 'audit-1.jsonl'), 'utf8')).toBe('this machine log')
    const aside = join(dataDir, 'before-restore-20260102-030405')
    expect(await readFile(join(aside, 'routines.json'), 'utf8')).toBe('old routines')
    expect(await readFile(join(claudeDir, 'agents', 'a.md'), 'utf8')).toBe('backup a')
    expect(await readFile(join(claudeDir, 'agents', 'b.md'), 'utf8')).toBe('backup b')
    expect(await readFile(join(claudeDir, 'agents', 'only-here.md'), 'utf8')).toBe('mine only')
    expect(await readFile(join(aside, 'claude', 'agents', 'a.md'), 'utf8')).toBe('mine a')
    expect(existsSync(join(dataDir, 'restore'))).toBe(false)
    expect(await readRestoreResult(dataDir)).toEqual(result)
  })

  it('a start with no restore waiting removes uploads a restart cut short and changes nothing', async () => {
    const { svc, zip, dataDir, claudeDir } = await setup()
    await upload(svc, zip)
    expect(await applyPendingRestore({ dataDir, claudeDir, now: () => 1, out: () => {} })).toBeNull()
    expect(existsSync(join(dataDir, 'restore'))).toBe(false)
    expect(JSON.parse(await readFile(join(dataDir, 'chats.json'), 'utf8')).chats[0].id).toBe('old')
  })

  it('refuses to restore an upload that was never inspected, and a made-up id', async () => {
    const { svc, zip } = await setup()
    const id = await upload(svc, zip)
    await expect(svc.restore(id, { force: true })).rejects.toThrow(BACKUP_TEXT.gone)
    await expect(svc.inspect('../../etc')).rejects.toThrow(BACKUP_TEXT.gone)
  })

  async function pending(svc: RestoreService, zip: string): Promise<void> {
    const id = await upload(svc, zip)
    await svc.inspect(id)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      await svc.restore(id, { force: true })
    } finally {
      vi.useRealTimers()
    }
  }

  it('finishes a restore a crash cut short, without swapping the data a second time', async () => {
    const { svc, zip, dataDir, claudeDir } = await setup()
    await pending(svc, zip)
    const deps = { dataDir, claudeDir, now: () => 1, out: () => {} }
    failResultWrite.on = true
    await expect(applyPendingRestore(deps)).rejects.toThrow('crash')
    const again = await applyPendingRestore(deps)
    expect(again).toMatchObject({ ok: true })
    expect(again?.error).toBeUndefined()
    expect(JSON.parse(await readFile(join(dataDir, 'chats.json'), 'utf8')).chats[0].id).toBe('restored')
    const asides = (await readdir(dataDir)).filter((n) => n.startsWith('before-restore-'))
    expect(asides).toHaveLength(1)
    expect(await readFile(join(dataDir, asides[0]!, 'routines.json'), 'utf8')).toBe('old routines')
    // The second run kept this machine's own copy aside, not the file the first run had already put in place.
    expect(await readFile(join(dataDir, asides[0]!, 'claude', 'agents', 'a.md'), 'utf8')).toBe('mine a')
    expect(await readFile(join(claudeDir, 'agents', 'a.md'), 'utf8')).toBe('backup a')
  })

  it('puts the data back when the swap fails, and never deletes what it could not move back', async () => {
    const { svc, zip, dataDir, claudeDir } = await setup()
    await pending(svc, zip)
    const { id } = JSON.parse(await readFile(join(dataDir, 'restore', 'pending.json'), 'utf8')) as { id: string }
    // An aside folder that already holds a name the swap needs: the move refuses rather than overwrite it.
    await put(join(dataDir, 'before-restore-x', 'routines.json'), 'someone else')
    await writeFile(
      join(dataDir, 'restore', 'applying.json'),
      JSON.stringify({ id, aside: 'before-restore-x', staged: ['chats.json', 'todos.json'] })
    )
    const r = await applyPendingRestore({ dataDir, claudeDir, now: () => 1, out: () => {} })
    expect(r).toMatchObject({ ok: false, error: BACKUP_TEXT.undoFailed, aside: 'before-restore-x' })
    expect(JSON.parse(await readFile(join(dataDir, 'chats.json'), 'utf8')).chats[0].id).toBe('old')
    expect(await readFile(join(dataDir, 'routines.json'), 'utf8')).toBe('old routines')
    expect(existsSync(join(dataDir, 'todos.json'))).toBe(false)
    expect(await readFile(join(dataDir, 'before-restore-x', 'routines.json'), 'utf8')).toBe('someone else')
    expect(await readFile(join(claudeDir, 'agents', 'a.md'), 'utf8')).toBe('mine a')
  })

  it.skipIf(process.platform === 'win32')('writes through a linked agent file, keeping the link and its old text', async () => {
    const { svc, zip, dataDir, claudeDir } = await setup()
    const dotfiles = join(root, 'dotfiles', 'a.md')
    await put(dotfiles, 'dotfiles a')
    await rm(join(claudeDir, 'agents', 'a.md'))
    await symlink(dotfiles, join(claudeDir, 'agents', 'a.md'))
    await pending(svc, zip)
    const r = await applyPendingRestore({ dataDir, claudeDir, now: () => 1, out: () => {} })
    expect(r?.error).toBeUndefined()
    expect((await lstat(join(claudeDir, 'agents', 'a.md'))).isSymbolicLink()).toBe(true)
    expect(await readFile(dotfiles, 'utf8')).toBe('backup a')
    expect(await readFile(join(dataDir, r!.aside!, 'claude', 'agents', 'a.md'), 'utf8')).toBe('dotfiles a')
  })

  it('removes a failed inspection’s stage and upload', async () => {
    const { svc, dataDir } = await setup()
    const { id } = await svc.start()
    await svc.append(id, 0, Buffer.from('not a zip'))
    await expect(svc.inspect(id)).rejects.toThrow(BACKUP_TEXT.damaged)
    expect(await filesUnder(join(dataDir, 'restore'))).toEqual([])
  })
})
