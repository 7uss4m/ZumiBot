import { createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  INPUT_COMMAND_MAX,
  INPUT_PROGRAMS,
  INPUT_PROMPT_MAX,
  INPUT_VALUE_MAX,
  inputLink,
  type InputProgram
} from '@zumibot/shared/terminalInput'
import { ipcEndpoint, secureEndpoint, usesPipes } from '../ipc/ipcEndpoint'
import { exact, LineIpcClient, pendingLimit, readLines, record, requestLimit, send } from '../ipc/lineIpc'
import type { InputFailure, InputOutcome, InputOwner } from './inputRequests'

export interface InputTurn {
  env: NodeJS.ProcessEnv
  dispose(): void
}
export type InputIpcService = {
  ask(owner: InputOwner, o: { program: InputProgram; prompt: string; command?: string }, signal: AbortSignal): Promise<InputOutcome>
  link(owner: InputOwner, url: string): Promise<boolean>
}
export interface InputRuntime {
  node: string
  entry: string
  electronNode: boolean
}

const unavailable = () => new Error('Terminal input unavailable')
const FAILURES: readonly string[] = ['cancelled', 'expired', 'interrupted', 'unavailable'] satisfies InputFailure[]

export type InputCommand = { type: 'ask'; program: InputProgram; prompt: string; command?: string } | { type: 'link'; url: string }
type InputWire = { ok: true; value?: string } | { ok: false; status: string }

/** Throws on a command the server would refuse; the client runs the same check before sending. */
export function parseInputCommand(command: unknown): InputCommand {
  if (!record(command)) throw unavailable()
  if (command.type === 'link') {
    if (!exact(command, ['type', 'url']) || typeof command.url !== 'string') throw unavailable()
    const url = inputLink(command.url)
    if (!url) throw unavailable()
    return { type: 'link', url }
  }
  if (
    command.type !== 'ask' ||
    !exact(command, ['type', 'program', 'prompt', 'command']) ||
    !(INPUT_PROGRAMS as readonly unknown[]).includes(command.program) ||
    typeof command.prompt !== 'string' ||
    command.prompt.length > INPUT_PROMPT_MAX * 4 ||
    (command.command !== undefined && (typeof command.command !== 'string' || command.command.length > INPUT_COMMAND_MAX * 4))
  )
    throw unavailable()
  return {
    type: 'ask',
    program: command.program as InputProgram,
    prompt: command.prompt,
    ...(typeof command.command === 'string' ? { command: command.command } : {})
  }
}

// Single quotes for sh: the only character to escape is the quote itself.
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** The two scripts the env points at: sudo, ssh and git exec a path, never a command line, so each is a file of its own. */
export function helperScripts(runtime: InputRuntime): { ask: string; link: string } {
  const run = `${runtime.electronNode ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}exec ${shQuote(runtime.node)} ${shQuote(runtime.entry)}`
  return { ask: `#!/bin/sh\n${run} ask "$@"\n`, link: `#!/bin/sh\n${run} link "$@"\n` }
}

interface Conn {
  token?: string
  requests: Map<number, AbortController>
}

export async function serveInputIpc(options: { service: InputIpcService; runtime: InputRuntime; socketPath?: string }) {
  const { service, runtime } = options
  // POSIX only: Windows has no askpass for sudo, and a pipe folder cannot hold the helper scripts.
  if (usesPipes()) throw unavailable()
  const { ownedDir, socketPath } = await ipcEndpoint('i', options.socketPath, unavailable)
  const scriptDir = ownedDir ?? join(socketPath, '..')
  const askScript = join(scriptDir, 'askpass'),
    linkScript = join(scriptDir, 'browser')
  const owners = new Map<string, InputOwner>(),
    sockets = new Map<Socket, Conn>()
  let closed = false,
    closing: Promise<void> | undefined
  // An abort is what withdraws the card when the program dies (Bash's timeout, Stop), so every way a call can end aborts it.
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
      let command: InputCommand
      try {
        command = parseInputCommand(message.command)
      } catch {
        send(socket, { type: 'result', id, result: { ok: false, status: 'unavailable' } satisfies InputWire })
        return
      }
      const controller = new AbortController()
      requests.set(id, controller)
      void (async () => {
        try {
          // The chat, agent and turn come from the token alone.
          let result: InputWire
          if (command.type === 'link') {
            result = (await service.link(owner, command.url)) ? { ok: true } : { ok: false, status: 'unavailable' }
          } else {
            const { type: _t, ...ask } = command
            const outcome = await service.ask(owner, ask, controller.signal)
            result = outcome.ok ? { ok: true, value: outcome.value } : { ok: false, status: outcome.status }
          }
          send(socket, { type: 'result', id, result })
        } catch {
          // No error text crosses: the helper only ever reads a status.
          send(socket, { type: 'result', id, result: { ok: false, status: 'unavailable' } satisfies InputWire })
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
    const scripts = helperScripts(runtime)
    await writeFile(askScript, scripts.ask, { mode: 0o700 })
    await writeFile(linkScript, scripts.link, { mode: 0o700 })
    // writeFile's mode is cut by the umask; the scripts must stay executable.
    await chmod(askScript, 0o700)
    await chmod(linkScript, 0o700)
  } catch (error) {
    server.close()
    if (ownedDir) await rm(ownedDir, { recursive: true, force: true })
    throw error
  }
  return {
    socketPath,
    createInputTurn(owner: InputOwner): InputTurn {
      if (closed) throw unavailable()
      if (!isAbsolute(runtime.entry) || !isAbsolute(runtime.node)) throw unavailable()
      const token = randomBytes(32).toString('hex')
      owners.set(token, { ...owner })
      return {
        // Env only: no tool and no prompt change, so the tool list and the prompt cache stay as they were.
        env: {
          ZUMIBOT_INPUT_CAPABILITY: token,
          ZUMIBOT_INPUT_IPC: socketPath,
          SUDO_ASKPASS: askScript,
          SSH_ASKPASS: askScript,
          // OpenSSH 8.4+: use the helper though DISPLAY is unset.
          SSH_ASKPASS_REQUIRE: 'force',
          GIT_ASKPASS: askScript,
          BROWSER: linkScript
        },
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

/** The helper's one connection; the framing, auth and cancel are LineIpcClient's. */
export class InputIpcClient {
  private constructor(private readonly inner: LineIpcClient<InputCommand, InputWire>) {}
  static async connect(path: string, token: string): Promise<InputIpcClient> {
    return new InputIpcClient(await LineIpcClient.connect<InputCommand, InputWire>(path, token, { unavailable, parse: parseInputCommand }))
  }
  async ask(o: { program: InputProgram; prompt: string; command?: string }, signal: AbortSignal): Promise<InputOutcome> {
    const m = (await this.inner.run({ type: 'ask', ...o }, signal)) as Record<string, unknown>
    if (m.ok === true && typeof m.value === 'string' && m.value.length <= INPUT_VALUE_MAX) return { ok: true, value: m.value }
    if (m.ok === false && typeof m.status === 'string' && FAILURES.includes(m.status))
      return { ok: false, status: m.status as InputFailure }
    throw unavailable()
  }
  async link(url: string, signal: AbortSignal): Promise<boolean> {
    return (await this.inner.run({ type: 'link', url }, signal)).ok
  }
  close(): void {
    this.inner.close()
  }
}
