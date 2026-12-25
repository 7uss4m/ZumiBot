import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TELEPORT_TEXT } from '@zumibot/shared/teleport'
import { ZipWriter } from '../../../src/core/backup/zipWriter'
import { parseManifest, readPackage, readParts, sha256Of, writePackage, type PackageManifest } from '../../../src/core/teleport/package'

let dir: string
const SHA = 'a'.repeat(40)
const SNAP = 'b'.repeat(64)
const manifest: PackageManifest = {
  v: 1,
  id: 'trip-1',
  chatId: 'chat-1',
  chat: { agentName: 'helper', title: 'T', createdAt: 1, updatedAt: 2, sessionId: 's1' },
  cwd: '/home/a/repo',
  homeRel: 'repo',
  roots: ['/home/a/repo'],
  folder: { kind: 'repo', index: SHA, work: SHA, head: SHA, branch: 'main', sub: '', ownBranch: false }
}
const parts = {
  items: [{ type: 'user' as const, id: 'u1', text: 'hi', ts: 1 }],
  versions: { u1: { current: 0, list: [null, { user: { type: 'user' as const, id: 'u0', text: 'x', ts: 1 }, tail: [] }] } },
  side: [],
  dispatch: { v: 1 as const, entries: [] }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'teleport-package-'))
  await mkdir(join(dir, 'att/f1'), { recursive: true })
  await writeFile(join(dir, 'att/f1/my photo é.png'), 'png')
  await mkdir(join(dir, 'snap'))
  await writeFile(join(dir, 'snap', SNAP), 'before')
  await writeFile(join(dir, 'snap/leftover.tmp'), 'junk')
  await mkdir(join(dir, 'proj/s1/subagents'), { recursive: true })
  await writeFile(join(dir, 'proj/s1.jsonl'), '{}\n')
  await writeFile(join(dir, 'proj/s1/subagents/a.jsonl'), '{"a":1}\n')
  await writeFile(join(dir, 'objects.pack'), 'PACK')
  await mkdir(join(dir, 'repo/conf'), { recursive: true })
  await writeFile(join(dir, 'repo/conf/.env'), 'A=1')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const sources = () => ({
  parts,
  whiteboard: join(dir, 'no-board.json'),
  attachmentsDir: join(dir, 'att'),
  snapshotsDir: join(dir, 'snap'),
  sessions: new Map([['s1', join(dir, 'proj/s1.jsonl')]]),
  pack: join(dir, 'objects.pack'),
  ignored: { root: join(dir, 'repo'), paths: ['conf/.env'] }
})

async function zipOf(entries: [string, string][]): Promise<string> {
  const file = join(dir, 'bad.zip')
  await rm(file, { force: true })
  const out = createWriteStream(file)
  const zip = new ZipWriter(out)
  for (const [name, body] of entries) await zip.addBuffer(name, Buffer.from(body), new Date())
  await zip.finish()
  out.end()
  await finished(out)
  return file
}
const whole = (m: unknown = manifest): [string, string][] => [
  ['teleport.json', JSON.stringify(m)],
  ['chat/items.json', '[]'],
  ['chat/versions.json', '{}'],
  ['chat/btw.json', '[]'],
  ['chat/dispatch.json', '{"v":1,"entries":[]}'],
  ['git/objects.pack', 'PACK']
]

describe('chat package', () => {
  it('carries every part and nothing else', async () => {
    const file = join(dir, 'chat.zip')
    const made = await writePackage(file, manifest, sources())
    expect(made.sha256).toBe(await sha256Of(file))
    const stage = join(dir, 'stage')
    expect(await readPackage(file, stage)).toEqual(manifest)
    expect(await readParts(stage)).toEqual(parts)
    const read = (p: string) => readFile(join(stage, p), 'utf8')
    expect(await read('attachments/f1/my photo é.png')).toBe('png')
    expect(await readdir(join(stage, 'snapshots'))).toEqual([SNAP])
    expect(await read('sessions/s1.jsonl')).toBe('{}\n')
    expect(await read('sessions/s1/subagents/a.jsonl')).toBe('{"a":1}\n')
    expect(await read('git/objects.pack')).toBe('PACK')
    expect(await read('ignored/conf/.env')).toBe('A=1')
  })

  it('leaves no file when a ticked file is gone or became a link', async () => {
    const file = join(dir, 'chat.zip')
    await rm(join(dir, 'repo/conf/.env'))
    await expect(writePackage(file, manifest, sources())).rejects.toThrow(TELEPORT_TEXT.changed)
    await symlink('/etc/hostname', join(dir, 'repo/conf/.env'))
    await expect(writePackage(file, manifest, sources())).rejects.toThrow(TELEPORT_TEXT.changed)
    await expect(readFile(file)).rejects.toThrow()
  })

  it.each([
    ['an unknown name', [...whole(), ['settings.json', '{}']]],
    ['a path out of the stage', [...whole(), ['ignored/../../x', '']]],
    ['the same name twice', [...whole(), ['chat/items.json', '[]']]],
    ['names one disk holds as one', [...whole(), ['ignored/a', ''], ['ignored/A', '']]],
    ['a missing part', whole().filter(([n]) => n !== 'chat/items.json')],
    ['a folder without its objects', whole().filter(([n]) => n !== 'git/objects.pack')],
    ['no manifest first', whole().reverse()],
    ['a chat field that must not travel', whole({ ...manifest, chat: { ...manifest.chat, allowRules: ['Bash(rm:*)'] } })],
    ['another version', whole({ ...manifest, v: 2 })]
  ] as [string, [string, string][]][])('refuses %s', async (_n, entries) => {
    const stage = join(dir, 'stage')
    await expect(readPackage(await zipOf(entries), stage)).rejects.toThrow(TELEPORT_TEXT.damaged)
    await expect(readdir(stage)).rejects.toThrow()
  })

  it('refuses a cut file and a full disk', async () => {
    const file = join(dir, 'chat.zip')
    await writePackage(file, manifest, sources())
    const raw = await readFile(file)
    await writeFile(join(dir, 'cut.zip'), raw.subarray(0, raw.length - 40))
    await expect(readPackage(join(dir, 'cut.zip'), join(dir, 's1'))).rejects.toThrow(TELEPORT_TEXT.damaged)
    await expect(readPackage(file, join(dir, 's2'), async () => 10)).rejects.toThrow(TELEPORT_TEXT.disk)
  })

  it('refuses items that are not items', async () => {
    const stage = join(dir, 'stage')
    await readPackage(await zipOf(whole().map(([n, b]) => (n === 'chat/items.json' ? [n, '[{"id":1}]'] : [n, b]))), stage)
    await expect(readParts(stage)).rejects.toThrow(TELEPORT_TEXT.damaged)
  })

  it('checks the manifest', () => {
    expect(parseManifest(manifest)).toEqual(manifest)
    expect(parseManifest({ ...manifest, folder: { ...manifest.folder, sub: '../x' } })).toBeNull()
    expect(parseManifest({ ...manifest, chat: { ...manifest.chat, permissionMode: 'bypassPermissions' } })).toBeNull()
    expect(parseManifest({ ...manifest, chat: { ...manifest.chat, sessionId: '../s' } })).toBeNull()
  })
})
