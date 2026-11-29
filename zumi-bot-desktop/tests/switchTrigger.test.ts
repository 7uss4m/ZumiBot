import { describe, expect, it } from 'vitest'
import { fleetShortcut, isSwitchShortcut, wantsSwitchServer } from '../src/main/switchTrigger'

const key = (
  o: Partial<{ type: string; key: string; control: boolean; shift: boolean; alt: boolean; meta: boolean; isAutoRepeat: boolean }>
) => ({
  type: 'keyDown',
  key: 'S',
  control: true,
  shift: true,
  alt: false,
  meta: false,
  isAutoRepeat: false,
  ...o
})

describe('isSwitchShortcut', () => {
  it('is Cmd+Shift+S on a Mac, and Ctrl+Shift+S is not', () => {
    expect(isSwitchShortcut(key({ control: false, meta: true }), true)).toBe(true)
    expect(isSwitchShortcut(key({}), true)).toBe(false)
    expect(isSwitchShortcut(key({ control: false, meta: true }))).toBe(false)
  })

  it('matches Ctrl+Shift+S, either letter case', () => {
    expect(isSwitchShortcut(key({}))).toBe(true)
    expect(isSwitchShortcut(key({ key: 's' }))).toBe(true)
  })
  it('ignores key-up, auto-repeat and other chords', () => {
    expect(isSwitchShortcut(key({ type: 'keyUp' }))).toBe(false)
    expect(isSwitchShortcut(key({ isAutoRepeat: true }))).toBe(false)
    expect(isSwitchShortcut(key({ shift: false }))).toBe(false)
    expect(isSwitchShortcut(key({ control: false }))).toBe(false)
    expect(isSwitchShortcut(key({ alt: true }))).toBe(false)
    expect(isSwitchShortcut(key({ key: 'D' }))).toBe(false)
  })
})

describe('fleetShortcut', () => {
  const digit = (n: string, o = {}) => key({ key: n, shift: false, ...o })
  it('selects server n-1 with Ctrl+digit when there are many', () => {
    expect(fleetShortcut(digit('1'), false, true)).toEqual({ kind: 'select', index: 0 })
    expect(fleetShortcut(digit('9'), false, true)).toEqual({ kind: 'select', index: 8 })
  })
  it('uses Cmd on a Mac', () => {
    expect(fleetShortcut(digit('2', { control: false, meta: true }), true, true)).toEqual({ kind: 'select', index: 1 })
    expect(fleetShortcut(digit('2'), true, true)).toBeNull()
  })
  it('never captures digits with one server', () => {
    expect(fleetShortcut(digit('1'), false, false)).toBeNull()
  })
  it('leaves Ctrl+0 to zoom reset', () => {
    expect(fleetShortcut(digit('0'), false, true)).toBeNull()
  })
  it('keeps Ctrl+Shift+S as the switch shortcut, many or not', () => {
    expect(fleetShortcut(key({}), false, true)).toEqual({ kind: 'switch' })
    expect(fleetShortcut(key({}), false, false)).toEqual({ kind: 'switch' })
  })
  it('ignores key-up, auto-repeat, Alt and Shift on a digit', () => {
    expect(fleetShortcut(digit('1', { type: 'keyUp' }), false, true)).toBeNull()
    expect(fleetShortcut(digit('1', { isAutoRepeat: true }), false, true)).toBeNull()
    expect(fleetShortcut(digit('1', { alt: true }), false, true)).toBeNull()
    expect(fleetShortcut(digit('1', { shift: true }), false, true)).toBeNull()
  })
})

describe('wantsSwitchServer', () => {
  it('is true only for the exact flag', () => {
    expect(wantsSwitchServer(['zumibot', '--switch-server'])).toBe(true)
    expect(wantsSwitchServer(['electron', '.', '--no-sandbox', '--switch-server'])).toBe(true)
  })
  it('is false for no flag, a lookalike, or a value form', () => {
    expect(wantsSwitchServer(['zumibot'])).toBe(false)
    expect(wantsSwitchServer(['zumibot', '--switch-servers'])).toBe(false)
    expect(wantsSwitchServer(['zumibot', '--switch-server=1'])).toBe(false)
  })
})
