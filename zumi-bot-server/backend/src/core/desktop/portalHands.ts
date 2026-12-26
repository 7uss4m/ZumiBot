import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, rename, unlink, writeFile } from 'node:fs/promises'
import type { Readable, Writable } from 'node:stream'
import type { PointerCommand, PointerReply } from './hostPointer'
import { PORTAL_SCRIPT } from './portalScript'

export interface Hands {
  prepare(signal: AbortSignal): Promise<PointerReply>
  request(command: PointerCommand, signal: AbortSignal): Promise<PointerReply>
  /** How often the user has ended the share so far; X11 shares nothing. */
  sharesEnded?(): number
  onExit(cb: () => void): void
  close(): Promise<void>
}

const MAX_TOKEN_FILE = 16384
const START_MS = 5000
const OK = { ok: true } as const
const FAILED = { ok: false, code: 'desktop_error' } as const
const CANCELLED = { ok: false, code: 'cancelled' } as const
const NOT_SHARED = { ok: false, code: 'not_shared' } as const
const CODES = new Set([
  'desktop_error',
  'display_changed',
  'focus_lost',
  'invalid_arguments',
  'locked',
  'no_target',
  'not_shared',
  'outside_shared_screen',
  'permission_denied',
  'permission_timeout',
  'unknown_key',
  'unknown_window',
  'untypable'
])

type Reply = PointerReply & { last?: number | null }
type Message = Record<string, unknown>

function tokenOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(JSON.stringify({ token: value })) <= MAX_TOKEN_FILE
    ? value
    : null
}

async function readToken(file: string): Promise<string | null> {
  try {
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > MAX_TOKEN_FILE || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)) return null
      const buffer = Buffer.alloc(MAX_TOKEN_FILE + 1)
      const { bytesRead } = await handle.read(buffer)
      return bytesRead > MAX_TOKEN_FILE ? null : tokenOf(JSON.parse(buffer.toString('utf8', 0, bytesRead))?.token)
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

async function saveToken(file: string, token: string): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, JSON.stringify({ token }), { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } catch {
    await unlink(temp).catch(() => undefined)
  }
}

class PortalChild {
  private readonly pending = new Map<number, (reply: Reply) => void>()
  private nextId = 1
  private buffer = ''
  private terminating = false
  private exited = false
  readonly gone: Promise<void>
  open = false

  constructor(
    private readonly child: ChildProcessByStdio<Writable, Readable, null>,
    onToken: (token: string) => void,
    onEnded: () => void,
    onChange: () => void
  ) {
    this.gone = new Promise<void>((resolve) => {
      const finish = () => {
        this.exited = true
        this.open = false
        this.failPending(FAILED)
        resolve()
        onChange()
      }
      child.once('exit', finish)
      child.once('close', finish)
      child.on('error', () => this.stop())
    })
    child.stdin.on('error', () => this.stop())
    child.stdout.on('error', () => this.stop())
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (!this.usable) return
      this.buffer += chunk
      let end: number
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        if (end > 65536) return this.stop()
        const line = this.buffer.slice(0, end)
        this.buffer = this.buffer.slice(end + 1)
        let message: Message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!message || typeof message !== 'object') continue
        if (message.ready === true) this.pending.get(0)?.(OK)
        else if (message.closed === true) {
          this.open = false
          // Before the replies: whoever gets one must already see the ended share.
          if (message.ended === true) onEnded()
          this.failPending(NOT_SHARED)
          onChange()
        } else if ('token' in message) {
          const token = tokenOf(message.token)
          if (token) onToken(token)
        } else if (typeof message.id === 'number') {
          const code = typeof message.code === 'string' && CODES.has(message.code) ? message.code : FAILED.code
          const last = message.last === null || Number.isSafeInteger(message.last) ? (message.last as number | null) : undefined
          this.pending.get(message.id)?.(message.ok === true ? { ok: true, last } : { ok: false, code })
        }
      }
      if (this.buffer.length > 65536) this.stop()
    })
  }

  get usable(): boolean {
    return !this.terminating && !this.exited
  }

  get busy(): boolean {
    return this.pending.size > 0
  }

  send(message: Message, signal: AbortSignal, handshake = false): Promise<Reply> {
    if (signal.aborted) return Promise.resolve(CANCELLED)
    if (!this.usable) return Promise.resolve(FAILED)
    const id = handshake ? 0 : this.nextId++
    return new Promise((resolve) => {
      const finish = (reply: Reply) => {
        this.pending.delete(id)
        if (message.op === 'open') this.open = reply.ok && this.usable
        signal.removeEventListener('abort', abort)
        resolve(reply)
      }
      const abort = () => {
        finish(CANCELLED)
        this.stop()
      }
      this.pending.set(id, finish)
      signal.addEventListener('abort', abort, { once: true })
      try {
        this.child.stdin.write(JSON.stringify(handshake ? message : { ...message, id }) + '\n')
      } catch {
        this.stop()
      }
    })
  }

  private failPending(reply: PointerReply): void {
    for (const finish of this.pending.values()) finish(reply)
  }

  stop(): void {
    if (!this.usable) return
    this.terminating = true
    this.open = false
    this.failPending(FAILED)
    // SIGTERM gives the helper time to release held input and dismiss a pending dialog.
    const hard = setTimeout(() => this.child.kill('SIGKILL'), 2000)
    hard.unref()
    void this.gone.then(() => clearTimeout(hard))
    this.child.kill('SIGTERM')
  }
}

export function createPortalHands(o: { file: string; spawn?: typeof spawn; idleMs?: number }) {
  let child: PortalChild | undefined
  let opening: { abort: AbortController; waiters: number; reply: Promise<PointerReply> } | undefined
  let idle: ReturnType<typeof setTimeout> | undefined
  let saved = Promise.resolve()
  let closed = false
  let ended = 0

  const clearIdle = () => {
    clearTimeout(idle)
    idle = undefined
  }
  const scheduleIdle = () => {
    clearIdle()
    const current = child
    if (closed || opening || !current?.open || current.busy) return
    idle = setTimeout(() => {
      if (!current.open || current.busy || opening) return
      current.open = false
      void current.send({ op: 'close' }, AbortSignal.timeout(START_MS)).then((reply) => {
        if (!reply.ok && reply.code !== 'not_shared') current.stop()
      })
    }, o.idleMs ?? 120000)
    idle.unref()
  }

  async function openSession(python: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<PointerReply> {
    try {
      if (child && !child.usable) await child.gone
      if (!child?.usable) {
        await saved
        const token = await readToken(o.file)
        if (signal.aborted || closed) return CANCELLED
        const process = (o.spawn ?? spawn)(python, ['-I', '-c', PORTAL_SCRIPT], { env, stdio: ['pipe', 'pipe', 'ignore'] })
        child = new PortalChild(
          process,
          (next) => {
            saved = saved.then(() => saveToken(o.file, next))
          },
          () => {
            ended++
            saved = saved.then(() => unlink(o.file).catch(() => undefined))
          },
          scheduleIdle
        )
        const ready = await child.send({ token }, AbortSignal.any([signal, AbortSignal.timeout(START_MS)]), true)
        if (!ready.ok) return signal.aborted ? CANCELLED : FAILED
      }
      const current = child
      const reply = await current.send({ op: 'open' }, signal)
      await saved
      if (!reply.ok) return reply
      if (!current.usable) return FAILED
      return current.open ? OK : NOT_SHARED
    } catch {
      return FAILED
    }
  }

  return {
    forAgent(python: string, env: NodeJS.ProcessEnv): Required<Hands> {
      let last: number | null = null
      const lifetime = new AbortController()
      return {
        async prepare(signal) {
          signal = AbortSignal.any([signal, lifetime.signal])
          if (signal.aborted || closed) return CANCELLED
          clearIdle()
          // Also when already open: the helper shares again if the display layout changed since.
          if (opening?.abort.signal.aborted) await opening.reply
          if (signal.aborted || closed) return CANCELLED
          if (!opening) {
            const abort = new AbortController()
            const flight = {
              abort,
              waiters: 0,
              reply: openSession(python, env, abort.signal).finally(() => {
                if (opening === flight) opening = undefined
                scheduleIdle()
              })
            }
            opening = flight
          }
          const flight = opening
          flight.waiters++
          return await new Promise<PointerReply>((resolve) => {
            const finish = (reply: PointerReply) => {
              signal.removeEventListener('abort', onAbort)
              if (--flight.waiters === 0 && opening === flight && signal.aborted) flight.abort.abort()
              resolve(reply)
            }
            const onAbort = () => finish(CANCELLED)
            signal.addEventListener('abort', onAbort, { once: true })
            void flight.reply.then((reply) => {
              if (!signal.aborted) finish(reply)
            })
          })
        },
        async request(command, signal) {
          signal = AbortSignal.any([signal, lifetime.signal])
          if (signal.aborted || closed) return CANCELLED
          if (!child?.open) return NOT_SHARED
          clearIdle()
          const reply = await child.send({ ...command, last }, signal)
          if (reply.ok && reply.last !== undefined) last = reply.last
          scheduleIdle()
          return reply.ok ? OK : reply
        },
        sharesEnded: () => ended,
        // The shared helper can restart independently of any cua-driver.
        onExit() {},
        async close() {
          lifetime.abort()
        }
      }
    },
    async close(): Promise<void> {
      closed = true
      clearIdle()
      opening?.abort.abort()
      child?.stop()
      await opening?.reply
      await child?.gone
      await saved
    }
  }
}
