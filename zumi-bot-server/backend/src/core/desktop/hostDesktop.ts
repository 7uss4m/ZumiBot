// "My computer": computer use on the user's own X11 screen, for a Local mode server that runs inside their session.
// Each agent's host desktop is a cua-driver (`mcp --direct`, no overlay: the shell draws the name tag) for looking,
// windows, apps and launching, plus the agent's own pointer and keyboard (hostPointer.ts) for every input, so the user's
// pointer and keyboard stay theirs. Nothing here opens a port or a viewer: the user watches their own screen.
import { spawn, type ChildProcessByStdio } from 'node:child_process'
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
import { HostPointer, type PointerCommand } from './hostPointer'
import {
  DesktopUnavailableError,
  type CuaContent,
  type CuaResult,
  type DesktopAdapter,
  type DesktopConfig,
  type DesktopInstance
} from './types'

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

/**
 * Why "My computer" cannot run here, as fixed human names (empty when it can): only a Local mode server sits in the user's
 * own session, and only X11 lets an agent have a pointer of its own.
 */
export function hostMissing(env: NodeJS.ProcessEnv, runtime: HostRuntime, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'linux') return ['Linux']
  if (env.ZUMIBOT_MODE !== 'local') return ['Local mode']
  const missing: string[] = []
  if (!env.DISPLAY || env.XDG_SESSION_TYPE === 'wayland' || env.WAYLAND_DISPLAY) missing.push('an X11 session')
  if (!runtime.cuaDriver) missing.push('cua-driver')
  if (!runtime.python) missing.push('Python 3')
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
export function createHostAdapter(o: { runtime: HostRuntime; env?: NodeJS.ProcessEnv; log?: (line: string) => void }): DesktopAdapter {
  const env = o.env ?? process.env
  const log = o.log ?? ((line: string) => console.error(line))
  return {
    async launch(dir: string, config: DesktopConfig, signal: AbortSignal): Promise<DesktopInstance> {
      const missing = hostMissing(env, o.runtime)
      if (missing.length) throw new DesktopUnavailableError(missing)
      const childEnv = sessionEnv(env)
      // The profile id names the X devices, so a leftover of this agent's is found and removed by the next start.
      const name = `ZumiBot agent ${basename(dir)
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 8)}`
      // Before cua-driver turns accessibility on: the screen reader (Orca) must not come up with it.
      const reader = await guardScreenReader(onPath('gsettings', env.PATH ?? ''), childEnv)
      const cua = spawn(o.runtime.cuaDriver!, ['mcp', '--direct', '--no-overlay'], {
        env: { ...childEnv, ...CUA_ENV },
        stdio: ['pipe', 'pipe', 'ignore']
      }) as ChildProcessByStdio<Writable, Readable, null>
      cua.stdin.on('error', () => {})
      let pointer: HostPointer | undefined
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
        const size = await client.request(
          { method: 'tools/call', params: { name: 'get_screen_size', arguments: {} } },
          CallToolResultSchema,
          { signal, timeout: CUA_START_MS }
        )
        const s = toResult(size).structuredContent
        const width = typeof s?.width === 'number' ? Math.round(s.width) : 0
        const height = typeof s?.height === 'number' ? Math.round(s.height) : 0
        if (width < 64 || height < 64) throw new Error('Screen size unknown')
        pointer = await HostPointer.start(o.runtime.python!, name, childEnv, signal)
        cua.once('exit', died)
        pointer.onExit(died)
        const scale = Math.max(1, Math.max(width, height) / HOST_IMAGE_MAX)
        const generation = randomBytes(12).toString('hex')
        const display = Number(/:(\d+)/.exec(env.DISPLAY ?? '')?.[1] ?? 0)
        const p = pointer
        const instance: DesktopInstance = {
          generation,
          vncSocket: '',
          display,
          screen: { width, height, scale },
          async call(tool, args, callSignal) {
            if (closed) throw new Error('Desktop unavailable')
            if (tool === POINTER_TOOL) {
              const reply = await p.request(args as unknown as PointerCommand, callSignal)
              return reply.ok
                ? { content: [{ type: 'text', text: 'done' }], isError: false, structuredContent: {} }
                : { content: [], isError: true, structuredContent: { code: reply.code } }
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
