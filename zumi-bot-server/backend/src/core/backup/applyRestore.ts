import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BACKUP_TEXT, type RestoreResult } from '@zumibot/shared/backup'
import { writeFileAtomic } from '../fsutil'
import { keptHere } from './backupScope'

export const RESTORE_DIR = 'restore'
export const PENDING_FILE = 'pending.json'
export const RESULT_FILE = 'restore-result.json'
// Written before the first move and kept until the end: a start that finds it resumes this restore instead of starting over.
const JOURNAL_FILE = 'applying.json'

export interface ApplyDeps {
  dataDir: string
  claudeDir: string
  now(): number
  out(line: string): void
}

interface Journal {
  id: string
  aside: string // the before-restore folder's name in the data folder
  staged: string[] // the backup's top-level data names, as the stage held them before any moved
}

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
const stampOf = (d: Date): string =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`

const exists = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    () => false
  )
const code = (err: unknown): string => (err as NodeJS.ErrnoException | undefined)?.code ?? 'error'

/** A rename, or a copy and delete when the two sides are on different disks (~/.claude may be another volume). */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (err) {
    if (code(err) !== 'EXDEV') throw err
    await copyFile(from, to)
    await unlink(from)
  }
}

/** Regular files under `dir`; a folder that cannot be read is counted in `failed` and the walk goes on. */
async function* files(dir: string, failed: { n: number }, rel = ''): AsyncGenerator<string> {
  let names: string[]
  try {
    names = (await readdir(join(dir, rel))).sort()
  } catch (err) {
    if (rel !== '' || code(err) !== 'ENOENT') failed.n++
    return
  }
  for (const name of names) {
    const r = rel ? `${rel}/${name}` : name
    let st
    try {
      st = await lstat(join(dir, r))
    } catch {
      failed.n++
      continue
    }
    if (st.isDirectory()) yield* files(dir, failed, r)
    else if (st.isFile()) yield r
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T
  } catch {
    return null
  }
}

async function pendingId(restoreDir: string): Promise<string | null> {
  const raw = await readJson<{ id?: unknown }>(join(restoreDir, PENDING_FILE))
  return typeof raw?.id === 'string' && /^[0-9a-f-]{36}$/.test(raw.id) ? raw.id : null
}

/** A before-restore name no folder has yet: the stamp is to the second, and a quick second start must never reuse one. */
async function freshAside(dataDir: string, at: number): Promise<string> {
  const base = `before-restore-${stampOf(new Date(at))}`
  for (let n = 0; ; n++) {
    const name = n === 0 ? base : `${base}-${n}`
    if (!(await exists(join(dataDir, name)))) return name
  }
}

/**
 * The data swap, safe to run again after a crash at any point. A top-level name the backup brought in is told from this
 * server's own by the journal: it is in `staged` and no longer in the stage. Everything else not kept here moves aside,
 * then what is still in the stage moves in.
 */
async function swapData(d: ApplyDeps, stage: string, j: Journal): Promise<void> {
  const aside = join(d.dataDir, j.aside)
  await mkdir(aside, { recursive: true, mode: 0o700 })
  for (const top of await readdir(d.dataDir)) {
    if (keptHere(top) || top === j.aside) continue
    if (j.staged.includes(top) && !(await exists(join(stage, 'data', top)))) continue // already restored
    if (await exists(join(aside, top))) throw Object.assign(new Error('aside taken'), { code: 'EEXIST' })
    await rename(join(d.dataDir, top), join(aside, top))
  }
  for (const top of j.staged) {
    if (await exists(join(stage, 'data', top))) await rename(join(stage, 'data', top), join(d.dataDir, top))
  }
}

/** Puts this server's data back after a failed swap. Nothing is deleted: the aside folder goes only once it is empty. */
async function undoSwap(d: ApplyDeps, stage: string, j: Journal): Promise<boolean> {
  const aside = join(d.dataDir, j.aside)
  let clean = true
  for (const top of j.staged) {
    if ((await exists(join(stage, 'data', top))) || !(await exists(join(d.dataDir, top)))) continue
    await rename(join(d.dataDir, top), join(stage, 'data', top)).catch((err) => {
      d.out(`restore undo: could not move a restored entry back: ${code(err)}`)
      clean = false
    })
  }
  let names: string[] = []
  try {
    names = await readdir(aside)
  } catch {
    return clean
  }
  for (const top of names) {
    if (await exists(join(d.dataDir, top))) {
      clean = false
      continue
    }
    await rename(join(aside, top), join(d.dataDir, top)).catch((err) => {
      d.out(`restore undo: could not move an entry back from ${j.aside}: ${code(err)}`)
      clean = false
    })
  }
  if (clean) await rmdir(aside).catch(() => undefined)
  return clean
}

/**
 * Merges the backup's ~/.claude files in, safe to run again. A file already there first goes to the aside folder's
 * `claude/<path>` (once: a second run keeps the first copy, which is this machine's own). A link (agents and skills are often
 * links into a dotfiles repo) is written through, so the link stays and its target gets the backup's text, its old text kept
 * aside the same way.
 */
async function mergeClaude(d: ApplyDeps, stage: string, aside: string): Promise<{ merged: number; failed: number }> {
  const failed = { n: 0 }
  let merged = 0
  for await (const rel of files(join(stage, 'claude'), failed)) {
    const from = join(stage, 'claude', rel)
    const target = join(d.claudeDir, rel)
    const keep = join(aside, 'claude', rel)
    try {
      const st = await lstat(target).catch(() => null)
      if (st === null) {
        await mkdir(dirname(target), { recursive: true })
        await move(from, target)
      } else if (st.isFile()) {
        if (!(await exists(keep))) {
          await mkdir(dirname(keep), { recursive: true, mode: 0o700 })
          await move(target, keep)
        }
        await move(from, target)
      } else if (st.isSymbolicLink() && (await stat(target)).isFile()) {
        if (!(await exists(keep))) {
          await mkdir(dirname(keep), { recursive: true, mode: 0o700 })
          await copyFile(target, keep)
        }
        await copyFile(from, target)
        await unlink(from)
      } else {
        failed.n++ // a folder or a link to one where the backup has a file
        continue
      }
      merged++
    } catch {
      failed.n++
    }
  }
  return { merged, failed: failed.n }
}

/**
 * Runs at start, under the data lock and before any store reads its file. With a restore waiting, it puts the backup's data
 * in place of this server's: every top-level entry not kept here (backupScope.ts) moves to `before-restore-<stamp>/` inside
 * the data folder (same disk, so a rename), then the staged ones move in; a failure there moves them back. Then the ~/.claude
 * files are merged in. A journal makes each step safe to repeat, so a crash or a kill at any point is finished by the next
 * start. Without a restore waiting, uploads a restart cut short are removed.
 */
export async function applyPendingRestore(d: ApplyDeps): Promise<RestoreResult | null> {
  const restoreDir = join(d.dataDir, RESTORE_DIR)
  const journalPath = join(restoreDir, JOURNAL_FILE)
  let j = await readJson<Journal>(journalPath)
  if (!j || typeof j.id !== 'string' || typeof j.aside !== 'string' || !Array.isArray(j.staged)) j = null
  const id = j?.id ?? (await pendingId(restoreDir))
  if (id === null) {
    await rm(restoreDir, { recursive: true, force: true })
    return null
  }
  const at = d.now()
  const stage = join(restoreDir, id, 'stage')
  if (!j) {
    const staged = await readdir(join(stage, 'data')).catch(() => [] as string[])
    j = { id, aside: await freshAside(d.dataDir, at), staged: staged.filter((t) => !keptHere(t)) }
    await writeFileAtomic(journalPath, JSON.stringify(j), 0o600)
  } else d.out('resuming a restore a stop cut short')

  let result: RestoreResult
  try {
    await swapData(d, stage, j)
    const { merged, failed } = await mergeClaude(d, stage, join(d.dataDir, j.aside))
    result = { id, at, ok: true, aside: j.aside, ...(failed ? { error: BACKUP_TEXT.claudeFailed } : {}) }
    d.out(
      `restored a backup: data folder replaced (the old one is in ${j.aside}), ${merged} ~/.claude files merged${failed ? `, ${failed} failed` : ''}`
    )
  } catch (err) {
    d.out(`restore failed, putting this server's data back: ${code(err)}`)
    const clean = await undoSwap(d, stage, j)
    result = clean
      ? { id, at, ok: false, error: BACKUP_TEXT.applyFailed }
      : { id, at, ok: false, aside: j.aside, error: BACKUP_TEXT.undoFailed }
  }
  await writeFileAtomic(join(d.dataDir, RESULT_FILE), JSON.stringify(result, null, 2), 0o600)
  await rm(restoreDir, { recursive: true, force: true })
  return result
}

export async function readRestoreResult(dataDir: string): Promise<RestoreResult | null> {
  const raw = await readJson<RestoreResult>(join(dataDir, RESULT_FILE))
  return typeof raw?.id === 'string' && typeof raw.ok === 'boolean' ? raw : null
}
