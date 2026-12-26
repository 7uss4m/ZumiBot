import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { spawn } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DesktopCursor } from '@zumibot/shared/desktop'
import { createCursorHost } from '../src/main/cursorHost'

const { app, local, pipes } = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    getAppPath: () => '/dev/desktop',
    commandLine: { appendSwitch: vi.fn(), getSwitchValue: () => '/data/cursor' },
    setPath: vi.fn(),
    on: vi.fn(),
    whenReady: vi.fn(),
    isReady: vi.fn(),
    exit: vi.fn()
  },
  local: { show: vi.fn(), closeView: vi.fn(), closeAll: vi.fn() },
  pipes: {} as { stdin: PassThrough; stdout: PassThrough }
}))
vi.mock('electron', () => ({ app }))
vi.mock('node:process', () => pipes)
vi.mock('../src/main/agentCursor', () => ({ createAgentCursors: () => local }))

const cursor: DesktopCursor = { agent: 'Agent', chatId: 'chat-1', color: '#0055ff', action: 'click', x: 10, y: 20 }
const hide = { ...cursor, action: 'hide' } as const

class Child extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  kill = vi.fn()
  messages: unknown[] = []

  constructor() {
    super()
    this.stdin.on('data', (data: Buffer) => {
      for (const line of data.toString().trim().split('\n')) this.messages.push(JSON.parse(line))
    })
  }

  ready() {
    this.stdout.write('{"ready":true}\n')
  }
}

function setup(env: NodeJS.ProcessEnv = { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0' }, platform: NodeJS.Platform = 'linux') {
  const children: Child[] = []
  const spawnChild = vi.fn(() => {
    const child = new Child()
    children.push(child)
    return child
  })
  const onStop = vi.fn()
  const host = createCursorHost({ env, platform, spawn: spawnChild as unknown as typeof spawn, userData: '/data', onStop })
  return { host, spawnChild, children, onStop }
}

describe('cursor host', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    app.isPackaged = true
  })
  afterEach(() => vi.useRealTimers())

  it('draws in this process on X11 and on non-Linux platforms', () => {
    for (const [env, platform] of [
      [{ DISPLAY: ':1' }, 'linux'],
      [{ WAYLAND_DISPLAY: 'wayland-0' }, 'darwin']
    ] as const) {
      const { host, spawnChild } = setup(env, platform)
      host.show('view', cursor)
      host.closeView('view')
      host.closeAll()
      expect(spawnChild).not.toHaveBeenCalled()
      expect(local.show).toHaveBeenLastCalledWith('view', cursor)
      expect(local.closeView).toHaveBeenLastCalledWith('view')
      expect(local.closeAll).toHaveBeenCalled()
    }
  })

  it.each([true, false])('starts one child on the first Wayland event (packaged: %s)', (packaged) => {
    app.isPackaged = packaged
    const env = { DISPLAY: ':1', WAYLAND_DISPLAY: 'wayland-0', ELECTRON_RUN_AS_NODE: '1' }
    const { host, spawnChild } = setup(env)
    expect(spawnChild).not.toHaveBeenCalled()
    host.show('view', cursor)
    host.show('view', cursor)
    expect(spawnChild).toHaveBeenCalledExactlyOnceWith(
      process.execPath,
      ['--zumibot-cursor', '--ozone-platform=x11', `--user-data-dir=${join('/data', 'cursor')}`, ...(packaged ? [] : ['/dev/desktop'])],
      expect.objectContaining({ env: expect.objectContaining({ DISPLAY: ':1' }) })
    )
    const options = spawnChild.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }]
    expect(options[2].env).not.toHaveProperty('WAYLAND_DISPLAY')
    expect(options[2].env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
    expect(env.WAYLAND_DISPLAY).toBe('wayland-0')
    expect(local.show).not.toHaveBeenCalled()
  })

  it('chooses the session live on each event', () => {
    const env = { DISPLAY: ':1', XDG_SESSION_TYPE: 'x11' }
    const { host, spawnChild, children } = setup(env)
    host.show('view', cursor)
    env.XDG_SESSION_TYPE = 'wayland'
    host.show('view', cursor)
    env.XDG_SESSION_TYPE = 'x11'
    host.show('view', cursor)
    expect(local.show).toHaveBeenCalledTimes(2)
    expect(spawnChild).toHaveBeenCalledTimes(1)
    expect(children[0]!.kill).toHaveBeenCalled()
  })

  it('sends startup events in order and skips cursors already hidden or closed', () => {
    const { host, children } = setup()
    host.show('hidden', cursor)
    host.show('hidden', hide)
    host.show('removed', cursor)
    host.closeView('removed')
    host.show('cleared', cursor)
    host.closeAll()
    host.show('view', cursor)
    host.show('view', { ...cursor, x: 30 })
    host.closeView('other')
    expect(children[0]!.messages).toEqual([])
    children[0]!.ready()
    expect(children[0]!.messages).toEqual([
      { show: { viewId: 'hidden', cursor: hide } },
      { closeView: 'removed' },
      { closeAll: true },
      { show: { viewId: 'view', cursor } },
      { show: { viewId: 'view', cursor: { ...cursor, x: 30 } } },
      { closeView: 'other' }
    ])
  })

  it('survives a full start queue written at once', () => {
    const { host, children } = setup()
    host.show('view', cursor)
    children[0]!.stdin.pause()
    for (let i = 0; i < 255; i++) host.show('view', { ...cursor, x: i })
    children[0]!.ready()
    expect(children[0]!.stdin.writableLength + children[0]!.stdin.readableLength).toBeGreaterThan(16_384)
    expect(children[0]!.kill).not.toHaveBeenCalled()
  })

  it('passes Stop back with its view and chat and ignores invalid or overlong lines', () => {
    const { host, children, onStop } = setup()
    host.show('view', cursor)
    const child = children[0]!
    child.ready()
    child.stdout.write('broken\nnull\n{"stop":{"viewId":"view","chatId":4}}\n')
    child.stdout.write('{"stop":{"viewId":"bad view","chatId":"chat-1"}}\n')
    child.stdout.write(' '.repeat(20_000))
    child.stdout.write('{"stop":{"viewId":"view","chatId":"too-long-line"}}\n{"stop":{"view')
    child.stdout.write('Id":"view","chatId":"chat-1"}}\n')
    expect(onStop).toHaveBeenCalledExactlyOnceWith('view', 'chat-1')
  })

  it('draws nothing without DISPLAY or after two child failures', () => {
    const missing = setup({ XDG_SESSION_TYPE: 'wayland' })
    missing.host.show('view', cursor)
    expect(missing.spawnChild).not.toHaveBeenCalled()
    expect(local.show).not.toHaveBeenCalled()

    const { host, children, spawnChild } = setup()
    host.show('old', cursor)
    children[0]!.emit('exit', 1)
    host.show('old', hide)
    expect(spawnChild).toHaveBeenCalledTimes(1)
    host.show('new', cursor)
    children[1]!.ready()
    expect(children[1]!.messages).toEqual([{ show: { viewId: 'new', cursor } }])
    children[1]!.stdin.emit('error', new Error('pipe closed'))
    expect(() => host.show('view', cursor)).not.toThrow()
    expect(spawnChild).toHaveBeenCalledTimes(2)
  })

  it('ends an idle child after the finish animation and ends a pending child on dispose', () => {
    const { host, children, spawnChild } = setup()
    host.show('view', cursor)
    children[0]!.ready()
    host.show('view', hide)
    vi.advanceTimersByTime(61_899)
    expect(children[0]!.kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(children[0]!.kill).toHaveBeenCalledOnce()
    host.show('view', cursor)
    host.dispose()
    expect(children[1]!.kill).toHaveBeenCalledOnce()
    host.show('view', cursor)
    expect(spawnChild).toHaveBeenCalledTimes(2)
  })
})

it('keeps the cursor child isolated and validates commands until stdin closes', async () => {
  vi.clearAllMocks()
  pipes.stdin = new PassThrough()
  pipes.stdout = new PassThrough()
  let output = ''
  pipes.stdout.setEncoding('utf8').on('data', (data: string) => {
    output += data
  })
  let ready!: () => void
  app.whenReady.mockReturnValue(
    new Promise<void>((resolve) => {
      ready = resolve
    })
  )
  await import('../src/main/cursorProcess')
  expect(app.commandLine.appendSwitch).toHaveBeenCalledWith('noerrdialogs')
  expect(app.setPath).toHaveBeenCalledWith('userData', '/data/cursor')
  expect(app.on).toHaveBeenCalledExactlyOnceWith('window-all-closed', expect.any(Function))
  expect(output).toBe('')
  app.isReady.mockReturnValue(true)
  ready()
  await Promise.resolve()
  expect(output).toBe('{"ready":true}\n')

  const show = JSON.stringify({ show: { viewId: 'view', cursor } }) + '\n'
  pipes.stdin.write(JSON.stringify({ show: { viewId: 'view', cursor: { ...cursor, color: 'invalid' } } }) + '\n')
  pipes.stdin.write(' '.repeat(20_000))
  pipes.stdin.write(show)
  pipes.stdin.write(show)
  expect(local.show).toHaveBeenCalledExactlyOnceWith('view', cursor)
  pipes.stdin.write('{"closeView":"view"}\n{"closeAll":true}\n')
  expect(local.closeView).toHaveBeenCalledWith('view')
  expect(local.closeAll).toHaveBeenCalledTimes(1)
  await new Promise<void>((resolve) => {
    pipes.stdin.once('end', resolve)
    pipes.stdin.end()
  })
  expect(local.closeAll).toHaveBeenCalledTimes(2)
  expect(app.exit).toHaveBeenCalledExactlyOnceWith(0)
})
