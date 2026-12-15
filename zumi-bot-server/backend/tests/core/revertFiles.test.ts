import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RESTORE_REFUSALS } from '@zumibot/shared/fileRestore'
import type { FileChange } from '@zumibot/shared/files'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { type RestoreDeps } from '../../src/core/files/restoreFile'
import { previewRevert, revertFiles } from '../../src/core/files/revertFiles'
import { SnapshotStore } from '../../src/core/files/snapshotStore'

type NoticeItem = Extract<ChatItem, { type: 'notice' }>

let dir: string
let snapshots: SnapshotStore
let items: ChatItem[]
let meta: ChatMeta
let trashed: string[]
let recorded: NoticeItem[]
let claimed: number
let released: number
let deps: RestoreDeps

const CHAT = 'c1'
const kept = async (text: string): Promise<string> => ((await snapshots.put(CHAT, text)) as { id: string }).id

const tool = (id: string, ts: number, changes: FileChange[]): ChatItem =>
  ({
    type: 'tool',
    id,
    name: 'Edit',
    input: {},
    result: 'ok',
    isError: false,
    blocked: false,
    ts,
    changes
  }) as ChatItem

const replyEnd = (id: string, ts: number): ChatItem =>
  ({
    type: 'assistant',
    id,
    text: 'done',
    ts,
    end: { session: 's1', at: id }
  }) as ChatItem

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'revert-'))
  snapshots = new SnapshotStore(join(dir, 'snaps'))
  items = []
  trashed = []
  recorded = []
  claimed = 0
  released = 0
  meta = { id: CHAT, cwd: join(dir, 'work'), inFlight: false } as ChatMeta
  await fs.mkdir(meta.cwd)
  deps = {
    chat: async (id) => (id === CHAT ? meta : null),
    items: async () => items,
    snapshots,
    home: dir,
    readFile: (p) => fs.readFile(p),
    trash: async (p) => {
      trashed.push(p)
      await fs.rm(p)
    },
    claim: () => {
      claimed++
      return {
        release: () => {
          released++
        }
      }
    },
    record: async (_chatId, notice) => {
      recorded.push(notice)
      items = [...items, notice]
    },
    log: () => {}
  }
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('revertFiles & previewRevert', () => {
  it('reverts every file of the last reply and records one notice', async () => {
    const a = join(meta.cwd, 'a.txt')
    const b = join(meta.cwd, 'b.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    const a2 = await kept('a2')
    const b0 = await kept('b0')
    const b1 = await kept('b1')
    await fs.writeFile(a, 'a2')
    await fs.writeFile(b, 'b1')

    items = [
      tool('t1', 1, [{ id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 }]),
      replyEnd('end1', 2),
      tool('t2', 3, [
        { id: 'c2', ts: 3, path: a, op: 'update', patch: null, before: a1, after: a2 },
        { id: 'c3', ts: 3, path: b, op: 'update', patch: null, before: b0, after: b1 }
      ]),
      replyEnd('end2', 4)
    ]

    const res = await revertFiles(deps, CHAT, 'end2', [a, b])
    expect(res).toEqual({ written: 2, trashed: 0, skipped: [] })
    expect(await fs.readFile(a, 'utf8')).toBe('a1')
    expect(await fs.readFile(b, 'utf8')).toBe('b0')

    expect(recorded).toHaveLength(1)
    expect(recorded[0].kind).toBe('reverted')
    expect(recorded[0].text).toBe('Reverted 2 files to before this reply.')
    expect(recorded[0].changes).toHaveLength(2)
    expect(recorded[0].changes!.map((c) => [c.path, c.op, c.before, c.after, c.patch])).toEqual([
      [a, 'update', a2, a1, null],
      [b, 'update', b1, b0, null]
    ])
    expect(recorded[0].shown).toEqual(['a.txt', 'b.txt'])
    expect(claimed).toBe(1)
    expect(released).toBe(1)
  })

  it('skips a file edited since and still reverts the rest', async () => {
    const a = join(meta.cwd, 'a.txt')
    const b = join(meta.cwd, 'b.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    const b0 = await kept('b0')
    const b1 = await kept('b1')
    await fs.writeFile(a, 'a1')
    await fs.writeFile(b, 'edited by hand')

    items = [
      tool('t1', 1, [
        { id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 },
        { id: 'c2', ts: 1, path: b, op: 'update', patch: null, before: b0, after: b1 }
      ]),
      replyEnd('end1', 2)
    ]

    const res = await revertFiles(deps, CHAT, 'end1', [a, b])
    expect(res).toEqual({ written: 1, trashed: 0, skipped: [{ path: b, reason: RESTORE_REFUSALS.changed }] })
    expect(await fs.readFile(a, 'utf8')).toBe('a0')
    expect(await fs.readFile(b, 'utf8')).toBe('edited by hand')

    expect(recorded).toHaveLength(1)
    expect(recorded[0].text).toBe('Reverted 1 file to before this reply. 1 skipped.')
    expect(recorded[0].changes!.map((c) => c.path)).toEqual([a])
    expect(recorded[0].shown).toEqual(['a.txt'])
  })

  it('a created file goes to the Trash and a later revert expects it absent', async () => {
    const a = join(meta.cwd, 'a.txt')
    const made = join(meta.cwd, 'made.txt')
    const recreated = join(meta.cwd, 'recreated.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    const m1 = await kept('new file')
    const r0 = await kept('old recreated')
    const r1 = await kept('new recreated')
    await fs.writeFile(a, 'a1')
    await fs.writeFile(made, 'new file')
    await fs.writeFile(recreated, 'new recreated')

    items = [
      tool('t1', 1, [
        { id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 },
        { id: 'c2', ts: 1, path: recreated, op: 'update', patch: null, before: r0, after: null, why: { after: 'deleted' } }
      ]),
      replyEnd('end1', 2),
      tool('t2', 3, [
        { id: 'c3', ts: 3, path: made, op: 'create', patch: null, before: null, after: m1 },
        { id: 'c4', ts: 3, path: recreated, op: 'create', patch: null, before: null, after: r1 }
      ]),
      replyEnd('end2', 4)
    ]

    const res = await revertFiles(deps, CHAT, 'end2', [made, recreated])
    expect(res).toEqual({ written: 0, trashed: 2, skipped: [] })
    expect(new Set(trashed)).toEqual(new Set([made, recreated]))
    expect(recorded).toHaveLength(1)
    expect(recorded[0].changes!.find((c) => c.path === made)).toMatchObject({
      op: 'update',
      before: m1,
      after: null,
      why: { after: 'deleted' },
      patch: null
    })
    expect(recorded[0].changes!.find((c) => c.path === recreated)).toMatchObject({
      op: 'update',
      before: r1,
      after: null,
      why: { after: 'deleted' },
      patch: null
    })

    const preview = await previewRevert(deps, CHAT, 'end1')
    const byPath = new Map(preview.rows.map((r) => [r.path, r]))
    expect(byPath.get(made)?.status).toBe('revert')
    expect(byPath.get(recreated)?.status).toBe('revert')
    expect(byPath.get(a)?.status).toBe('revert')

    // Reverting from end1 restores a.txt and recreates recreated.txt (expecting absent), without failing on made.txt.
    const res2 = await revertFiles(deps, CHAT, 'end1', [a, made, recreated])
    expect(res2).toEqual({ written: 2, trashed: 0, skipped: [] })
    expect(await fs.readFile(a, 'utf8')).toBe('a0')
    expect(await fs.readFile(recreated, 'utf8')).toBe('old recreated')
    expect(recorded[1].changes!.find((c) => c.path === recreated)).toMatchObject({
      op: 'create',
      before: null,
      after: r0,
      patch: null
    })
  })

  it('revert then revert to here writes every file', async () => {
    const a = join(meta.cwd, 'a.txt')
    const b = join(meta.cwd, 'b.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    const a2 = await kept('a2')
    const b0 = await kept('b0')
    const b1 = await kept('b1')
    const b2 = await kept('b2')
    await fs.writeFile(a, 'a2')
    await fs.writeFile(b, 'b2')

    items = [
      tool('t1', 1, [
        { id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 },
        { id: 'c2', ts: 1, path: b, op: 'update', patch: null, before: b0, after: b1 }
      ]),
      replyEnd('end1', 2),
      tool('t2', 3, [
        { id: 'c3', ts: 3, path: a, op: 'update', patch: null, before: a1, after: a2 },
        { id: 'c4', ts: 3, path: b, op: 'update', patch: null, before: b1, after: b2 }
      ]),
      replyEnd('end2', 4)
    ]

    expect(await revertFiles(deps, CHAT, 'end2', [a, b])).toEqual({ written: 2, trashed: 0, skipped: [] })
    expect(await fs.readFile(a, 'utf8')).toBe('a1')
    expect(await fs.readFile(b, 'utf8')).toBe('b1')

    expect(await revertFiles(deps, CHAT, 'end1', [a, b])).toEqual({ written: 2, trashed: 0, skipped: [] })
    expect(await fs.readFile(a, 'utf8')).toBe('a0')
    expect(await fs.readFile(b, 'utf8')).toBe('b0')
    expect(recorded).toHaveLength(2)
  })

  it('refuses whole while running', async () => {
    const a = join(meta.cwd, 'a.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    await fs.writeFile(a, 'a1')

    items = [tool('t1', 1, [{ id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 }]), replyEnd('end1', 2)]
    deps.claim = () => {
      throw new Error('Chat is already running')
    }

    await expect(revertFiles(deps, CHAT, 'end1', [a])).rejects.toThrow(RESTORE_REFUSALS.running)
    await expect(previewRevert(deps, CHAT, 'end1')).rejects.toThrow(RESTORE_REFUSALS.running)
    expect(await fs.readFile(a, 'utf8')).toBe('a1')
    expect(recorded).toEqual([])
  })

  it("paths only filter the server's own plan", async () => {
    const a = join(meta.cwd, 'a.txt')
    const other = join(meta.cwd, 'other.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    await fs.writeFile(a, 'a1')
    await fs.writeFile(other, 'untouched')

    items = [tool('t1', 1, [{ id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 }]), replyEnd('end1', 2)]

    // A request naming only paths outside the plan does nothing and writes no notice.
    expect(await revertFiles(deps, CHAT, 'end1', [other, '/etc/passwd'])).toEqual({ written: 0, trashed: 0, skipped: [] })
    expect(recorded).toEqual([])
    expect(await fs.readFile(other, 'utf8')).toBe('untouched')

    // Extra paths outside the plan are ignored while valid ones still revert.
    expect(await revertFiles(deps, CHAT, '*', [a, other, '/etc/passwd'])).toEqual({ written: 1, trashed: 0, skipped: [] })
    expect(await fs.readFile(a, 'utf8')).toBe('a0')
    expect(await fs.readFile(other, 'utf8')).toBe('untouched')
    expect(recorded).toHaveLength(1)
    expect(recorded[0].text).toBe('Reverted 1 file to before all changes.')
  })

  it('preview reads disk: a hand-edited file shows as skip', async () => {
    const a = join(meta.cwd, 'a.txt')
    const b = join(meta.cwd, 'b.txt')
    const made = join(meta.cwd, 'made.txt')
    const unkept = join(meta.cwd, 'unkept.txt')
    const a0 = await kept('a0')
    const a1 = await kept('a1')
    const b0 = await kept('b0')
    const b1 = await kept('b1')
    const m1 = await kept('m1')
    const u1 = await kept('u1')
    await fs.writeFile(a, 'a1')
    await fs.writeFile(b, 'hand edit')
    await fs.writeFile(made, 'm1')
    await fs.writeFile(unkept, 'u1')

    items = [
      tool('t1', 1, [
        { id: 'c1', ts: 1, path: a, op: 'update', patch: null, before: a0, after: a1 },
        { id: 'c2', ts: 1, path: b, op: 'update', patch: null, before: b0, after: b1 },
        { id: 'c3', ts: 1, path: made, op: 'create', patch: null, before: null, after: m1 },
        { id: 'c4', ts: 1, path: unkept, op: 'update', patch: null, before: null, after: u1, why: { before: 'too-big' } }
      ]),
      replyEnd('end1', 2)
    ]

    const preview = await previewRevert(deps, CHAT, 'end1')
    const byPath = new Map(preview.rows.map((r) => [r.path, r]))
    expect(byPath.get(a)).toMatchObject({ status: 'revert' })
    expect(byPath.get(a)?.reason).toBeUndefined()
    expect(byPath.get(b)).toMatchObject({ status: 'skip', reason: RESTORE_REFUSALS.changed })
    expect(byPath.get(made)).toMatchObject({ status: 'trash' })
    expect(byPath.get(unkept)).toMatchObject({ status: 'skip', reason: RESTORE_REFUSALS.noBefore })
    expect(claimed).toBe(1)
    expect(released).toBe(1)
  })
})
