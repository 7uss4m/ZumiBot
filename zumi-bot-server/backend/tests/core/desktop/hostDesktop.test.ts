import { describe, expect, it } from 'vitest'
import type { DesktopCommand } from '@zumibot/shared/desktop'
import {
  cuaPlan,
  desktopToolCommand,
  desktopToolsFor,
  HOST_IMAGE_MAX,
  POINTER_TOOL,
  shapeResult,
  type CuaPlan,
  type PlanContext
} from '../../../src/core/desktop/desktopTools'
import { hostMissing } from '../../../src/core/desktop/hostDesktop'
import { combineDesktopTurns } from '../../../src/core/desktop/desktopTurns'
import { desktopUnavailablePrompt } from '../../../src/core/desktop/desktopPrompt'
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
    expect(plan({ op: 'screenshot' }, host({ scale: 1 })).calls).toEqual([{ tool: 'get_desktop_state', args: {} }])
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
  it('is ready only in Local mode on an X11 session', () => {
    expect(hostMissing({ ZUMIBOT_MODE: 'local', DISPLAY: ':1' }, runtime, 'linux')).toEqual([])
    expect(hostMissing({ DISPLAY: ':1' }, runtime, 'linux')).toEqual(['Local mode'])
    expect(hostMissing({ ZUMIBOT_MODE: 'local', DISPLAY: ':1', XDG_SESSION_TYPE: 'wayland' }, runtime, 'linux')).toEqual(['an X11 session'])
    expect(hostMissing({ ZUMIBOT_MODE: 'local', DISPLAY: ':1' }, { cuaDriver: null, python: null }, 'linux')).toEqual([
      'cua-driver',
      'Python 3'
    ])
    expect(hostMissing({ ZUMIBOT_MODE: 'local', DISPLAY: ':1' }, runtime, 'darwin')).toEqual(['Linux'])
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
