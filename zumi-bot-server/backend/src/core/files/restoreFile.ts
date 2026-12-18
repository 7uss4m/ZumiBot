import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { listChatFiles } from '@zumibot/shared/chatFiles'
import { RESTORE_REFUSALS, restorePlan, type RestorePlan, type RestoreRefusal } from '@zumibot/shared/fileRestore'
import type { FileChange } from '@zumibot/shared/files'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { writeFileAtomic } from '../fsutil'
import type { SnapshotStore } from './snapshotStore'

export interface RestoreDeps {
  chat(chatId: string): Promise<ChatMeta | null>
  items(chatId: string): Promise<ChatItem[]>
  snapshots: Pick<SnapshotStore, 'read'>
  home: string
  claudeDir?: string
  /** A regular file's bytes, at most one past the snapshot cap; rejects for anything else (app's fstat-checked read). */
  readFile(path: string): Promise<Buffer>
  /** Moves a file the change created to the Trash, so even this undo can be undone. */
  trash(path: string): Promise<void>
  /** Defaults to an atomic write that keeps the file's mode and follows a symlink to its target. */
  write?(path: string, text: string): Promise<void>
  /** Holds the chat so no turn runs while checking, writing or recording; throws when already running. */
  claim(chatId: string): { release(): void }
  /** Appends a recorded notice under the store's write lock and pushes the updated item list. */
  record(chatId: string, notice: Extract<ChatItem, { type: 'notice' }>): Promise<void>
  now?(): number
  newId?(): string
  log(msg: string, err?: unknown): void
}

export type ApplyDeps = Pick<RestoreDeps, 'snapshots' | 'readFile' | 'trash' | 'write' | 'log'>
export type RestoreResult = { done: 'written' | 'trashed' | 'unchanged' }
export type ApplyResult = RestoreResult | { skipped: RestoreRefusal }

const refuse = (why: RestoreRefusal): never => {
  throw new Error(RESTORE_REFUSALS[why])
}

const sha256 = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')

/** Claims the chat or throws the fixed running refusal so preview, restore and revert never race an agent turn. */
export function claimChat(d: Pick<RestoreDeps, 'claim'>, chatId: string): { release(): void } {
  try {
    return d.claim(chatId)
  } catch {
    return refuse('running')
  }
}

/** True when the file on disk still matches what the plan expects (exact sha256, or absent for a deleted file). */
export async function diskMatches(
  readFile: (path: string) => Promise<Buffer>,
  path: string,
  expect: RestorePlan['expect']
): Promise<boolean> {
  // Content, not mtime: the file must be exactly what the change left, so nothing written since is lost.
  if ('id' in expect) {
    const buf = await readFile(path).catch(() => null)
    return buf !== null && sha256(buf) === expect.id
  }
  const there = await fs.lstat(path).then(
    () => true,
    (err: NodeJS.ErrnoException) => err.code !== 'ENOENT'
  )
  return !there
}

/** Checks the disk against `plan.expect` and writes or trashes `plan.put`, returning refusals as `skipped`. */
export async function applyPlan(d: ApplyDeps, chatId: string, path: string, plan: RestorePlan): Promise<ApplyResult> {
  if (!(await diskMatches(d.readFile, path, plan.expect))) return { skipped: 'changed' }

  if ('remove' in plan.put) {
    if (!('id' in plan.expect)) return { done: 'unchanged' } // created then deleted: already as it was
    try {
      await d.trash(path)
    } catch (err) {
      d.log('file restore failed', err)
      return { skipped: 'failed' }
    }
    return { done: 'trashed' }
  }
  if ('id' in plan.expect && plan.expect.id === plan.put.id) return { done: 'unchanged' }
  const text = await d.snapshots.read(chatId, plan.put.id)
  if (text === null) return { skipped: 'noBefore' }
  try {
    await (d.write ?? ((p, t) => writeFileAtomic(p, t)))(path, text)
  } catch (err) {
    d.log('file restore failed', err)
    return { skipped: 'failed' }
  }
  return { done: 'written' }
}

/** Turns a written or trashed restore into a `FileChange` so later reverts chain from the new disk state. */
export function revertChange(path: string, plan: RestorePlan, done: 'written' | 'trashed', now: number, id: string): FileChange {
  if (done === 'trashed') {
    return {
      id,
      ts: now,
      path,
      op: 'update',
      patch: null,
      before: 'id' in plan.expect ? plan.expect.id : null,
      after: null,
      why: { after: 'deleted' }
    }
  }
  const after = 'id' in plan.put ? plan.put.id : null
  if ('id' in plan.expect) {
    return { id, ts: now, path, op: 'update', patch: null, before: plan.expect.id, after }
  }
  return { id, ts: now, path, op: 'create', patch: null, before: null, after }
}

/**
 * Puts a file back as it was before steps `fromId`..`toId`. The path and both copies come from the chat's own stored
 * changes, never from the caller, so the client can name only a file this chat's agents changed.
 */
export async function restoreFile(d: RestoreDeps, chatId: string, path: string, fromId: string, toId: string): Promise<RestoreResult> {
  const lock = claimChat(d, chatId)
  try {
    const meta = await d.chat(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    // An agent writing the same file meanwhile would race the check below.
    if (meta.inFlight) refuse('running')
    const list = listChatFiles(await d.items(chatId), meta.cwd, d.home, d.claudeDir)
    const file = list.changed.find((f) => f.path === path)
    if (!file) refuse('gone')
    const plan = restorePlan(file!, fromId, toId)
    if ('refused' in plan) return refuse(plan.refused)

    const res = await applyPlan(d, chatId, path, plan)
    if ('skipped' in res) return refuse(res.skipped)
    if (res.done !== 'unchanged') {
      const now = (d.now ?? Date.now)()
      const newId = d.newId ?? randomUUID
      await d.record(chatId, {
        type: 'notice',
        id: newId(),
        kind: 'reverted',
        text: `Restored ${file!.shown}.`,
        ts: now,
        changes: [revertChange(path, plan, res.done, now, newId())],
        shown: [file!.shown]
      })
    }
    return res
  } finally {
    lock.release()
  }
}
