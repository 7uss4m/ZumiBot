import { randomUUID } from 'node:crypto'
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BACKUP_TEXT, type BackupStatus, type RestoreSummary } from '@zumibot/shared/backup'
import { writeFileAtomic } from '../fsutil'
import { PENDING_FILE, RESTORE_DIR, readRestoreResult } from './applyRestore'
import { BackupError, DISK_MARGIN, countStage, freeBytes, unpackBackup } from './unpackBackup'

export interface RestoreDeps {
  dataDir: string
  home: string
  now(): number
  // Running replies: a restore stops them, so it asks first, like an update.
  busy(): number
  // Ends this process so its supervisor (the desktop shell, systemd, Docker, launchd) starts it again; the restore is applied then.
  relaunch(): void
  free?(dir: string): Promise<number>
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * A restore, before the restart: the upload arrives in pieces under `<data>/restore/<id>/upload.zip`, inspect() checks and
 * unpacks it into `stage/` (and drops the zip), restore() marks it pending and relaunches. Only one upload at a time: start()
 * removes any other. applyRestore.ts does the rest at the next start.
 */
export class RestoreService {
  private relaunching = false
  // Uploads being unpacked: a second inspect of the same one would share its stage.
  private readonly inspecting = new Set<string>()
  // Pieces are appended one at a time, so two requests can never both pass the offset check.
  private appending: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: RestoreDeps) {}

  private get root(): string {
    return join(this.d.dataDir, RESTORE_DIR)
  }

  private dirOf(id: string): string {
    if (!ID.test(id)) throw new BackupError(BACKUP_TEXT.gone)
    return join(this.root, id)
  }

  private free(dir: string): Promise<number> {
    return (this.d.free ?? freeBytes)(dir)
  }

  async start(): Promise<{ id: string }> {
    if (this.relaunching) throw new Error('A restore is already starting')
    const id = randomUUID()
    await rm(this.root, { recursive: true, force: true })
    await mkdir(join(this.root, id), { recursive: true, mode: 0o700 })
    await writeFile(join(this.root, id, 'upload.zip'), '', { mode: 0o600 })
    return { id }
  }

  /**
   * Appends one piece at `offset`. An offset other than the bytes already here (a piece sent twice, or one lost) is answered
   * with the size the server has, so the client goes on from there. Null when the upload is unknown.
   */
  append(id: string, offset: number, data: Buffer): Promise<{ size: number; appended: boolean } | null> {
    const run = this.appending.then(() => this.appendNow(id, offset, data))
    this.appending = run.catch(() => undefined)
    return run
  }

  private async appendNow(id: string, offset: number, data: Buffer): Promise<{ size: number; appended: boolean } | null> {
    if (this.relaunching) return null
    let file: string
    try {
      file = join(this.dirOf(id), 'upload.zip')
    } catch {
      return null
    }
    let size: number
    try {
      size = (await stat(file)).size
    } catch {
      return null
    }
    if (offset !== size) return { size, appended: false }
    if ((await this.free(this.root)) < data.length + DISK_MARGIN) throw new BackupError(BACKUP_TEXT.noSpace)
    await appendFile(file, data)
    return { size: size + data.length, appended: true }
  }

  /** Checks and unpacks a finished upload. The zip is removed either way: the stage is what Restore uses. */
  async inspect(id: string): Promise<RestoreSummary> {
    const dir = this.dirOf(id)
    if (this.inspecting.has(id)) throw new BackupError(BACKUP_TEXT.gone)
    this.inspecting.add(id)
    try {
      return await this.inspectNow(id, dir)
    } finally {
      this.inspecting.delete(id)
    }
  }

  private async inspectNow(id: string, dir: string): Promise<RestoreSummary> {
    const zip = join(dir, 'upload.zip')
    try {
      await stat(zip)
    } catch {
      throw new BackupError(BACKUP_TEXT.gone)
    }
    const stage = join(dir, 'stage')
    try {
      const { manifest, files, bytes } = await unpackBackup(zip, stage, (p) => this.free(p))
      const counts = await countStage(stage)
      const summary: RestoreSummary = {
        id,
        createdAt: manifest.createdAt,
        version: manifest.version,
        home: manifest.home,
        sameHome: manifest.home === this.d.home,
        files,
        bytes,
        ...counts
      }
      await writeFileAtomic(join(dir, 'summary.json'), JSON.stringify(summary), 0o600)
      return summary
    } catch (err) {
      await rm(stage, { recursive: true, force: true })
      throw err
    } finally {
      await rm(zip, { force: true })
    }
  }

  /** Marks the unpacked backup to be applied and restarts the server. `{busy}` while replies run, unless `force`. */
  async restore(id: string, opts: { force: boolean }): Promise<{ started: true } | { busy: number }> {
    const dir = this.dirOf(id)
    try {
      await readFile(join(dir, 'summary.json'))
    } catch {
      throw new BackupError(BACKUP_TEXT.gone)
    }
    const busy = this.d.busy()
    if (busy > 0 && !opts.force) return { busy }
    if (this.relaunching) return { started: true }
    await writeFileAtomic(join(this.root, PENDING_FILE), JSON.stringify({ id }), 0o600)
    this.relaunching = true
    // Later, so this answer reaches the tab before the socket drops.
    setTimeout(() => this.d.relaunch(), 300).unref?.()
    return { started: true }
  }

  async cancel(id: string): Promise<void> {
    if (this.relaunching) return
    await rm(this.dirOf(id), { recursive: true, force: true })
  }

  async status(): Promise<BackupStatus> {
    let pending = false
    try {
      await stat(join(this.root, PENDING_FILE))
      pending = true
    } catch {
      // none waiting
    }
    return { pending, last: await readRestoreResult(this.d.dataDir) }
  }
}
