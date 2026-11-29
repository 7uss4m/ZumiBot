import { describe, expect, it } from 'vitest'
import { crashAllowed, wakeListening, wakeRunning, wakeStatusOf, type WakeInputs } from '../src/main/wakeState'

const base: WakeInputs = {
  setting: true,
  connected: true,
  usable: true,
  locked: false,
  crashedOut: false,
  micError: false,
  voice: false,
  capturing: false
}
const with_ = (o: Partial<WakeInputs>): WakeInputs => ({ ...base, ...o })

describe('wakeRunning, wakeListening and wakeStatusOf', () => {
  const table: [string, Partial<WakeInputs>, boolean, boolean, string][] = [
    ['everything on', {}, true, true, 'listening'],
    ['setting off', { setting: false }, false, false, 'off'],
    ['no server', { connected: false }, false, false, 'listening'],
    ['server too old', { usable: false }, false, false, 'not-usable'],
    ['screen locked', { locked: true }, false, false, 'listening'],
    ['crashed out', { crashedOut: true }, false, false, 'crashed'],
    ['mic error', { micError: true }, true, false, 'mic-error'],
    ['voice request running', { voice: true }, true, false, 'listening'],
    ['capture running', { capturing: true }, true, false, 'listening'],
    ['setting off with a mic error', { setting: false, micError: true }, false, false, 'off'],
    ['not usable wins over a crash', { usable: false, crashedOut: true }, false, false, 'not-usable']
  ]
  it.each(table)('%s', (_name, o, running, listening, status) => {
    const i = with_(o)
    expect(wakeRunning(i)).toBe(running)
    expect(wakeListening(i)).toBe(listening)
    expect(wakeStatusOf(i)).toBe(status)
  })
})

describe('crashAllowed', () => {
  const t = 100 * 60_000
  const min = 60_000
  it('allows a restart with fewer than 3 in the last 10 minutes', () => {
    expect(crashAllowed([], t)).toBe(true)
    expect(crashAllowed([t - 1 * min, t - 2 * min], t)).toBe(true)
  })
  it('refuses once 3 restarts fall within 10 minutes', () => {
    expect(crashAllowed([t - 1 * min, t - 2 * min, t - 3 * min], t)).toBe(false)
  })
  it('forgets restarts older than 10 minutes', () => {
    expect(crashAllowed([t - 11 * min, t - 12 * min, t - 13 * min], t)).toBe(true)
    expect(crashAllowed([t - 10 * min, t - 2 * min, t - 3 * min], t)).toBe(true)
  })
})
