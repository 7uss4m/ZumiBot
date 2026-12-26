// "My computer": computer use on the user's own screen, for a Local mode server that runs inside their session.
// cua-driver (`mcp --direct`, no overlay: the shell draws the name tag) looks, lists windows and launches apps. Input
// borrows the user's own pointer and keyboard: on X11 for the moment of an action (hostPointer.ts), on Wayland through
// GNOME's RemoteDesktop portal (portalHands.ts). Nothing here opens a port: the user watches their own screen.
import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { CuaTransport } from './cuaTransport'
import { CUA_ENV } from './desktopProcess'
import { onPath } from './desktopRuntime'
import { HOST_IMAGE_MAX, POINTER_TOOL } from './desktopTools'
import { guardScreenReader } from './screenReaderGuard'
import { readHostSession, type HostSession } from './hostSession'
import type { createPortalHands, Hands } from './portalHands'
import { HostPointer, type PointerCommand, type PointerReply } from './hostPointer'
import {
  DesktopUnavailableError,
  type CuaContent,
  type CuaResult,
  type DesktopAdapter,
  type DesktopConfig,
  type DesktopInstance
} from './types'

const LOCK_CHECK = `
from gi.repository import Gio
name = 'org.gnome.ScreenSaver'
bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
reply = bus.call_sync(name, '/org/gnome/ScreenSaver', name, 'GetActive', None, None,
                      Gio.DBusCallFlags.NO_AUTO_START, 1000, None)
print('locked' if reply.unpack()[0] else 'unlocked')
`

function screenLocked(python: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    execFile(python, ['-I', '-c', LOCK_CHECK], { env, signal, timeout: 3000 }, (error, stdout) => {
      if (error || !['locked', 'unlocked'].includes(stdout.trim())) reject(new Error('Screen lock state unavailable'))
      else resolve(stdout.trim() === 'locked')
    })
  })
}

function inputResult(reply: PointerReply): CuaResult {
  return reply.ok
    ? { content: [{ type: 'text', text: 'done' }], isError: false, structuredContent: {} }
    : { content: [], isError: true, structuredContent: { code: reply.code } }
}

const CUA_START_MS = 20000
// The display's own variables, so cua-driver and the helper reach the user's X server, session bus and accessibility bus.
const SESSION_ENV = ['DISPLAY', 'XAUTHORITY', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

export interface HostRuntime {
  cuaDriver: string | null
  python: string | null
}

export function resolveHostRuntime(env: NodeJS.ProcessEnv, cuaDriver: string | null): HostRuntime {
  return { cuaDriver, python: onPath('python3', env.PATH ?? '') }
}

/** Fixed names so the turn prompt can explain how to make the selected backend ready. */
export function hostMissing(session: HostSession, runtime: HostRuntime, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'linux') return ['Linux']
  const { env, backend, gnome, helper, portalPython } = session
  if (env.ZUMIBOT_MODE !== 'local') return ['Local mode']
  const missing: string[] = []
  if ((!env.DISPLAY && !env.WAYLAND_DISPLAY) || (backend === 'x11' && !env.DISPLAY)) missing.push('a desktop session')
  if (!runtime.cuaDriver) missing.push('cua-driver')
  if (backend === 'x11') {
    if (!runtime.python) missing.push('Python 3')
  } else {
    if (gnome === null || gnome < 45 || gnome > 49) missing.push('GNOME 45 to 49')
    else if (helper === null || helper < 10) missing.push('the GNOME helper extension')
    if (!portalPython) missing.push('Python 3 with GObject (python3-gi)')
  }
  return missing
}

function sessionEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { PATH: env.PATH ?? '/usr/local/bin:/usr/bin:/bin' }
  for (const name of SESSION_ENV) if (env[name]) out[name] = env[name]
  return out
}

function toResult(result: { content: unknown[]; isError?: boolean; structuredContent?: unknown }): CuaResult {
  const content: CuaContent[] = []
  for (const block of result.content as { type: string; text?: string; mimeType?: string; data?: string }[]) {
    if (block.type === 'text' && typeof block.text === 'string') content.push({ type: 'text', text: block.text })
    else if (block.type === 'image' && block.mimeType && block.data)
      content.push({ type: 'image', mimeType: block.mimeType, data: block.data })
  }
  const s = result.structuredContent
  return {
    content,
    isError: result.isError === true,
    structuredContent: s && typeof s === 'object' && !Array.isArray(s) ? (s as Record<string, unknown>) : null
  }
}

/** `env` is the server's own (Local mode inherits the user's session); only the display variables reach the children. */
export function createHostAdapter(o: {
  runtime: HostRuntime
  env?: NodeJS.ProcessEnv
  log?: (line: string) => void
  portal?: ReturnType<typeof createPortalHands>
  readSession?: typeof readHostSession
  spawn?: typeof spawn
  screenLocked?: typeof screenLocked
}): DesktopAdapter {
  const serverEnv = o.env ?? process.env
  const log = o.log ?? ((line: string) => console.error(line))
  return {
    async launch(dir: string, config: DesktopConfig, signal: AbortSignal): Promise<DesktopInstance> {
      // A dead display can be followed immediately by a new session, before the planning cache expires.
      const session = await (o.readSession ?? readHostSession)({ ...serverEnv })
      const missing = hostMissing(session, o.runtime)
      if (missing.length) throw new DesktopUnavailableError(missing)
      const { env, portalPython } = session
      const wayland = session.backend === 'gnome-wayland'
      if (wayland && !o.portal) throw new Error('Desktop input unavailable')
      const childEnv = sessionEnv(env)
      if (wayland) {
        childEnv.WAYLAND_DISPLAY = env.WAYLAND_DISPLAY
        childEnv.XDG_SESSION_TYPE = env.XDG_SESSION_TYPE
        childEnv.XDG_CURRENT_DESKTOP = env.XDG_CURRENT_DESKTOP
      }
      // The profile id names the X devices, so a leftover of this agent's is found and removed by the next start.
      const name = `ZumiBot agent ${basename(dir)
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 8)}`
      // Before cua-driver turns accessibility on: the screen reader (Orca) must not come up with it.
      const reader = await guardScreenReader(onPath('gsettings', env.PATH ?? ''), childEnv)
      const cua = (o.spawn ?? spawn)(o.runtime.cuaDriver!, ['mcp', '--direct', '--no-overlay'], {
        env: { ...childEnv, ...CUA_ENV, ...(wayland ? { CUA_DRIVER_RS_ENABLE_WAYLAND: '1' } : {}) },
        stdio: ['pipe', 'pipe', 'ignore']
      }) as ChildProcessByStdio<Writable, Readable, null>
      cua.stdin.on('error', () => {})
      let pointer: Hands | undefined
      let closed = false
      const exitCbs: (() => void)[] = []
      const client = new Client({ name: 'zumibot', version: '1.0.0' })
      client.onerror = () => {}
      const shutdown = async () => {
        if (closed) return
        closed = true
        await Promise.allSettled([pointer?.close(), client.close()])
        reader.stop()
        if (cua.exitCode === null && cua.signalCode === null) {
          const gone = new Promise<void>((r) => cua.once('exit', () => r()))
          const timer = setTimeout(() => cua.kill('SIGKILL'), 3000)
          cua.kill('SIGTERM')
          await gone
          clearTimeout(timer)
        }
      }
      const died = () => {
        if (closed) return
        log('My computer: a helper exited; stopping the agent pointer')
        void shutdown().finally(() => {
          for (const cb of exitCbs.splice(0)) cb()
        })
      }
      try {
        await client.connect(new CuaTransport(cua, log), { signal, timeout: CUA_START_MS })
        await client.request({ method: 'tools/list' }, ListToolsResultSchema, { signal, timeout: CUA_START_MS })
        const readScreen = async (signal: AbortSignal, timeout: number) => {
          const size = await client.request(
            { method: 'tools/call', params: { name: 'get_screen_size', arguments: {} } },
            CallToolResultSchema,
            { signal, timeout }
          )
          const s = toResult(size).structuredContent
          const width = typeof s?.width === 'number' ? Math.round(s.width) : 0
          const height = typeof s?.height === 'number' ? Math.round(s.height) : 0
          if (width < 64 || height < 64) throw new Error('Screen size unknown')
          return { width, height, scale: Math.max(1, Math.max(width, height) / HOST_IMAGE_MAX) }
        }
        let screen = await readScreen(signal, CUA_START_MS)
        pointer = wayland ? o.portal!.forAgent(portalPython!, childEnv) : await HostPointer.start(o.runtime.python!, name, childEnv, signal)
        cua.once('exit', died)
        pointer.onExit(died)
        if (cua.exitCode !== null || cua.signalCode !== null) throw new Error('Desktop unavailable')
        const generation = randomBytes(12).toString('hex')
        const display = Number(/:(\d+)/.exec(env.DISPLAY ?? '')?.[1] ?? 0)
        const p = pointer
        const instance: DesktopInstance = {
          generation,
          vncSocket: '',
          display,
          get screen() {
            return screen
          },
          async measure(callSignal) {
            screen = await readScreen(callSignal, config.commandMs)
          },
          ...(wayland
            ? { prepareInput: async (s: AbortSignal) => inputResult(await p.prepare(s)), sharesEnded: () => p.sharesEnded?.() ?? 0 }
            : {}),
          async call(tool, args, callSignal) {
            if (closed) throw new Error('Desktop unavailable')
            if (tool === POINTER_TOOL) return inputResult(await p.request(args as unknown as PointerCommand, callSignal))
            if (wayland) {
              try {
                if (await (o.screenLocked ?? screenLocked)(portalPython!, childEnv, callSignal))
                  return inputResult({ ok: false, code: 'locked' })
              } catch {
                return inputResult({ ok: false, code: 'desktop_error' })
              }
            }
            try {
              return toResult(
                await client.request({ method: 'tools/call', params: { name: tool, arguments: args } }, CallToolResultSchema, {
                  signal: callSignal,
                  timeout: config.commandMs + 5000
                })
              )
            } catch {
              // The SDK's message may quote cua-driver; callers get a fixed text.
              throw new Error(closed ? 'Desktop unavailable' : 'Desktop command did not complete')
            }
          },
          isClosed: () => closed,
          onExit(cb) {
            if (closed) {
              queueMicrotask(cb)
              return () => {}
            }
            exitCbs.push(cb)
            return () => {
              const at = exitCbs.indexOf(cb)
              if (at >= 0) exitCbs.splice(at, 1)
            }
          },
          close: shutdown
        }
        return instance
      } catch (error) {
        await shutdown()
        throw signal.aborted ? new Error('Desktop start cancelled') : error
      }
    }
  }
}
