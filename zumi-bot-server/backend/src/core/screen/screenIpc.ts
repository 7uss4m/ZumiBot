import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { SCREEN_SERVER, SCREEN_SURFACES, cleanScreenSource, type ScreenSurfaceKind } from '@zumibot/shared/screen'
import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import type { BridgeHttp } from '../ipc/bridgeHttp'
import { httpSpec, ipcBridge } from '../ipc/bridgeRoute'
import { screenMcpServer } from './screenMcp'
import { ipcEndpoint, secureEndpoint } from '../ipc/ipcEndpoint'
import { exact, LineIpcClient, pendingLimit, readLines, record, requestLimit, send } from '../ipc/lineIpc'
import { resolveBrowserRuntime, type BrowserRuntime } from '../browser/browserRuntime'
import { parseScreenCall } from './screenTools'
import type { ScreenFailure, ScreenOutcome, ScreenOwner } from './screenRequests'

export interface ScreenTurn {
  args: string[]
  mcp: McpServerSpec
  env: NodeJS.ProcessEnv
  dispose(): void
}
export type ScreenIpcService = {
  look(owner: ScreenOwner, reason: string, signal: AbortSignal): Promise<ScreenOutcome>
}
type Runtime = Pick<BrowserRuntime, 'node' | 'screenBridgeEntry' | 'electronNode'>

const unavailable = () => new Error('Screen sharing unavailable')
const FAILURES: readonly string[] = ['denied', 'stopped', 'expired', 'interrupted', 'unavailable'] satisfies ScreenFailure[]

type ScreenCommand = { type: 'look'; reason: string }
/** The frame as it crosses the socket, base64; never a Buffer. */
type ScreenWire =
  | { ok: true; mime: string; data: string; width: number; height: number; source?: string; surface?: ScreenSurfaceKind }
  | { ok: false; status: string }

/** Throws on a command the server would refuse; the client runs the same check before sending. */
function parseScreenCommand(command: unknown): ScreenCommand {
  if (!record(command) || command.type !== 'look' || !exact(command, ['type', 'reason'])) throw unavailable()
  return { type: 'look', reason: parseScreenCall('screen_look', { reason: command.reason }).reason }
}

interface Conn {
  token?: string
  requests: Map<number, AbortController>
}

export async function serveScreenIpc(options: {
  service: ScreenIpcService
  /** The wait limit; the CLI's tool timeout outlasts it by a minute. */
  waitMs: number
  socketPath?: string
  runtime?: Runtime
  /** Serves the bridge to Claude runs in this process too (bridgeHttp.ts); without it every run starts the process. */
  http?: BridgeHttp
}) {
  const { service } = options
  // Once: resolving probes the disk synchronously, and every attempt of every turn makes a screen turn.
  const runtime = options.runtime ?? resolveBrowserRuntime()
  const { ownedDir, socketPath } = await ipcEndpoint('s', options.socketPath, unavailable)
  const httpUrl = options.http?.register(
    SCREEN_SERVER,
    ipcBridge(
      (token) => ScreenIpcClient.connect(socketPath, token),
      (ipc) => screenMcpServer(ipc)
    )
  )
  const owners = new Map<string, ScreenOwner>(),
    sockets = new Map<Socket, Conn>()
  let closed = false,
    closing: Promise<void> | undefined
  // An abort is what withdraws the card when the agent's CLI dies, so every way a call can end aborts it.
  const abortAll = (conn: Conn) => {
    for (const request of conn.requests.values()) request.abort()
    conn.requests.clear()
  }
  const server = createServer((socket) => {
    if (closed || sockets.size >= 64) {
      socket.destroy()
      return
    }
    const conn: Conn = { requests: new Map() },
      requests = conn.requests
    sockets.set(socket, conn)
    let lastId = 0
    const authTimer = setTimeout(() => socket.destroy(), 5000)
    authTimer.unref()
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(authTimer)
      abortAll(conn)
      sockets.delete(socket)
    })
    readLines(socket, requestLimit, (message) => {
      if (!conn.token) {
        if (
          !exact(message, ['type', 'token']) ||
          message.type !== 'auth' ||
          typeof message.token !== 'string' ||
          message.token.length > 128 ||
          !owners.has(message.token)
        ) {
          socket.destroy()
          return
        }
        conn.token = message.token
        clearTimeout(authTimer)
        send(socket, { type: 'auth', ok: true })
        return
      }
      // Re-checked per call: dispose may have run since the auth line.
      const owner = owners.get(conn.token)
      if (!owner) {
        socket.destroy()
        return
      }
      if (message.type === 'cancel') {
        if (!exact(message, ['type', 'id']) || !Number.isSafeInteger(message.id)) {
          socket.destroy()
          return
        }
        requests.get(message.id as number)?.abort()
        return
      }
      if (
        message.type !== 'run' ||
        !exact(message, ['type', 'id', 'command']) ||
        !Number.isSafeInteger(message.id) ||
        (message.id as number) <= lastId ||
        (message.id as number) > 1e9 ||
        requests.size >= pendingLimit
      ) {
        socket.destroy()
        return
      }
      const id = message.id as number
      lastId = id
      let reason: string
      try {
        reason = parseScreenCommand(message.command).reason
      } catch {
        send(socket, { type: 'result', id, result: { ok: false, status: 'unavailable' } satisfies ScreenWire })
        return
      }
      const controller = new AbortController()
      requests.set(id, controller)
      void (async () => {
        try {
          // The chat, agent and turn come from the token alone.
          const outcome = await service.look(owner, reason, controller.signal)
          const result: ScreenWire = outcome.ok
            ? {
                ok: true,
                mime: outcome.mime,
                data: outcome.data.toString('base64'),
                width: outcome.width,
                height: outcome.height,
                ...optionalMeta(outcome)
              }
            : { ok: false, status: outcome.status }
          send(socket, { type: 'result', id, result })
        } catch {
          // No error text crosses: the agent only ever reads the fixed sentences.
          send(socket, { type: 'result', id, result: { ok: false, status: 'unavailable' } satisfies ScreenWire })
        } finally {
          requests.delete(id)
        }
      })()
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(socketPath, () => {
        server.removeListener('error', reject)
        resolve()
      })
    })
    await secureEndpoint(socketPath)
  } catch (error) {
    server.close()
    if (ownedDir) await rm(ownedDir, { recursive: true, force: true })
    throw error
  }
  return {
    socketPath,
    createScreenTurn(owner: ScreenOwner): ScreenTurn {
      if (closed) throw unavailable()
      if (!isAbsolute(runtime.screenBridgeEntry) || !isAbsolute(runtime.node)) throw unavailable()
      const token = randomBytes(32).toString('hex')
      owners.set(token, { ...owner })
      const mcp: McpServerSpec = {
        name: SCREEN_SERVER,
        command: runtime.node,
        args: [runtime.screenBridgeEntry],
        passEnv: ['ZUMIBOT_SCREEN_CAPABILITY', 'ZUMIBOT_SCREEN_IPC'],
        fixedEnv: runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {},
        timeoutMs: options.waitMs + 60000,
        ...httpSpec(httpUrl, 'ZUMIBOT_SCREEN_CAPABILITY')
      }
      return {
        // The token itself stays out of argv: it is only in the env the CLI expands the placeholders from.
        mcp,
        args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp))],
        // MCP_AUTO_BACKGROUND_MS=0: the CLI must not push a long wait to the background, the frame is the tool result.
        env: { ZUMIBOT_SCREEN_CAPABILITY: token, ZUMIBOT_SCREEN_IPC: socketPath, CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' },
        dispose() {
          owners.delete(token)
          for (const [socket, conn] of sockets)
            if (conn.token === token) {
              abortAll(conn)
              socket.destroy()
            }
        }
      }
    },
    close(): Promise<void> {
      if (closing) return closing
      closed = true
      closing = (async () => {
        owners.clear()
        for (const [socket, conn] of sockets) {
          abortAll(conn)
          socket.destroy()
        }
        await new Promise<void>((resolve) => server.close(() => resolve()))
        if (ownedDir) await rm(ownedDir, { recursive: true, force: true })
      })()
      return closing
    }
  }
}

/** One authenticated connection per bridge; the framing, auth and cancel are LineIpcClient's. */
export class ScreenIpcClient {
  private constructor(private readonly inner: LineIpcClient<ScreenCommand, ScreenWire>) {}
  static async connect(path: string, token: string): Promise<ScreenIpcClient> {
    return new ScreenIpcClient(
      await LineIpcClient.connect<ScreenCommand, ScreenWire>(path, token, { unavailable, parse: parseScreenCommand })
    )
  }
  async look(reason: string, signal: AbortSignal): Promise<ScreenOutcome> {
    const outcome = readOutcome(await this.inner.run({ type: 'look', reason }, signal))
    if (!outcome) throw unavailable()
    return outcome
  }
  close(): void {
    this.inner.close()
  }
}

const optionalMeta = (o: { source?: string; surface?: ScreenSurfaceKind }) => ({
  ...(o.source ? { source: o.source } : {}),
  ...(o.surface ? { surface: o.surface } : {})
})

/** LineIpcClient checks only `ok`; the rest of the wire is checked here before it becomes a frame. */
function readOutcome(message: Record<string, unknown>): ScreenOutcome | null {
  if (message.ok === false)
    return typeof message.status === 'string' && FAILURES.includes(message.status)
      ? { ok: false, status: message.status as ScreenFailure }
      : null
  if (
    message.ok !== true ||
    (message.mime !== 'image/png' && message.mime !== 'image/jpeg') ||
    typeof message.data !== 'string' ||
    !Number.isSafeInteger(message.width) ||
    !Number.isSafeInteger(message.height)
  )
    return null
  // The optional fields: a wrong type refuses the message; a name is cleaned again (it is read as text by the agent).
  if (message.source !== undefined && typeof message.source !== 'string') return null
  if (message.surface !== undefined && !(SCREEN_SURFACES as readonly unknown[]).includes(message.surface)) return null
  const source = typeof message.source === 'string' ? cleanScreenSource(message.source) : ''
  return {
    ok: true,
    mime: message.mime,
    data: Buffer.from(message.data, 'base64'),
    width: message.width as number,
    height: message.height as number,
    ...optionalMeta({ source, surface: message.surface as ScreenSurfaceKind | undefined })
  }
}
