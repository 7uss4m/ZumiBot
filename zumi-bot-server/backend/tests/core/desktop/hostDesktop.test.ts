import { describe, expect, it, vi } from 'vitest'
import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { HostPointer } from '../../../src/core/desktop/hostPointer'
import { loadDesktopConfig } from '../../../src/core/desktop/config'
import type { DesktopCommand } from '@zumibot/shared/desktop'
import {
  cuaPlan,
  inCapture,
  desktopToolCommand,
  desktopToolsFor,
  HOST_IMAGE_MAX,
  POINTER_TOOL,
  shapeResult,
  type CuaPlan,
  type PlanContext
} from '../../../src/core/desktop/desktopTools'
import type { HostSession } from '../../../src/core/desktop/hostSession'
import { createHostAdapter, hostMissing } from '../../../src/core/desktop/hostDesktop'
import { combineDesktopTurns } from '../../../src/core/desktop/desktopTurns'
import { desktopUnavailablePrompt, hostDesktopPrompt, hostUnavailablePrompt } from '../../../src/core/desktop/desktopPrompt'
import type { DesktopTurn } from '../../../src/core/desktop/desktopIpc'

const stamp = { generation: 'g1', epoch: 1, observationId: 'o1' }
// A 1920x1080 screen sent as a 1280x720 screenshot: tool coordinates times 1.5 are screen pixels.
const host = (over: Partial<PlanContext> = {}): PlanContext => ({
  desktop: { width: 1280, height: 720 },
  windows: new Map([
    [1, { pid: 10, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, zIndex: 0 }],
    [2, { pid: 20, bounds: { x: 300, y: 150, width: 600, height: 300 }, zIndex: 5 }]
  ]),
  apps: [{ name: 'Inkscape', running: false }],
  elements: new Map([['e1', { cuaToken: 's00000001:3', frame: { x: 400, y: 200, width: 40, height: 20 } }]]),
  surface: 'host',
  scale: 1.5,
  ...over
})
const plan = (command: DesktopCommand, c = host()): CuaPlan => {
  const p = cuaPlan(command, c)
  if ('error' in p) throw new Error(`unexpected plan error ${p.error.code}`)
  return p
}

describe('My computer tools', () => {
  it('lists my_computer_* tools without the handoff tool, in screen words', () => {
    const tools = desktopToolsFor('host')
    expect(tools.map((t) => t.name)).toContain('my_computer_click')
    expect(tools.map((t) => t.name)).not.toContain('my_computer_request_user_action')
    expect(tools.every((t) => !t.name.startsWith('desktop_') && !t.description.includes('desktop_'))).toBe(true)
    expect(tools.find((t) => t.name === 'my_computer_click')!.description).toMatch(/fresh screenshot and stamp on success/)
    expect(desktopToolsFor('own').map((t) => t.name)).toContain('desktop_request_user_action')
  })
  it('parses a host name only on the host surface', () => {
    expect(desktopToolCommand('my_computer_screenshot', {}, 'host')).toEqual({ op: 'screenshot' })
    expect(() => desktopToolCommand('my_computer_screenshot', {}, 'own')).toThrow()
    expect(() => desktopToolCommand('desktop_screenshot', {}, 'host')).toThrow()
    expect(() => desktopToolCommand('my_computer_request_user_action', { reason: 'x' }, 'host')).toThrow()
  })
})

describe('host plan', () => {
  it('asks for a screenshot no wider than the model sees', () => {
    expect(plan({ op: 'screenshot' }).calls).toEqual([{ tool: 'get_desktop_state', args: { max_image_dimension: HOST_IMAGE_MAX } }])
    // At 200% a 1920x1080 screen is 960x540 to GNOME, but its capture is still 1920 wide.
    expect(plan({ op: 'screenshot' }, host({ scale: 1, desktop: { width: 960, height: 540 } })).calls).toEqual([
      { tool: 'get_desktop_state', args: { max_image_dimension: 960 } }
    ])
  })
  it('zooms the same part of a window that GNOME captured larger', () => {
    const [, zoom] = plan({ op: 'zoom', windowId: 2, x1: 10, y1: 20, x2: 200, y2: 100 }).calls
    const captured = (screenshot_width: number, screenshot_height: number) =>
      inCapture(zoom, { content: [], isError: false, structuredContent: { screenshot_width, screenshot_height } })
    expect(captured(600, 300)).toMatchObject({ x1: 15, y1: 30, x2: 300, y2: 150 })
    expect(captured(1200, 600)).toMatchObject({ window_id: 2, x1: 30, y1: 60, x2: 600, y2: 300 })
    // A frame around the window is not a scale.
    expect(captured(620, 350)).toMatchObject({ x1: 15, y1: 30, x2: 300, y2: 150 })
    expect(inCapture(zoom, undefined)).toEqual(zoom.args)
  })
  it('clicks with the agent pointer, scaled, aimed at the top window under the point', () => {
    // (300, 150) * 1.5 = (450, 225): inside window 2 (z 5) and the full-screen window 1 (z 0).
    expect(plan({ op: 'click', stamp, x: 300, y: 150, button: 'right', count: 2, modifiers: ['ctrl'] }).calls).toEqual([
      { tool: POINTER_TOOL, args: { op: 'click', x: 450, y: 225, window: 2, button: 'right', count: 2, modifiers: ['ctrl'] } }
    ])
    expect(plan({ op: 'click', stamp, x: 10, y: 10 }).calls[0].args).toEqual({ op: 'click', x: 15, y: 15, window: 1 })
  })
  it('never sends input to cua-driver', () => {
    const commands: DesktopCommand[] = [
      { op: 'click', stamp, element: 'e1' },
      { op: 'drag', stamp, fromX: 1, fromY: 1, toX: 100, toY: 100 },
      { op: 'scroll', stamp, x: 5, y: 5, direction: 'down' },
      { op: 'move', stamp, x: 5, y: 5 },
      { op: 'type', stamp, text: 'hi', element: 'e1' },
      { op: 'key', stamp, keys: ['Control', 's'] }
    ]
    for (const c of commands) expect(plan(c).calls.every((call) => call.tool === POINTER_TOOL)).toBe(true)
    // Element frames are screen pixels already: the centre is not scaled again.
    expect(plan({ op: 'click', stamp, element: 'e1' }).calls[0].args).toEqual({ op: 'click', x: 420, y: 210, window: 2 })
    expect(plan({ op: 'key', stamp, keys: ['Control', 's'] }).calls[0].args).toEqual({ op: 'key', keys: ['ctrl', 's'] })
    expect(plan({ op: 'type', stamp, text: 'hi', element: 'e1' }).calls.map((c) => c.args.op)).toEqual(['click', 'type'])
  })
  it('refuses points outside the screenshot and stale elements', () => {
    expect(cuaPlan({ op: 'click', stamp, x: 1280, y: 5 }, host())).toMatchObject({ error: { code: 'out_of_bounds' } })
    expect(cuaPlan({ op: 'click', stamp, element: 'e9' }, host())).toMatchObject({ error: { code: 'stale' } })
  })
  it('brings a window up and gives it the agent keyboard', () => {
    expect(plan({ op: 'focus', stamp, windowId: 2 }).calls).toEqual([
      { tool: 'bring_to_front', args: { pid: 20, window_id: 2 } },
      { tool: POINTER_TOOL, args: { op: 'focus', window: 2 } }
    ])
    expect(cuaPlan({ op: 'focus', stamp, windowId: 9 }, host())).toMatchObject({
      error: { message: expect.stringContaining('my_computer_windows') }
    })
  })
  it('shows window bounds and element frames in screenshot pixels', () => {
    const out = (structured: Record<string, unknown>) => [{ content: [], isError: false, structuredContent: structured }]
    const windows = shapeResult(
      { op: 'windows' },
      out({ windows: [{ window_id: 2, pid: 20, app_name: 'a', title: 't', bounds: { x: 300, y: 150, width: 600, height: 300 } }] }),
      1.5
    )
    expect(windows).toMatchObject({ ok: true, data: { windows: [{ windowId: 2, bounds: { x: 200, y: 100, width: 400, height: 200 } }] } })
  })
})

describe('hostMissing', () => {
  const runtime = { cuaDriver: '/c', python: '/p' }
  const x11 = (env: NodeJS.ProcessEnv): HostSession => ({ env, backend: 'x11', gnome: null, helper: null, portalPython: null })
  it('requires Linux, Local mode, a display and the X11 programs for the X11 backend', () => {
    const local = x11({ ZUMIBOT_MODE: 'local', DISPLAY: ':1' })
    expect(hostMissing(local, runtime, 'linux')).toEqual([])
    expect(hostMissing(x11({ DISPLAY: ':1' }), runtime, 'linux')).toEqual(['Local mode'])
    expect(hostMissing(x11({ ZUMIBOT_MODE: 'local' }), runtime, 'linux')).toEqual(['a desktop session'])
    expect(hostMissing(local, { cuaDriver: null, python: null }, 'linux')).toEqual(['cua-driver', 'Python 3'])
    expect(hostMissing(local, runtime, 'darwin')).toEqual(['Linux'])
  })
})

describe('combineDesktopTurns', () => {
  const turn = (name: string, disposed: string[]): DesktopTurn => ({
    args: ['--mcp-config', name],
    mcp: { name, command: 'n', args: [], passEnv: [], fixedEnv: {} },
    env: { [`ENV_${name}`]: name },
    prompt: `prompt ${name}`,
    dispose: async () => void disposed.push(name)
  })
  const side = (plan: 'off' | 'unavailable' | { profileId: string }, made: string[], disposed: string[], name: string) => ({
    plan: async () => plan,
    create: async (owner: { profileId: string }) => {
      made.push(`${name}:${owner.profileId}`)
      return turn(name, disposed)
    }
  })
  const owner = { chatId: 'c', turnId: 't' }
  it('joins both desktops into one turn', async () => {
    const made: string[] = [],
      disposed: string[] = []
    const both = combineDesktopTurns(side({ profileId: 'A' }, made, disposed, 'own'), side({ profileId: 'B' }, made, disposed, 'host'))
    const plan = await both.plan('agent', 'c')
    expect(plan).toEqual({ profileId: 'A+B' })
    const t = await both.create({ ...owner, profileId: 'A+B' }, async () => {})
    expect(made).toEqual(['own:A', 'host:B'])
    expect(t.args).toEqual(['--mcp-config', 'own', '--mcp-config', 'host'])
    expect(t.env).toEqual({ ENV_own: 'own', ENV_host: 'host' })
    expect(t.prompt).toBe('prompt own\n\nprompt host')
    await t.dispose()
    expect(disposed).toEqual(['own', 'host'])
  })
  it('keeps My computer when the own desktop is unavailable, and off stays off', async () => {
    const made: string[] = []
    const onlyHost = combineDesktopTurns(side('unavailable', made, [], 'own'), side({ profileId: 'B' }, made, [], 'host'))
    expect(await onlyHost.plan('a', 'c')).toEqual({ profileId: '+B' })
    const t = await onlyHost.create({ ...owner, profileId: '+B' }, async () => {})
    expect(made).toEqual(['host:B'])
    expect(t.prompt.startsWith(desktopUnavailablePrompt)).toBe(true)
    expect(await combineDesktopTurns(side('off', [], [], 'own'), side({ profileId: 'B' }, [], [], 'host')).plan('a', 'c')).toBe('off')
    expect(await combineDesktopTurns(side('unavailable', [], [], 'own'), side('unavailable', [], [], 'host')).plan('a', 'c')).toBe(
      'unavailable'
    )
  })
  it("says why the user's computer is out of reach when only the own desktop runs", async () => {
    const onlyOwn = combineDesktopTurns(side({ profileId: 'A' }, [], [], 'own'), side('unavailable', [], [], 'host'), async () => [
      'a desktop session'
    ])
    expect(await onlyOwn.plan('a', 'c')).toEqual({ profileId: 'A+' })
    const t = await onlyOwn.create({ ...owner, profileId: 'A+' }, async () => {})
    expect(t.args).toEqual(['--mcp-config', 'own'])
    expect(t.prompt).toBe(`prompt own\n\n${hostUnavailablePrompt(['a desktop session'])}`)
  })
  it('uses the current reason when a later turn loses My computer', async () => {
    let missing: string[] = []
    const host = side({ profileId: 'B' }, [], [], 'host')
    const readMissing = async () => missing
    const turns = combineDesktopTurns(
      side({ profileId: 'A' }, [], [], 'own'),
      { ...host, plan: async () => ((await readMissing()).length ? 'unavailable' : { profileId: 'B' }) },
      readMissing
    )
    expect(await turns.plan('a', 'c')).toEqual({ profileId: 'A+B' })
    const first = await turns.create({ ...owner, profileId: 'A+B' }, async () => {})
    expect(first.prompt).toBe('prompt own\n\nprompt host')
    missing = ['cua-driver']
    expect(await turns.plan('a', 'c')).toEqual({ profileId: 'A+' })
    const second = await turns.create({ ...owner, turnId: 't2', profileId: 'A+' }, async () => {})
    expect(second.prompt).toContain('missing: cua-driver')
  })
})

describe('My computer prompts', () => {
  it('names what is missing and how to fix it', () => {
    expect(hostUnavailablePrompt(['a desktop session', 'cua-driver'])).toMatch(/missing: a desktop session, cua-driver\./)
    expect(hostUnavailablePrompt(['a desktop session'])).toMatch(/sign in to their Linux desktop/)
    expect(hostUnavailablePrompt(['Local mode'])).not.toMatch(/Xorg/)
    expect(hostUnavailablePrompt([])).not.toMatch(/missing/)
    expect(hostUnavailablePrompt(['the GNOME helper extension'])).toContain('take screenshots and switch windows without asking')
    expect(hostUnavailablePrompt(['GNOME 45 to 49'])).toContain('Ubuntu on Xorg')
    expect(hostUnavailablePrompt(['Python 3 with GObject (python3-gi)'])).toContain('install the python3-gi package')
  })
  it("lets the user's request for their own browser override the app browser rule", () => {
    expect(hostDesktopPrompt).toMatch(/their own Chrome or browser.*overrides the app browser rule/)
  })
})

describe('the drawn agent cursor', () => {
  it('is never a window the agent sees or aims at', async () => {
    const { filterWindows } = await import('../../../src/core/desktop/desktopTools')
    const win = (id: number, title: string) => ({
      window_id: id,
      pid: 1,
      app_name: 'a',
      title,
      bounds: { x: 0, y: 0, width: 30, height: 30 }
    })
    expect(filterWindows({ windows: [win(1, 'ZumiBot agent cursor'), win(2, 'Editor')] }).map((w) => w.windowId)).toEqual([2])
  })
})

it.skipIf(process.platform !== 'linux')(
  'uses the current session at launch and guards Wayland screenshots without opening the portal',
  async () => {
    let screenSize = { width: 1024, height: 768 }
    class Cua extends EventEmitter {
      exitCode: number | null = null
      signalCode = null
      stdout = new PassThrough()
      tools: string[] = []
      stdin = new Writable({
        write: (chunk, _encoding, done) => {
          const request = JSON.parse(String(chunk))
          const result =
            request.method === 'initialize'
              ? { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } }
              : request.method === 'tools/list'
                ? { tools: [] }
                : { content: [], structuredContent: screenSize }
          if (request.method === 'tools/call') this.tools.push(request.params.name)
          if ('id' in request) this.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n')
          done()
        }
      })
      kill() {
        this.exitCode = 0
        this.emit('exit')
        return true
      }
    }
    const cua: Cua[] = []
    const children: NodeJS.ProcessEnv[] = []
    const start = vi.spyOn(HostPointer, 'start').mockResolvedValue({ onExit() {}, async close() {} } as unknown as HostPointer)
    const forAgent = vi.fn(() => ({
      prepare: async () => ({ ok: true as const }),
      request: async () => ({ ok: true as const }),
      sharesEnded: () => 0,
      onExit() {},
      close: async () => {}
    }))
    const screenLocked = vi.fn(async () => true)
    const local = { ZUMIBOT_MODE: 'local', PATH: '/no-programs' }
    const readSession = vi
      .fn<() => Promise<HostSession>>()
      .mockResolvedValueOnce({
        backend: 'gnome-wayland',
        env: { ...local, WAYLAND_DISPLAY: 'wayland-live' },
        gnome: 46,
        helper: 10,
        portalPython: '/fake/python'
      })
      .mockResolvedValueOnce({
        backend: 'x11',
        env: { ...local, DISPLAY: ':22', CUA_DRIVER_RS_ENABLE_WAYLAND: '1' },
        gnome: null,
        helper: null,
        portalPython: null
      })
    const adapter = createHostAdapter({
      runtime: { cuaDriver: '/fake/cua', python: '/fake/python' },
      env: local,
      readSession,
      screenLocked,
      portal: { forAgent, close: async () => {} },
      spawn: ((_file: string, _args: string[], o: { env: NodeJS.ProcessEnv }) => {
        children.push(o.env)
        const child = new Cua()
        cua.push(child)
        return child
      }) as unknown as typeof spawn
    })
    const config = loadDesktopConfig({})
    const signal = new AbortController().signal
    try {
      const first = await adapter.launch('agent', config, signal)
      expect(children[0]).toMatchObject({ WAYLAND_DISPLAY: 'wayland-live', CUA_DRIVER_RS_ENABLE_WAYLAND: '1' })
      expect(start).not.toHaveBeenCalled()
      expect(forAgent).toHaveBeenCalledOnce()
      expect(await first.call('get_desktop_state', {}, signal)).toMatchObject({ isError: true, structuredContent: { code: 'locked' } })
      expect(cua[0].tools).toEqual(['get_screen_size'])
      expect(first.screen).toEqual({ width: 1024, height: 768, scale: 1 })
      screenSize = { width: 1536, height: 864 }
      await first.measure!(signal)
      expect(first.screen).toEqual({ width: 1536, height: 864, scale: 1.5 })
      const exited = new Promise<void>((resolve) => first.onExit(resolve))
      cua[0].kill()
      await exited
      const second = await adapter.launch('agent', config, signal)
      expect(children[1]).toMatchObject({ DISPLAY: ':22' })
      expect(children[1]).not.toHaveProperty('WAYLAND_DISPLAY')
      expect(children[1]).not.toHaveProperty('CUA_DRIVER_RS_ENABLE_WAYLAND')
      expect(start).toHaveBeenCalledOnce()
      await second.close()
    } finally {
      start.mockRestore()
    }
  }
)
