// Tells the island when a maximized or fullscreen window is active under it, and keeps the island window on the top edge.
//
// Only KDE Plasma (KWin) is supported. ZumiBot runs under XWayland there and cannot see native Wayland windows, so a KWin
// script watches the active window and reports each change with callDBus to a name nobody owns; `dbus-monitor` reads those
// calls (the bus still routes them to monitors). The same script puts the island window back on its work area's top edge
// whenever KWin moves it: at login KWin centred the 590 px tall window vertically, ignoring the position Electron asked for,
// and Electron's getBounds still said y=0, so the island sat in the middle of the screen until a restart.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const COVER_INTERFACE = 'org.zumibot.Island'
export const COVER_PLUGIN = 'zumibot-island-watch'
const READY_MS = 2000 // dbus-monitor prints its NameAcquired signal at once; a wait past this means it will not run

/** The KWin script (Plasma 6 API). It ignores the island's own window, so clicking the island never changes the state. */
export const KWIN_COVER_SCRIPT = `
const ISLAND = "zumibot-island";
const isIsland = (w) => !!w && (w.resourceClass === ISLAND || w.resourceName === ISLAND);
let last = null;
let watched = null;
const islands = new Set();

function islandWindow() {
  const list = workspace.windowList();
  for (let i = 0; i < list.length; i++) if (isIsland(list[i])) return list[i];
  return null;
}

function computeCovered() {
  const a = workspace.activeWindow;
  if (isIsland(a)) return last === null ? false : last;
  if (!a || a.minimized || !a.normalWindow) return false;
  const isl = islandWindow();
  if (isl && a.output && isl.output && a.output !== isl.output) return false;
  if (a.fullScreen) return true;
  const area = workspace.clientArea(KWin.MaximizeArea, a);
  const g = a.frameGeometry;
  return g.y <= area.y + 2 && g.width >= area.width * 0.7;
}

function report() {
  const v = computeCovered();
  if (v === last) return;
  last = v;
  callDBus("${COVER_INTERFACE}", "/Island", "${COVER_INTERFACE}", "Covered", v);
}

function fixIsland(w) {
  const area = workspace.clientArea(KWin.MaximizeArea, w);
  const g = w.frameGeometry;
  if (Math.abs(g.y - area.y) > 1) w.frameGeometry = { x: g.x, y: area.y, width: g.width, height: g.height };
}

function watchIsland(w) {
  if (!isIsland(w) || islands.has(w)) return;
  islands.add(w);
  fixIsland(w);
  w.frameGeometryChanged.connect(() => fixIsland(w));
  w.closed.connect(() => islands.delete(w));
}

function watchActive(w) {
  if (watched === w) return;
  if (watched) {
    try {
      watched.maximizedChanged.disconnect(report);
      watched.fullScreenChanged.disconnect(report);
      watched.frameGeometryChanged.disconnect(report);
      watched.minimizedChanged.disconnect(report);
    } catch (e) {}
  }
  watched = w && !isIsland(w) ? w : null;
  if (watched) {
    watched.maximizedChanged.connect(report);
    watched.fullScreenChanged.connect(report);
    watched.frameGeometryChanged.connect(report);
    watched.minimizedChanged.connect(report);
  }
}

workspace.windowActivated.connect((w) => { watchActive(w); report(); });
workspace.windowAdded.connect((w) => watchIsland(w));
workspace.currentDesktopChanged.connect(report);
const all = workspace.windowList();
for (let i = 0; i < all.length; i++) watchIsland(all[i]);
watchActive(workspace.activeWindow);
report();
`

/** Reads dbus-monitor's text output: a `member=Covered` call line, then its `boolean true|false` argument line. */
export function createCoverParser(onCovered: (covered: boolean) => void): (chunk: string) => void {
  let rest = ''
  let pending = false
  return (chunk) => {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      if (/^method call\b/.test(line)) {
        pending = line.includes(`interface=${COVER_INTERFACE};`) && /member=Covered\b/.test(line)
        continue
      }
      if (!pending) continue
      const m = /^\s*boolean (true|false)\s*$/.exec(line)
      if (m) {
        pending = false
        onCovered(m[1] === 'true')
      }
    }
  }
}

export function isKdeSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env['XDG_CURRENT_DESKTOP'] ?? '').toLowerCase().includes('kde') || env['KDE_FULL_SESSION'] === 'true'
}

export interface CoverWatch {
  stop(): void
}

const execFileAsync = promisify(execFile)
const scripting = (method: string, ...args: string[]): Promise<unknown> =>
  execFileAsync('dbus-send', [
    '--session',
    '--type=method_call',
    '--print-reply',
    '--dest=org.kde.KWin',
    '/Scripting',
    `org.kde.kwin.Scripting.${method}`,
    ...args
  ])

/**
 * Starts the watch on KDE; elsewhere (or without dbus-monitor/dbus-send/KWin) it does nothing and the island never hides.
 * A stale script from a crashed run is unloaded before ours loads, and ours is unloaded on stop.
 */
export function startCoverWatch(onCovered: (covered: boolean) => void, log: (line: string) => void = () => {}): CoverWatch {
  if (process.platform !== 'linux' || !isKdeSession()) return { stop() {} }
  let stopped = false
  let monitor: ChildProcess | null = null
  const scriptPath = join(tmpdir(), `${COVER_PLUGIN}-${process.pid}.js`)

  const run = async (): Promise<void> => {
    monitor = spawn('dbus-monitor', ['--session', `type='method_call',interface='${COVER_INTERFACE}'`], {
      stdio: ['ignore', 'pipe', 'ignore']
    })
    monitor.on('error', () => log('island cover watch: dbus-monitor is not available'))
    monitor.on('exit', () => {
      monitor = null
      if (!stopped) onCovered(false) // no more reports: never leave the island hidden
    })
    const parse = createCoverParser((v) => {
      if (!stopped) onCovered(v)
    })
    // The match rule is in place once dbus-monitor prints anything (its NameAcquired signal comes first).
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, READY_MS)
      t.unref()
      monitor?.stdout?.once('data', () => {
        clearTimeout(t)
        resolve()
      })
      monitor?.stdout?.on('data', (b: Buffer) => parse(b.toString('utf8')))
    })
    if (stopped || !monitor) return
    await writeFile(scriptPath, KWIN_COVER_SCRIPT, { mode: 0o600 })
    await scripting('unloadScript', `string:${COVER_PLUGIN}`).catch(() => {})
    await scripting('loadScript', `string:${scriptPath}`, `string:${COVER_PLUGIN}`)
    await scripting('start')
    if (stopped) await scripting('unloadScript', `string:${COVER_PLUGIN}`).catch(() => {})
  }
  run().catch(() => log('island cover watch: KWin scripting is not available'))

  return {
    stop() {
      if (stopped) return
      stopped = true
      monitor?.kill()
      monitor = null
      void scripting('unloadScript', `string:${COVER_PLUGIN}`).catch(() => {})
      void unlink(scriptPath).catch(() => {})
    }
  }
}
