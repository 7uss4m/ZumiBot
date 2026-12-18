import { createConnection, createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  createdMiniAppId,
  MINIAPP_CREATE_TOOL,
  MINIAPP_PROBE_REFUSAL,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_SET_REFRESH_TOOL,
  MINIAPP_UPDATE_TOOL
} from '@zumibot/shared/miniApps'
import { resolveBrowserRuntime, type BrowserRuntime } from '../browser/browserRuntime'
import type { BridgeApprove } from '../ipc/bridgeApproval'
import { ipcEndpoint, secureEndpoint } from '../ipc/ipcEndpoint'
import { exact, readLines, record, send } from '../ipc/lineIpc'
import { claudeMcpConfig, type McpServerSpec } from '../ipc/mcpSpec'
import type { BridgeHttp } from '../ipc/bridgeHttp'
import { httpSpec, ipcBridge } from '../ipc/bridgeRoute'
import { miniAppMcpServer } from './miniAppMcp'
import type { MiniAppAgentService } from './miniAppAgentService'
import {
  isMiniAppWrite,
  MINIAPP_ASK_SETTINGS,
  MINIAPP_READONLY_REFUSAL,
  MINIAPP_SERVER,
  parseMiniAppWire,
  type MiniAppCall
} from './miniAppTools'

export type MiniAppIpcService = Pick<
  MiniAppAgentService,
  'agentList' | 'agentGet' | 'agentSetData' | 'agentUpdate' | 'agentCreate' | 'agentSetRefresh'
> & {
  ownedAppIds?: MiniAppAgentService['ownedAppIds']
}

export interface MiniAppOwner {
  chatId: string
  agent: () => string
  turn: string
  planning?: () => boolean
  approve?: BridgeApprove
  onCreated?: (id: string) => void
  side?: true
  probe?: true
  readOnly?: true
}

export interface MiniAppTurn {
  args: string[]
  mcp: McpServerSpec
  env: NodeJS.ProcessEnv
  dispose(): void
}

type Runtime = Pick<BrowserRuntime, 'node' | 'miniAppBridgeEntry' | 'electronNode'>

const requestLimit = 768 * 1024
const responseLimit = 1024 * 1024
const pendingLimit = 16
const unavailable = () => new Error('Mini-apps unavailable')
const SAFE_MESSAGE = /^[A-Za-z0-9 .,:;'"(){}?_/-]{1,300}$/

function errorText(error: unknown): string {
  return error instanceof Error && SAFE_MESSAGE.test(error.message) && !/^[A-Z]+:/.test(error.message) && !error.message.includes('/')
    ? error.message
    : unavailable().message
}

export async function serveMiniAppIpc(options: { service: MiniAppIpcService; socketPath?: string; runtime?: Runtime; http?: BridgeHttp }) {
  const { service } = options
  const runtime = options.runtime ?? resolveBrowserRuntime()
  const { ownedDir, socketPath } = await ipcEndpoint('m', options.socketPath, unavailable)
  const owners = new Map<string, MiniAppOwner>()
  // A read-only turn's list, as its bridge process reads from its env; the IPC refuses its writes either way.
  const httpUrl = options.http?.register(
    MINIAPP_SERVER,
    ipcBridge(
      (token: string) => MiniAppIpcClient.connect(socketPath, token),
      (ipc, token) => miniAppMcpServer(ipc, owners.get(token)?.readOnly === true)
    )
  )
  const sockets = new Map<Socket, { token?: string; calls: Map<number, AbortController> }>()
  let closed = false
  let closing: Promise<void> | undefined

  const gate = async (owner: MiniAppOwner, toolName: string, input: Record<string, unknown>, signal: AbortSignal): Promise<void> => {
    if (!owner.approve) throw new Error('Needs your approval in the chat')
    const verdict = await owner.approve({ toolName, input, signal })
    if (!verdict.allow) throw new Error(verdict.reason)
    if (signal.aborted) throw new Error('Mini-App call stopped')
  }

  const run = async (owner: MiniAppOwner, call: MiniAppCall, signal: AbortSignal): Promise<string> => {
    if (owner.side && !owner.probe) throw new Error('No tools in a side answer')
    if (owner.readOnly && isMiniAppWrite(call)) throw new Error(MINIAPP_READONLY_REFUSAL)
    // A scheduled check only refreshes data: no new apps, code, or schedules.
    if (owner.probe && call.op !== 'miniapps_list' && call.op !== 'miniapps_get' && call.op !== 'miniapps_set_data') {
      throw new Error(MINIAPP_PROBE_REFUSAL)
    }
    const agent = owner.agent()
    // Only a chat's main turn keeps a record: a probe's changes show nowhere, and a side run changes nothing.
    const caller = {
      chatId: owner.chatId,
      agent,
      ...(owner.probe ? { probe: true } : {}),
      ...(owner.side || owner.probe ? {} : { turn: owner.turn })
    }
    switch (call.op) {
      case 'miniapps_list':
        return service.agentList()
      case 'miniapps_get':
        return service.agentGet(call.id)
      case 'miniapps_set_data': {
        if (owner.probe) {
          if (!service.ownedAppIds || !(await service.ownedAppIds(owner.chatId, agent)).has(call.id)) {
            throw new Error('Needs your approval in the chat')
          }
        } else {
          const owned = service.ownedAppIds ? (await service.ownedAppIds(owner.chatId, agent)).has(call.id) : false
          if (owner.planning?.() || !owned) {
            await gate(owner, MINIAPP_SET_DATA_TOOL, { id: call.id, json: call.json }, signal)
          }
        }
        if (signal.aborted) throw new Error('Mini-App call stopped')
        return service.agentSetData(caller, call.id, call.json)
      }
      case 'miniapps_update': {
        await gate(
          owner,
          MINIAPP_UPDATE_TOOL,
          { id: call.id, code: call.code, ...(call.title !== undefined ? { title: call.title } : {}) },
          signal
        )
        return service.agentUpdate(caller, call.id, call.code, call.title)
      }
      case 'miniapps_create': {
        if (owner.planning?.()) {
          await gate(
            owner,
            MINIAPP_CREATE_TOOL,
            {
              title: call.title,
              format: call.format,
              code: call.code,
              ...(call.data !== undefined ? { data: call.data } : {})
            },
            signal
          )
        }
        const out = await service.agentCreate(caller, call)
        const created = createdMiniAppId(out)
        if (created) owner.onCreated?.(created)
        return out
      }
      case 'miniapps_set_refresh': {
        await gate(
          owner,
          MINIAPP_SET_REFRESH_TOOL,
          { id: call.id, every: call.every, ...(call.how !== undefined ? { how: call.how } : {}) },
          signal
        )
        return service.agentSetRefresh(caller, call.id, call.every, call.how)
      }
    }
  }

  const server = createServer((socket) => {
    if (closed || sockets.size >= 64) {
      socket.destroy()
      return
    }
    const state: { token?: string; calls: Map<number, AbortController> } = { calls: new Map() }
    sockets.set(socket, state)
    let lastId = 0
    const authTimer = setTimeout(() => socket.destroy(), 5000)
    authTimer.unref()
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(authTimer)
      for (const c of state.calls.values()) c.abort()
      state.calls.clear()
      sockets.delete(socket)
    })
    readLines(socket, requestLimit, (message) => {
      if (!state.token) {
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
        state.token = message.token
        clearTimeout(authTimer)
        send(socket, { type: 'auth', ok: true })
        return
      }
      const owner = owners.get(state.token)
      if (!owner) {
        socket.destroy()
        return
      }
      // The client gave the call up (a timeout, its own stop): a card still waiting is withdrawn, so a late Allow runs nothing.
      if (message.type === 'cancel' && exact(message, ['type', 'id'])) {
        state.calls.get(message.id as number)?.abort()
        return
      }
      if (
        !exact(message, ['type', 'id', 'call']) ||
        message.type !== 'run' ||
        !Number.isSafeInteger(message.id) ||
        (message.id as number) <= lastId ||
        (message.id as number) > 1e9 ||
        state.calls.size >= pendingLimit
      ) {
        socket.destroy()
        return
      }
      const id = message.id as number
      lastId = id
      let call: MiniAppCall
      try {
        call = parseMiniAppWire(message.call)
      } catch (error) {
        send(socket, { type: 'result', id, ok: false, text: errorText(error) })
        return
      }
      const ac = new AbortController()
      state.calls.set(id, ac)
      void (async () => {
        try {
          send(socket, { type: 'result', id, ok: true, text: await run(owner, call, ac.signal) })
        } catch (error) {
          send(socket, { type: 'result', id, ok: false, text: errorText(error) })
        } finally {
          state.calls.delete(id)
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
    createMiniAppTurn(owner: MiniAppOwner): MiniAppTurn {
      if (closed) throw unavailable()
      if (!isAbsolute(runtime.miniAppBridgeEntry) || !isAbsolute(runtime.node)) throw unavailable()
      const token = randomBytes(32).toString('hex')
      owners.set(token, { ...owner })
      const mcp: McpServerSpec = {
        name: MINIAPP_SERVER,
        command: runtime.node,
        args: [runtime.miniAppBridgeEntry],
        passEnv: ['ZUMIBOT_MINIAPPS_CAPABILITY', 'ZUMIBOT_MINIAPPS_IPC'],
        fixedEnv: {
          ...(runtime.electronNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
          ...(owner.readOnly ? { ZUMIBOT_MINIAPPS_READONLY: '1' } : {})
        },
        alwaysLoad: true,
        // A write waits on the user's card, as a desktop action does.
        timeoutMs: 86_400_000,
        ...httpSpec(httpUrl, 'ZUMIBOT_MINIAPPS_CAPABILITY')
      }
      // Side runs (non-probe) rely on the side deny-all hook; read-only runs expose no write tools; main/probe turns enforce ask rules.
      const askArgs = (owner.side && !owner.probe) || owner.readOnly ? [] : ['--settings', MINIAPP_ASK_SETTINGS]
      return {
        mcp,
        args: ['--mcp-config', JSON.stringify(claudeMcpConfig(mcp)), ...askArgs],
        env: { ZUMIBOT_MINIAPPS_CAPABILITY: token, ZUMIBOT_MINIAPPS_IPC: socketPath },
        dispose() {
          owners.delete(token)
          for (const [socket, s] of sockets)
            if (s.token === token) {
              for (const c of s.calls.values()) c.abort()
              s.calls.clear()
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
        for (const socket of sockets.keys()) socket.destroy()
        await new Promise<void>((resolve) => server.close(() => resolve()))
        if (ownedDir) await rm(ownedDir, { recursive: true, force: true })
      })()
      return closing
    }
  }
}

export class MiniAppIpcClient {
  private nextId = 0
  private readonly pending = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>()
  private constructor(private readonly socket: Socket) {}

  static async connect(path: string, token: string): Promise<MiniAppIpcClient> {
    if (!isAbsolute(path) || !token || token.length > 128) throw unavailable()
    const socket = createConnection(path)
    const client = new MiniAppIpcClient(socket)
    return await new Promise<MiniAppIpcClient>((resolve, reject) => {
      let authenticated = false
      const timer = setTimeout(() => {
        socket.destroy()
        reject(unavailable())
      }, 5000)
      timer.unref()
      const fail = () => {
        clearTimeout(timer)
        reject(unavailable())
        for (const p of client.pending.values()) p.reject(unavailable())
        client.pending.clear()
      }
      socket.on('error', fail)
      socket.on('close', fail)
      readLines(socket, responseLimit, (message) => {
        if (!authenticated) {
          if (message.type !== 'auth' || message.ok !== true) {
            socket.destroy()
            reject(unavailable())
            return
          }
          authenticated = true
          clearTimeout(timer)
          resolve(client)
          return
        }
        const p = client.pending.get(message.id as number)
        if (!p || message.type !== 'result') return
        client.pending.delete(message.id as number)
        if (typeof message.text !== 'string') p.reject(unavailable())
        else if (message.ok === true) p.resolve(message.text)
        else p.reject(new Error(message.text))
      })
      socket.once('connect', () => send(socket, { type: 'auth', token }))
    })
  }

  run(call: MiniAppCall, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted || this.socket.destroyed || this.pending.size >= pendingLimit || this.nextId >= 1e9)
      return Promise.reject(unavailable())
    if (!record(call) || Buffer.byteLength(JSON.stringify(call)) > requestLimit - 100) return Promise.reject(unavailable())
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pending.delete(id)
        send(this.socket, { type: 'cancel', id })
        reject(unavailable())
      }
      const done = () => signal?.removeEventListener('abort', abort)
      signal?.addEventListener('abort', abort, { once: true })
      this.pending.set(id, {
        resolve: (text) => (done(), resolve(text)),
        reject: (error) => (done(), reject(error))
      })
      send(this.socket, { type: 'run', id, call })
    })
  }

  close(): void {
    this.socket.destroy()
  }
}
