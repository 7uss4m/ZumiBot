import { execFile } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { controlPath, queryBusy } from './control'
import { killTree } from './core/procKill'

export type Release = (() => Promise<void>) & { sync(): void }

// Dirs this process holds: our own pid in a lock file only means "stale" when we do not hold it ourselves.
const held = new Set<string>()

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM' // exists, just not ours
  }
}

/**
 * Start time of a process (/proc/<pid>/stat field 22; on a Mac, which has no /proc, `ps -o lstart=` with its spaces
 * made `_`, since the lock file splits on whitespace), or null where neither answers. A reused pid has another one.
 */
export async function processStart(pid: number): Promise<string | null> {
  if (process.platform === 'darwin') {
    return new Promise((resolve) =>
      execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 5000 }, (err, out) => {
        const t = err ? '' : out.trim().replace(/\s+/g, '_')
        resolve(t || null)
      })
    )
  }
  try {
    const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8')
    // The name (field 2) may hold spaces and parentheses, so count from the last ")": field 3 is next.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null
  } catch {
    return null
  }
}

const lockFile = (dataDir: string): string => join(dataDir, 'server.lock')
const busyMessage = (dataDir: string): string => `Another ZumiBot server is using ${dataDir}`

/**
 * The live process a lock file names, or null when it is stale: a dead pid, our own pid from an earlier run, or a pid since
 * reused by another process. `start` is null when the times could not be compared, so the pid may still be a stranger's.
 */
async function lockHolder(file: string): Promise<{ pid: number; start: string | null } | null> {
  const [pidText = '', recorded] = (await fs.readFile(file, 'utf8').catch(() => '')).trim().split(/\s+/)
  const pid = Number.parseInt(pidText, 10)
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !alive(pid)) return null
  const current = await processStart(pid)
  if (!recorded || !current) return { pid, start: null }
  return recorded === current ? { pid, start: current } : null
}

/** Longer than the server's own shutdown deadline (SHUTDOWN_MS in cli.ts), so a slow but clean stop is not cut short. */
const STOP_GRACE_MS = 12_000
const STOP_KILL_MS = 5000

/**
 * Stops the server that holds this data folder, for a user who chose to replace it: asks first, then kills. Only a process
 * known to be that server is touched: its start time matches the lock's or, where there is none (Windows), it still
 * answers on this folder's control channel.
 */
export async function stopLockHolder(dataDir: string, o: { graceMs?: number } = {}): Promise<void> {
  const holder = await lockHolder(lockFile(dataDir))
  if (!holder) return
  const { pid, start } = holder
  const failed = (why: string): Error => new Error(`${busyMessage(dataDir)} and could not be stopped: ${why}`)
  if (start === null) {
    await queryBusy(controlPath(dataDir)).catch(() => {
      throw failed(`process ${pid} does not answer, so it may be another program. End it yourself, then try again`)
    })
  }
  const signal = (sig: NodeJS.Signals): void => {
    if (process.platform === 'win32') return killTree(pid) // no signals there, and its agents must not outlive it
    try {
      process.kill(pid, sig)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ESRCH') throw failed(code === 'EPERM' ? `process ${pid} belongs to another user` : `process ${pid}: ${code}`)
    }
  }
  const gone = async (ms: number): Promise<boolean> => {
    const until = Date.now() + ms
    for (;;) {
      // The start time again: a freed pid may already be someone else's, and must not get the kill.
      if (!alive(pid) || (start !== null && (await processStart(pid)) !== start)) return true
      if (Date.now() >= until) return false
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  signal('SIGTERM')
  if (await gone(o.graceMs ?? STOP_GRACE_MS)) return
  signal('SIGKILL')
  if (!(await gone(STOP_KILL_MS))) throw failed(`process ${pid} is still running`)
}

/** One server per data folder: a second one would recover (and mark interrupted) the first one's live chats. */
export async function acquireDataLock(dataDir: string): Promise<Release> {
  const file = lockFile(dataDir)
  const busy = (): Error => new Error(busyMessage(dataDir))
  if (held.has(dataDir)) throw busy()
  const start = await processStart(process.pid)
  const mine = start ? `${process.pid} ${start}\n` : `${process.pid}\n`
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await fs.writeFile(file, mine, { flag: 'wx', mode: 0o600 })
      held.add(dataDir)
      const sync = (): void => {
        held.delete(dataDir)
        // Only our own file: it may have been taken over after we were thought dead.
        try {
          if (readFileSync(file, 'utf8') === mine) rmSync(file, { force: true })
        } catch {
          /* already gone */
        }
      }
      return Object.assign(async () => sync(), { sync })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
    if (await lockHolder(file)) throw busy()
    await fs.rm(file, { force: true })
  }
  throw busy()
}
