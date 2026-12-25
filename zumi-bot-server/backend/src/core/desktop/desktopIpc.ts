import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import type { BridgeHttp } from '../ipc/bridgeHttp'
import { httpSpec, ipcBridge } from '../ipc/bridgeRoute'
import { desktopMcpServer } from './desktopMcp'
import type { BridgeApprove } from '../ipc/bridgeApproval'
import { createServer, type Socket } from 'node:net'
import { rm } from 'node:fs/promises'
import { ipcEndpoint, secureEndpoint } from '../ipc/ipcEndpoint'
import { dirname, isAbsolute, join } from 'node:path'
import {
  DESKTOP_ACTION_TOOLS,
  DESKTOP_SERVER,
  desktopToolName,
  HOST_DESKTOP_ACTION_TOOLS,
  HOST_DESKTOP_SERVER,
  hostDesktopToolName,
  type DesktopSurface,
  parseDesktopCommand,
  type DesktopCommand,
  type DesktopHandoff,
  type DesktopOwner,
  type DesktopResult
} from '@zumibot/shared/desktop'
import { exact, pendingLimit, readLines, requestLimit, send, LineIpcClient } from '../ipc/lineIpc'
import type { BrowserCapabilities } from '../browser/browserCapabilities'
import type { DesktopManager } from './desktopManager'
import { desktopPrompt, hostDesktopPrompt } from './desktopPrompt'
import { resolveDesktopRuntime, type DesktopRuntime } from './desktopRuntime'
import { boundDesktopResult } from './desktopTools'

export type DesktopIpcManager = Pick<DesktopManager, 'run' | 'endTurn' | 'registerTurn'>
export interface DesktopTurnOptions {
  side?: boolean
  approve?: BridgeApprove
}
export interface DesktopTurn {
  args: string[]
  mcp: McpServerSpec
  /** All MCP server specs of a combined turn (own desktop + My computer); absent when `mcp` is the only one. */
  servers?: McpServerSpec[]
  env: NodeJS.ProcessEnv
  prompt: string
  dispose(): Promise<void>
}
// The free ops are the list, so an op added later waits for a card until someone decides it only looks.
const FREE_OPS: ReadonlySet<DesktopCommand['op']> = new Set<DesktopCommand['op']>([
  'screenshot',
  'windows',
  'apps',
  'windowState',
  'zoom',
  'requestUserAction',
  'release'
])
function actionToolName(surface: DesktopSurface, op: DesktopCommand['op']): string | null {
  if (FREE_OPS.has(op)) return null
  // The one op whose tool has another name; the card, its typed-text hiding and Claude's spent answer all go by the tool's.
  const tool = op === 'batch' ? 'actions' : op
  return surface === 'host' ? hostDesktopToolName(`my_computer_${tool}`) : desktopToolName(`desktop_${tool}`)
}
type Runtime = Pick<DesktopRuntime, 'node' | 'bridgeEntry' | 'electronNode'>
const unavailable = () => new Error('Desktop unavailable')
// Turn ids are random and single-use: the most recent ones are enough to refuse a reuse, and the set stays bounded.
const USED_TURN_IDS = 10000

/**
 * Every action tool asks for approval on each call, even when the agent file or user settings allow it: the agent's own
 * desktop and the user's screen ("My computer") alike, so one set covers a turn that has both.
 */
export const DESKTOP_ASK_RULES: readonly string[] = Object.freeze([
  ...DESKTOP_ACTION_TOOLS.map(desktopToolName),
  ...HOST_DESKTOP_ACTION_TOOLS.map(hostDesktopToolName)
])
/** The bridge's env per surface: a turn with both desktops carries both capabilities, so the names differ. */
export const SURFACE_ENV = {
  own: { capability: 'ZUMIBOT_DESKTOP_CAPABILITY', ipc: 'ZUMIBOT_DESKTOP_IPC' },
  host: { capability: 'ZUMIBOT_COMPUTER_CAPABILITY', ipc: 'ZUMIBOT_COMPUTER_IPC' }
} as const
export const DESKTOP_ASK_SETTINGS: string = JSON.stringify({ permissions: { ask: DESKTOP_ASK_RULES } })

export async function serveDesktopIpc(options: {
  manager: DesktopIpcManager
  capabilities: BrowserCapabilities
  runtime?: Runtime
  surface?: DesktopSurface
  /** Serves the bridge to Claude runs in this process too (bridgeHttp.ts); without it every run starts the process. */
  http?: BridgeHttp
}) {
  const { manager, capabilities } = options
  const surface = options.surface ?? 'own'
  const names = SURFACE_ENV[surface]
  const { ownedDir, socketPath } = await ipcEndpoint(surface === 'host' ? 'o' : 'd', undefined, unavailable)
  const httpUrl = options.http?.register(
    surface === 'host' ? HOST_DESKTOP_SERVER : DESKTOP_SERVER,
    ipcBridge(
      (token) => DesktopIpcClient.connect(socketPath, token),
      (ipc) => desktopMcpServer(ipc, surface)
    )
  )
  const sockets = new Set<Socket>(),
    turns = new Map<string, DesktopTurn>(),
    turnGates = new Map<string, DesktopTurnOptions>(),
    usedTurnIds = new Set<string>()
  let closed = false,
    closing: Promise<void> | undefined
  const server = createServer((socket) => {
    if (closed || sockets.size >= 64) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    let token: string | undefined,
      unwatch = () => {},
      lastId = 0
    const requests = new Map<number, AbortController>()
    const authTimer = setTimeout(() => socket.destroy(), 5000)
    authTimer.unref()
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(authTimer)
      unwatch()
      sockets.delete(socket)
      for (const request of requests.values()) request.abort()
      requests.clear()
    })
    readLines(socket, requestLimit, (message) => {
      if (!token) {
        if (
          !exact(message, ['type', 'token']) ||
          message.type !== 'auth' ||
          typeof message.token !== 'string' ||
          message.token.length > 128 ||
          !capabilities.resolve(message.token)
        ) {
          socket.destroy()
          return
        }
        token = message.token
        clearTimeout(authTimer)
        unwatch = capabilities.onRevoke(token, () => {
          for (const c of requests.values()) c.abort()
          socket.destroy()
        })
        send(socket, { type: 'auth', ok: true })
        return
      }
      // The owner always comes from the capability; a message has no owner, agent or profile field.
      const owner = capabilities.resolve(token)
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
        !exact(message, ['type', 'id', 'command']) ||
        message.type !== 'run' ||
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
      let command: DesktopCommand
      try {
        command = parseDesktopCommand(message.command)
      } catch {
        send(socket, { type: 'result', id, error: true })
        return
      }
      const controller = new AbortController()
      requests.set(id, controller)
      void (async () => {
        try {
          const gate = turnGates.get(owner.turnId)
          if (gate?.side) {
            send(socket, { type: 'result', id, result: { ok: false, code: 'denied', message: 'No tools in a side answer' } })
            return
          }
          const toolName = actionToolName(surface, command.op)
          if (toolName !== null) {
            // No approver, no action: a caller that forgot one must never act unseen.
            if (!gate?.approve) {
              send(socket, { type: 'result', id, result: { ok: false, code: 'denied', message: 'Needs your approval in the chat' } })
              return
            }
            const { op: _op, ...input } = command
            const verdict = await gate.approve({ toolName, input: input as Record<string, unknown>, signal: controller.signal })
            if (!verdict.allow) {
              send(socket, { type: 'result', id, result: { ok: false, code: 'denied', message: verdict.reason } })
              return
            }
            // Stop or a dropped bridge while the card waited.
            if (controller.signal.aborted) throw unavailable()
          }
          const result = boundDesktopResult(await manager.run(owner, command, controller.signal))
          send(socket, { type: 'result', id, result })
        } catch {
          send(socket, { type: 'result', id, error: true })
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
    /** A side run (/btw) gets its own capability and no handoff cards, and no `--settings`: it passes its own deny hook. */
    async createDesktopTurn(
      owner: DesktopOwner,
      onHandoff: (handoff: DesktopHandoff) => Promise<void>,
      o: DesktopTurnOptions = {}
    ): Promise<DesktopTurn> {
      owner = { ...owner }
      if (closed || usedTurnIds.has(owner.turnId)) throw unavailable()
      const runtime = options.runtime ?? resolveDesktopRuntime()
      if (!isAbsolute(runtime.bridgeEntry) || !isAbsolute(runtime.node)) throw unavailable()
      usedTurnIds.add(owner.turnId)
      if (usedTurnIds.size > USED_TURN_IDS) usedTurnIds.delete(usedTurnIds.values().next().value!)
      const grant = capabilities.issue(owner)
      let unregister = () => {}
      if (!o.side) {
        try {
          unregister = manager.registerTurn(owner.turnId, onHandoff)
        } catch {
          grant.revoke()
          throw unavailable()
        }
      }
      // alwaysLoad: deferred behind tool search, the agent's first desktop step was a ToolSearch turn (about 1 s) every turn.
      const mcp: McpServerSpec = {
        name: surface === 'host' ? HOST_DESKTOP_SERVER : DESKTOP_SERVER,
        command: runtime.node,
        args: [runtime.bridgeEntry],
        passEnv: [names.capability, names.ipc],
        fixedEnv: {
          ...(runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          ...(surface === 'host' ? { ZUMIBOT_DESKTOP_SURFACE: 'host' } : {})
        },
        alwaysLoad: true,
        timeoutMs: 86400000,
        ...httpSpec(httpUrl, names.capability)
      }
      let disposing: Promise<void> | undefined
      const turn: DesktopTurn = {
        mcp,
        args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp)), ...(o.side ? [] : ['--settings', DESKTOP_ASK_SETTINGS])],
        env: {
          [names.capability]: grant.token,
          [names.ipc]: socketPath,
          CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
          CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0'
        },
        prompt: surface === 'host' ? hostDesktopPrompt : desktopPrompt,
        dispose() {
          grant.revoke()
          turnGates.delete(owner.turnId)
          disposing ??= (async () => {
            try {
              await manager.endTurn(owner.turnId)
            } finally {
              unregister()
              if (turns.get(owner.turnId) === turn) turns.delete(owner.turnId)
            }
          })()
          return disposing
        }
      }
      if (o.side || o.approve)
        turnGates.set(owner.turnId, { ...(o.side ? { side: true } : {}), ...(o.approve ? { approve: o.approve } : {}) })
      turns.set(owner.turnId, turn)
      return turn
    },
    close(): Promise<void> {
      if (closing) return closing
      closed = true
      closing = (async () => {
        const drained = Promise.allSettled([...turns.values()].map((turn) => turn.dispose()))
        turnGates.clear()
        for (const socket of sockets) socket.destroy()
        await drained
        await new Promise<void>((resolve) => server.close(() => resolve()))
        if (ownedDir) await rm(ownedDir, { recursive: true, force: true })
      })()
      return closing
    }
  }
}

export type DesktopIpcClient = LineIpcClient<DesktopCommand, DesktopResult>
export const DesktopIpcClient = {
  connect: (path: string, token: string): Promise<DesktopIpcClient> =>
    LineIpcClient.connect<DesktopCommand, DesktopResult>(path, token, { unavailable, parse: parseDesktopCommand })
}
