import { expect, it, vi } from 'vitest'
import { hostMissing } from '../../../src/core/desktop/hostDesktop'
import { mergeSessionEnv, readHostSession, type HostSession, type Run } from '../../../src/core/desktop/hostSession'

const manager = 'DISPLAY=:0\nWAYLAND_DISPLAY=wayland-0\nXDG_SESSION_TYPE=wayland\nXAUTHORITY=/run/a\nSECRET=x\n'

it('takes the display variables from the live session, and drops stale ones', () => {
  const env = mergeSessionEnv({ ZUMIBOT_MODE: 'local', DISPLAY: ':1', XDG_SESSION_TYPE: 'x11', PATH: '/bin' }, manager)
  expect(env).toEqual({
    ZUMIBOT_MODE: 'local',
    PATH: '/bin',
    DISPLAY: ':0',
    WAYLAND_DISPLAY: 'wayland-0',
    XDG_SESSION_TYPE: 'wayland',
    XAUTHORITY: '/run/a'
  })
  const back = mergeSessionEnv({ WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' }, 'DISPLAY=:1\nXDG_SESSION_TYPE=x11\n')
  expect(back.WAYLAND_DISPLAY).toBeUndefined()
})

it('keeps the server env when the session cannot be read', () => {
  expect(mergeSessionEnv({ DISPLAY: ':1' }, '')).toEqual({ DISPLAY: ':1' })
})

it('keeps an X11 session the user manager does not know', () => {
  const x11 = { DISPLAY: ':0', XAUTHORITY: '/home/u/.Xauthority', XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/b' }
  expect(mergeSessionEnv(x11, 'HOME=/home/u\nPATH=/bin\n')).toEqual(x11)
  // The same display: what the manager leaves out is not stale.
  expect(mergeSessionEnv(x11, 'DISPLAY=:0\n')).toEqual(x11)
  expect(mergeSessionEnv(x11, 'DISPLAY=:1\n')).toEqual({ DISPLAY: ':1', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/b' })
})

function session(over: Partial<HostSession>): HostSession {
  return {
    env: { ZUMIBOT_MODE: 'local', WAYLAND_DISPLAY: 'wayland-0' },
    backend: 'gnome-wayland',
    gnome: 46,
    helper: 10,
    portalPython: '/usr/bin/python3',
    ...over
  }
}

it.each([
  [{}, []],
  [{ helper: null }, ['the GNOME helper extension']],
  [{ helper: 9 }, ['the GNOME helper extension']],
  [{ gnome: 50, helper: null }, ['GNOME 45 to 49']],
  [{ gnome: null, helper: null }, ['GNOME 45 to 49']],
  [{ portalPython: null }, ['Python 3 with GObject (python3-gi)']]
] satisfies [Partial<HostSession>, string[]][])('names what a Wayland session lacks: %o', (over, missing) => {
  expect(hostMissing(session(over), { cuaDriver: '/c', python: null }, 'linux')).toEqual(missing)
})

it('picks the new session when the five-second cache expires', async () => {
  vi.useFakeTimers()
  try {
    const env = { ZUMIBOT_MODE: 'local', DISPLAY: ':9', XDG_SESSION_TYPE: 'x11' }
    let live = manager
    const run = vi.fn<Run>(async (file) => (file === 'systemctl' ? live : '{"gnome":46,"helper":10}'))
    expect(await readHostSession(env, run)).toMatchObject({
      backend: 'gnome-wayland',
      gnome: 46,
      helper: 10,
      portalPython: '/usr/bin/python3'
    })
    expect(run).toHaveBeenCalledWith('systemctl', ['--user', 'show-environment'], env)
    expect(run).toHaveBeenCalledWith('/usr/bin/python3', ['-I', '-c', expect.any(String)], mergeSessionEnv(env, manager))
    live = 'DISPLAY=:1\nXDG_SESSION_TYPE=x11\n'
    vi.advanceTimersByTime(4999)
    expect((await readHostSession(env, run)).backend).toBe('gnome-wayland')
    expect(run).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(1)
    expect(await readHostSession(env, run)).toEqual({
      backend: 'x11',
      env: { ZUMIBOT_MODE: 'local', DISPLAY: ':1', XDG_SESSION_TYPE: 'x11' },
      gnome: null,
      helper: null,
      portalPython: null
    })
    expect(run).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})

it('falls back to the inherited session and reports a failed Python probe', async () => {
  const env = { ZUMIBOT_MODE: 'local', WAYLAND_DISPLAY: 'wayland-1' }
  const run: Run = async () => {
    throw new Error('Command failed')
  }
  expect(await readHostSession(env, run)).toEqual({
    env,
    backend: 'gnome-wayland',
    gnome: null,
    helper: null,
    portalPython: null
  })
})
