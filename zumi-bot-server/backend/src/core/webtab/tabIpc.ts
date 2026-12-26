import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { TAB_RESULT_MS, TAB_SERVER, parseTabCommand, tabFailureText, type TabCommand } from '@zumibot/shared/webTab'
import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import { ipcEndpoint, secureEndpoint } from '../ipc/ipcEndpoint'
import { exact, LineIpcClient, pendingLimit, readLines, requestLimit, send } from '../ipc/lineIpc'
import { resolveBrowserRuntime, type BrowserRuntime } from '../browser/browserRuntime'
import type { TabAnswer } from './tabTools'

export interface TabIpcTurn {
  args: string[]
  mcp: McpServerSpec
  env: NodeJS.ProcessEnv
  dispose(): void
}
type TabRun = (command: TabCommand) => Promise<TabAnswer>
type Runtime = Pick<BrowserRuntime, 'node' | 'tabBridgeEntry' | 'electronNode'>

const unavailable = () => new Error('Tab access unavailable')
export const UNAVAILABLE: TabAnswer = { ok: false, text: tabFailureText('unavailable') }

interface Conn {
  token?: string
  requests: Map<number, AbortController>
}

export async function serveTabIpc(options: {
  /** The wait limit; the CLI's tool timeout outlasts it by a minute. */
  waitMs: number
  socketPath?: string
  runtime?: Runtime
}) {
  // Once: resolving probes the disk synchronously, and every attempt of every turn may make a tab turn.
  const runtime = options.runtime ?? resolveBrowserRuntime()
  const { ownedDir, socketPath } = await ipcEndpoint('w', options.socketPath, unavailable)
  const runs = new Map<string, TabRun>(),
    sockets = new Map<Socket, Conn>()
  let closed = false,
    closing: Promise<void> | undefined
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
          !runs.has(message.token)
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
      const run = runs.get(conn.token)
      if (!run) {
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
      const command = parseTabCommand(message.command)
      if (!command) {
        send(socket, { type: 'result', id, result: UNAVAILABLE })
        return
      }
      const controller = new AbortController()
      requests.set(id, controller)
      void (async () => {
        try {
          // The chat and the tab come from the token alone. A call the CLI gave up gets no answer; the turn's end closes its card.
          const answer = await run(command)
          if (!controller.signal.aborted) send(socket, { type: 'result', id, result: answer })
        } catch {
          // No error text crosses: the agent only ever reads the fixed sentences.
          send(socket, { type: 'result', id, result: UNAVAILABLE })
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
    createTabTurn(run: TabRun): TabIpcTurn {
      if (closed) throw unavailable()
      if (!isAbsolute(runtime.tabBridgeEntry) || !isAbsolute(runtime.node)) throw unavailable()
      const token = randomBytes(32).toString('hex')
      runs.set(token, run)
      const mcp: McpServerSpec = {
        name: TAB_SERVER,
        command: runtime.node,
        args: [runtime.tabBridgeEntry],
        passEnv: ['ZUMIBOT_TAB_CAPABILITY', 'ZUMIBOT_TAB_IPC'],
        fixedEnv: runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {},
        // Without it the CLI hides the tools behind a search, which costs the turn a whole model call.
        alwaysLoad: true,
        timeoutMs: options.waitMs + TAB_RESULT_MS + 10_000
      }
      return {
        // The token itself stays out of argv: it is only in the env the CLI expands the placeholders from.
        mcp,
        args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp))],
        // MCP_AUTO_BACKGROUND_MS=0: the CLI must not push a long wait to the background, the page is the tool result.
        env: { ZUMIBOT_TAB_CAPABILITY: token, ZUMIBOT_TAB_IPC: socketPath, CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' },
        dispose() {
          runs.delete(token)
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
        runs.clear()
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
export class TabIpcClient {
  private constructor(private readonly inner: LineIpcClient<TabCommand, TabAnswer>) {}
  static async connect(path: string, token: string): Promise<TabIpcClient> {
    const parse = (command: unknown): unknown => {
      if (!parseTabCommand(command)) throw unavailable()
      return command
    }
    return new TabIpcClient(await LineIpcClient.connect<TabCommand, TabAnswer>(path, token, { unavailable, parse }))
  }
  async run(command: TabCommand, signal: AbortSignal): Promise<TabAnswer> {
    const answer = await this.inner.run(command, signal)
    if (typeof answer.text !== 'string') throw unavailable()
    return { ok: answer.ok, text: answer.text }
  }
  close(): void {
    this.inner.close()
  }
}
