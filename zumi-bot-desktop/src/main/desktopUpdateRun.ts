import { spawn } from 'node:child_process'
import { appendFileSync, closeSync, constants, fstatSync, mkdirSync, openSync, realpathSync } from 'node:fs'
import { dirname, posix } from 'node:path'
import { isInside } from './desktopUpdateLogic'

/** Best effort: an update never fails over its log. */
export function appendLog(file: string, text: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    appendFileSync(file, `${text}\n`)
  } catch {
    console.error('could not write the update log')
  }
}

function openLog(file: string): number | null {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    return openSync(file, 'a')
  } catch {
    return null
  }
}

/** Opens a regular file to read. Never waits on a pipe or follows a link put in its place. */
function openPlain(file: string): number {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  if (fstatSync(fd).isFile()) return fd
  closeSync(fd)
  throw new Error('not a file')
}

/**
 * Runs an installer without a shell, its output appended to the log, and gives its exit code; null when it could not be
 * started or a signal ended it. `stdin` is a file to feed it. A detached one outlives this app: it answers 0 as soon as it has started.
 */
export function runInstaller(
  cmd: string,
  args: string[],
  o: { logFile: string; detached: boolean; stdin?: string }
): Promise<number | null> {
  return new Promise((resolve) => {
    const log = openLog(o.logFile)
    // The file itself, not a pipe: the installer can keep writing when this app is gone.
    const out = log ?? 'ignore'
    let input: number | null = null
    try {
      if (o.stdin !== undefined) input = openPlain(o.stdin)
      const child = spawn(cmd, args, { shell: false, detached: o.detached, stdio: [input ?? 'ignore', out, out] })
      child.once('error', () => resolve(null))
      if (o.detached) {
        child.once('spawn', () => resolve(0))
        child.unref()
      } else child.once('close', (code) => resolve(code))
    } catch {
      resolve(null)
    } finally {
      for (const fd of [log, input]) if (fd !== null) closeSync(fd) // the child has its own copy
    }
  })
}

// Waits for the old app to be gone, since its single-instance lock would turn the new one away. The wait ends after 30 s in
// any case: a process its parent never reaps still answers `kill -0`, but holds no lock. First it lets go of what it
// inherited: the AppImage runtime keeps the old version mounted while anyone holds its pipe, one of the lowest numbers
// (sh can only close single digits).
const WAIT_THEN_EXEC =
  'exec 3>&- 4>&- 5>&- 6>&- 7>&- 8>&- 9>&-; p=$1; shift; n=0; while kill -0 "$p" 2>/dev/null && [ "$n" -lt 150 ]; do sleep 0.2; n=$((n+1)); done; exec "$@"'
// The AppImage runtime sets these for the app it mounted; the next one must not take them for its own.
const APPIMAGE_ENV = ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD']
// The lists AppRun (app-builder-lib, generateAppRunScript) puts the mount's folders in front of.
const APPRUN_LISTS = ['PATH', 'LD_LIBRARY_PATH', 'XDG_DATA_DIRS', 'GSETTINGS_SCHEMA_DIR']

/** The path with its links resolved, or as it is when it cannot be read. */
export function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * The environment for the updated app: without what the AppImage runtime set for the old one, whose mount is about to go.
 * The lists are only touched when `exe` (the running app) is inside that mount: an inherited APPDIR can be any folder.
 */
export function relaunchEnv(from: NodeJS.ProcessEnv, exe: string): NodeJS.ProcessEnv {
  const env = { ...from }
  const { APPDIR } = env
  for (const k of APPIMAGE_ENV) delete env[k]
  if (!APPDIR) return env
  const mounts = [APPDIR, realPath(APPDIR)]
  if (!mounts.some((m) => isInside(exe, m) || isInside(realPath(exe), m))) return env
  const gone = (entry: string): boolean => mounts.some((m) => isInside(posix.join(entry || '.', 'x'), m)) // the mount itself too
  for (const k of APPRUN_LISTS) {
    const list = env[k]?.split(':')
    const left = list?.filter((entry) => !gone(entry))
    if (!list || !left || left.length === list.length) continue
    if (left.join('') === '') delete env[k]
    else env[k] = left.join(':')
  }
  return env
}

/**
 * Linux: starts `execPath` once this process (`pid`) has ended; false when the helper could not be started. Not
 * app.relaunch: Electron starts the new process with no_new_privs, where an AppImage cannot mount itself and pkexec and
 * sudo fail for good. Paths go in as arguments, never in the script. `exe` is the running app's own path.
 */
export function relaunchAfterExit(
  execPath: string,
  args: string[],
  o: { pid: number; env: NodeJS.ProcessEnv; exe: string; shell?: string }
): Promise<boolean> {
  const env = relaunchEnv(o.env, o.exe)
  return new Promise((resolve) => {
    try {
      // cwd '/': the old one can be inside the AppImage's mount, which is about to go.
      const child = spawn(o.shell ?? '/bin/sh', ['-c', WAIT_THEN_EXEC, 'sh', String(o.pid), execPath, ...args], {
        detached: true,
        stdio: 'ignore',
        cwd: '/',
        env
      })
      child.once('error', () => resolve(false))
      child.once('spawn', () => resolve(true))
      child.unref()
    } catch {
      resolve(false)
    }
  })
}
