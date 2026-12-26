import { app } from 'electron'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import type { DesktopCursor } from '@zumibot/shared/desktop'
import { createAgentCursors } from './agentCursor'

const LINE_MAX = 8192
const START_QUEUE_MAX = 256
// Well above a full start queue, which is a burst and not a stuck reader.
const WRITE_MAX = 1024 * 1024
const START_MS = 10_000
const IDLE_MS = 60_000
// Let agentCursor's hide delay and finish animation both run before counting idle time.
const FINISH_MS = 400 + 1500

type Command = { show: { viewId: string; cursor: DesktopCursor } } | { closeView: string } | { closeAll: true }
type Child = ChildProcessByStdio<Writable, Readable, null>
type State = { child: Child; ready: boolean; pending: Command[]; active: Map<string, number>; timer?: NodeJS.Timeout }

export const cursorViewId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)

export function readCursorLines(input: Readable, receive: (value: Record<string, unknown>) => void): void {
  let pending = ''
  let discard = false
  input.setEncoding('utf8').on('data', (chunk: string) => {
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start)
      const end = newline < 0 ? chunk.length : newline
      if (pending.length + end - start > LINE_MAX) {
        pending = ''
        discard = true
      }
      if (!discard) pending += chunk.slice(start, end)
      if (newline < 0) break
      const line = pending
      const valid = !discard
      pending = ''
      discard = false
      start = end + 1
      if (!valid) continue
      let value: unknown
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) receive(value as Record<string, unknown>)
    }
  })
}

const keyOf = ({ viewId, cursor }: { viewId: string; cursor: DesktopCursor }) => `${viewId}\n${cursor.agent}`

export function createCursorHost(o: {
  onStop(viewId: string, chatId: string): void
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  spawn?: typeof spawn
  userData: string
}) {
  const local = createAgentCursors(o)
  let current: State | undefined
  let crashes = 0
  let disposed = false
  let wasWayland = false

  function stop(state: State, failed = false): void {
    if (current !== state) return
    current = undefined
    clearTimeout(state.timer)
    if (failed) crashes++
    state.child.stdin.destroy()
    state.child.kill()
  }

  function write(state: State, command: Command): void {
    const { child, active } = state
    // A reader that stops draining the pipe must not grow the shell's write queue.
    child.stdin.write(JSON.stringify(command) + '\n')
    if (child.stdin.writableLength > WRITE_MAX) {
      stop(state, true)
      return
    }

    const now = Date.now()
    for (const [key, until] of active) {
      if (until <= now || 'closeAll' in command || ('closeView' in command && key.startsWith(command.closeView + '\n'))) active.delete(key)
    }
    if ('show' in command) {
      const key = keyOf(command.show)
      if (command.show.cursor.action !== 'hide') active.set(key, Infinity)
      else if (active.get(key) === Infinity) active.set(key, now + FINISH_MS)
    }
    clearTimeout(state.timer)
    const last = Math.max(now, ...active.values())
    if (Number.isFinite(last)) state.timer = setTimeout(() => stop(state), last - now + IDLE_MS).unref()
  }

  function start(): State | undefined {
    const env = { ...o.env }
    delete env['WAYLAND_DISPLAY']
    delete env['ELECTRON_RUN_AS_NODE']
    delete env['ELECTRON_OZONE_PLATFORM_HINT']
    delete env['NODE_OPTIONS']
    const args = ['--zumibot-cursor', '--ozone-platform=x11', `--user-data-dir=${join(o.userData, 'cursor')}`]
    if (!app.isPackaged) args.push(app.getAppPath())

    let child: Child
    try {
      child = (o.spawn ?? spawn)(process.execPath, args, { env, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch {
      crashes++
      return
    }
    const state: State = { child, ready: false, pending: [], active: new Map() }
    current = state
    const failed = () => stop(state, true)
    child.on('error', failed)
    child.once('exit', failed)
    child.stdin.on('error', failed)
    child.stdout.on('error', failed)
    child.stdout.once('end', failed)
    state.timer = setTimeout(failed, START_MS).unref()
    readCursorLines(child.stdout, (message) => {
      if (current !== state) return
      if (!state.ready && message['ready'] === true) {
        state.ready = true
        const pending = state.pending
        state.pending = []
        for (const command of pending) {
          if (current !== state) break
          write(state, command)
        }
      } else if (state.ready) {
        const { viewId, chatId } = (message['stop'] ?? {}) as Record<string, unknown>
        if (cursorViewId(viewId) && typeof chatId === 'string' && /^[\w-]{1,128}$/.test(chatId)) o.onStop(viewId, chatId)
      }
    })
    return state
  }

  function send(command: Command): void {
    if (disposed) return
    const wayland = o.platform === 'linux' && (o.env['XDG_SESSION_TYPE'] === 'wayland' || !!o.env['WAYLAND_DISPLAY'])
    if (!wayland) {
      if (current) stop(current)
      wasWayland = false
      if ('show' in command) local.show(command.show.viewId, command.show.cursor)
      else if ('closeView' in command) local.closeView(command.closeView)
      else local.closeAll()
      return
    }
    if (!wasWayland) local.closeAll()
    wasWayland = true
    if (!o.env['DISPLAY']) {
      if (current) stop(current)
      return
    }
    const draws = 'show' in command && command.show.cursor.action !== 'hide'
    const state = current ?? (draws && crashes < 2 ? start() : undefined)
    if (!state) return
    if (state.ready) {
      write(state, command)
      return
    }
    // A cursor already gone by the first paint must never flash into view.
    if (!draws) {
      state.pending = state.pending.filter((p) => {
        if (!('show' in p) || p.show.cursor.action === 'hide') return true
        if ('closeAll' in command) return false
        if ('closeView' in command) return p.show.viewId !== command.closeView
        return keyOf(p.show) !== keyOf(command.show)
      })
    }
    if (state.pending.length >= START_QUEUE_MAX) stop(state, true)
    else state.pending.push(command)
  }

  return {
    show: (viewId: string, cursor: DesktopCursor) => send({ show: { viewId, cursor } }),
    closeView: (viewId: string) => send({ closeView: viewId }),
    closeAll: () => send({ closeAll: true }),
    dispose(): void {
      disposed = true
      local.closeAll()
      if (current) stop(current)
    }
  }
}
