import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

export type HostBackend = 'x11' | 'gnome-wayland'

export interface HostSession {
  env: NodeJS.ProcessEnv
  backend: HostBackend
  gnome: number | null
  helper: number | null
  portalPython: string | null
}

export type Run = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>

const SESSION_KEYS = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_SESSION_TYPE', 'XDG_CURRENT_DESKTOP', 'DBUS_SESSION_BUS_ADDRESS']
const PYTHON = '/usr/bin/python3'
const CACHE_MS = 5000
const COMMAND_MS = 3000

const PROBE = `
import json
from gi.repository import Gio, GLib

gnome = helper = None
try:
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
except GLib.Error:
    bus = None

def call(name, path, interface, method, args=None):
    return bus.call_sync(name, path, interface, method, args, None,
                         Gio.DBusCallFlags.NO_AUTO_START, 1000, None).unpack()[0]

if bus is not None:
    try:
        version = call("org.gnome.Shell", "/org/gnome/Shell", "org.freedesktop.DBus.Properties", "Get",
                       GLib.Variant("(ss)", ("org.gnome.Shell", "ShellVersion")))
        gnome = int(version.split(".")[0])
    except (GLib.Error, ValueError):
        pass
    try:
        helper = call("org.cua.WinRects", "/org/cua/WinRects", "org.cua.WinRects", "GetVersion")
    except GLib.Error:
        pass

print(json.dumps({"gnome": gnome, "helper": helper}))
`

const exec = promisify(execFile)
const runCommand: Run = async (file, args, env) => (await exec(file, args, { env, timeout: COMMAND_MS, killSignal: 'SIGKILL' })).stdout

export function mergeSessionEnv(server: NodeJS.ProcessEnv, manager: string): NodeJS.ProcessEnv {
  const env = { ...server }
  if (!manager.trim()) return env

  const entries = new Map<string, string>()
  for (const line of manager.split('\n')) {
    const equals = line.indexOf('=')
    if (equals > 0) entries.set(line.slice(0, equals), line.slice(equals + 1))
  }
  // Outside GNOME and KDE the manager often knows no display at all: the inherited one is right then.
  if (!entries.has('DISPLAY') && !entries.has('WAYLAND_DISPLAY')) return env
  const moved = ['DISPLAY', 'WAYLAND_DISPLAY'].some((key) => entries.get(key) !== server[key])
  for (const key of SESSION_KEYS) {
    const value = entries.get(key)
    if (value !== undefined) env[key] = value
    // The bus outlives a sign-out, so a manager that does not name it says nothing about it.
    else if (moved && key !== 'DBUS_SESSION_BUS_ADDRESS') delete env[key]
  }
  return env
}

async function probeSession(server: NodeJS.ProcessEnv, run: Run): Promise<HostSession> {
  let env = { ...server }
  try {
    env = mergeSessionEnv(server, await run('systemctl', ['--user', 'show-environment'], server))
  } catch {
    // The inherited session is still usable without a user manager.
  }
  const backend = env.XDG_SESSION_TYPE === 'wayland' || env.WAYLAND_DISPLAY ? 'gnome-wayland' : 'x11'
  const session: HostSession = { env, backend, gnome: null, helper: null, portalPython: null }
  if (backend === 'gnome-wayland') {
    try {
      const { gnome, helper } = JSON.parse(await run(PYTHON, ['-I', '-c', PROBE], env))
      if (Number.isInteger(gnome)) session.gnome = gnome
      if (Number.isInteger(helper)) session.helper = helper
      session.portalPython = PYTHON
    } catch {
      // A failed probe cannot establish that the system Python has GObject.
    }
  }
  return session
}

const cache = new WeakMap<NodeJS.ProcessEnv, { run: Run; expires: number; session: Promise<HostSession> }>()

export async function readHostSession(env: NodeJS.ProcessEnv, run: Run = runCommand): Promise<HostSession> {
  const cached = cache.get(env)
  if (cached?.run === run && Date.now() < cached.expires) return cached.session

  // Plan, status and launch can share a probe while it is running.
  const entry = { run, expires: Infinity, session: probeSession(env, run) }
  cache.set(env, entry)
  const session = await entry.session
  entry.expires = Date.now() + CACHE_MS
  return session
}
