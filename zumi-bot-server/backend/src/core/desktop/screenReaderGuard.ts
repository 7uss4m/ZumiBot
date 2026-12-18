// cua-driver needs AT-SPI on the user's session, and turning accessibility on there can switch GNOME's screen reader on
// too, which starts Orca talking over the user's desktop. While a host desktop ("My computer") runs, this keeps the
// screen reader as the user had it: off stays off. A screen reader the user had on is never touched.
import { execFile, spawn, type ChildProcess } from 'node:child_process'

const SCHEMA = 'org.gnome.desktop.a11y.applications'
const KEY = 'screen-reader-enabled'

export interface ScreenReaderGuard {
  stop(): void
}

function run(gsettings: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(gsettings, args, { env, timeout: 3000 }, (error, stdout) => resolve(error ? null : String(stdout).trim()))
  })
}

/**
 * Started before cua-driver: reads the setting, and only when it was off watches it and turns it back off whenever it
 * flips on. No gsettings (not GNOME) or an unreadable value: nothing to guard.
 */
export async function guardScreenReader(gsettings: string | null, env: NodeJS.ProcessEnv): Promise<ScreenReaderGuard> {
  const none: ScreenReaderGuard = { stop() {} }
  if (!gsettings) return none
  if ((await run(gsettings, ['get', SCHEMA, KEY], env)) !== 'false') return none
  const off = () => void run(gsettings, ['set', SCHEMA, KEY, 'false'], env)
  let monitor: ChildProcess | null = spawn(gsettings, ['monitor', SCHEMA, KEY], { env, stdio: ['ignore', 'pipe', 'ignore'] })
  monitor.on('error', () => {})
  monitor.stdout?.on('data', (chunk: Buffer) => {
    if (/\btrue\b/.test(chunk.toString('utf8'))) off()
  })
  return {
    stop() {
      monitor?.kill()
      monitor = null
      // A flip that lands right as the desktop closes is caught here.
      void run(gsettings, ['get', SCHEMA, KEY], env).then((v) => {
        if (v === 'true') off()
      })
    }
  }
}
