import { describe, expect, it } from 'vitest'
import {
  BROWSER_WAIT_DEFAULT,
  BROWSER_WAIT_MAX,
  BROWSER_WAIT_MIN,
  GRAB_NAME_RE,
  RECORDINGS_MAX,
  RECORDING_STEPS_MAX,
  actionText,
  parseBrowserAction,
  recordingBlockers,
  type BrowserAction,
  type RecTarget
} from '../src/browserRecording'

const t: RecTarget = { role: 'button', name: 'Sign in', nth: 0 }
const none = () => null

const every: BrowserAction[] = [
  { op: 'open', url: 'https://a.test/' },
  { op: 'open', url: 'https://a.test/', ask: 'Address' },
  { op: 'back' },
  { op: 'forward' },
  { op: 'reload' },
  { op: 'click', target: t },
  { op: 'click', target: { ...t, frame: 'pay.test', nth: 2 } },
  { op: 'type', target: t, text: 'hi' },
  { op: 'type', target: t, text: 'hi', ask: 'Name' },
  { op: 'select', target: t, values: ['a', 'b'] },
  { op: 'press', target: t, key: 'Enter' },
  { op: 'tab', index: 1 },
  { op: 'dialog', accept: true },
  { op: 'dialog', accept: false, text: 'why' },
  { op: 'fill', target: t, item: 'i1', field: 'password' },
  { op: 'fill', target: t, item: null, field: 'username' },
  { op: 'grab', target: t, name: 'total' },
  { op: 'unsupported', what: 'upload' }
]

describe('parseBrowserAction', () => {
  it('round-trips every variant', () => {
    for (const a of every) expect(parseBrowserAction(JSON.parse(JSON.stringify(a)))).toEqual(a)
  })
  it('refuses an unknown op, an extra key and non-objects', () => {
    expect(() => parseBrowserAction({ op: 'hover', target: t })).toThrow()
    expect(() => parseBrowserAction({ op: 'click', target: t, extra: 1 })).toThrow()
    expect(() => parseBrowserAction({ op: 'click', target: { ...t, extra: 1 } })).toThrow()
    expect(() => parseBrowserAction({ op: 'back', url: 'x' })).toThrow()
    expect(() => parseBrowserAction(null)).toThrow()
    expect(() => parseBrowserAction('click')).toThrow()
    expect(() => parseBrowserAction([])).toThrow()
  })
  it('keeps an optional match count and refuses a bad one', () => {
    const action = { op: 'click', target: { ...t, nth: 1, of: 3 } }
    expect(parseBrowserAction(action)).toEqual(action)
    expect(parseBrowserAction({ op: 'click', target: t })).toEqual({ op: 'click', target: t })
    for (const of of [0, -1, 1.5, '2', null, 1e9]) expect(() => parseBrowserAction({ op: 'click', target: { ...t, of } })).toThrow()
    // nth is a place among `of` matches.
    expect(() => parseBrowserAction({ op: 'click', target: { ...t, nth: 2, of: 2 } })).toThrow()
  })
  it('refuses a bad nth, key, grab name, field and tab index', () => {
    expect(() => parseBrowserAction({ op: 'click', target: { ...t, nth: -1 } })).toThrow()
    expect(() => parseBrowserAction({ op: 'click', target: { ...t, nth: 1.5 } })).toThrow()
    expect(() => parseBrowserAction({ op: 'press', target: t, key: 'F5' })).toThrow()
    expect(() => parseBrowserAction({ op: 'grab', target: t, name: 'Total' })).toThrow()
    expect(() => parseBrowserAction({ op: 'fill', target: t, item: 'i', field: 'toString' })).toThrow()
    expect(() => parseBrowserAction({ op: 'fill', target: t, item: '', field: 'password' })).toThrow()
    expect(() => parseBrowserAction({ op: 'tab', index: -1 })).toThrow()
    expect(() => parseBrowserAction({ op: 'unsupported', what: 'download' })).toThrow()
  })
  it('keeps the limits', () => {
    expect([RECORDINGS_MAX, RECORDING_STEPS_MAX]).toEqual([20, 200])
    expect([BROWSER_WAIT_DEFAULT, BROWSER_WAIT_MIN, BROWSER_WAIT_MAX]).toEqual([10, 1, 60])
    expect(GRAB_NAME_RE.test('total_2')).toBe(true)
    expect(GRAB_NAME_RE.test('2total')).toBe(false)
  })
})

describe('actionText', () => {
  it('words each action', () => {
    expect(actionText({ op: 'click', target: t }, none)).toBe('Click button "Sign in"')
    expect(actionText({ op: 'open', url: 'https://a.test/' }, none)).toBe('Open https://a.test/')
    expect(actionText({ op: 'back' }, none)).toBe('Go back')
    expect(actionText({ op: 'forward' }, none)).toBe('Go forward')
    expect(actionText({ op: 'reload' }, none)).toBe('Reload')
    expect(actionText({ op: 'type', target: { role: 'textbox', name: 'Email', nth: 0 }, text: 'a@b.c' }, none)).toBe(
      'Type "a@b.c" in textbox "Email"'
    )
    expect(actionText({ op: 'select', target: { role: 'combobox', name: 'Size', nth: 0 }, values: ['S', 'M'] }, none)).toBe(
      'Choose "S, M" in combobox "Size"'
    )
    expect(actionText({ op: 'press', target: { role: 'textbox', name: 'Q', nth: 0 }, key: 'Enter' }, none)).toBe(
      'Press Enter in textbox "Q"'
    )
    expect(actionText({ op: 'tab', index: 1 }, none)).toBe('Switch to tab 2')
    expect(actionText({ op: 'dialog', accept: true }, none)).toBe('Accept the dialog')
    expect(actionText({ op: 'dialog', accept: false }, none)).toBe('Dismiss the dialog')
    expect(actionText({ op: 'dialog', accept: true, text: 'yes' }, none)).toBe('Accept the dialog with "yes"')
    expect(actionText({ op: 'grab', target: { role: 'heading', name: 'Total', nth: 0 }, name: 'total' }, none)).toBe(
      'Grab heading "Total" as total'
    )
    expect(actionText({ op: 'unsupported', what: 'upload' }, none)).toBe('Upload a file (not supported)')
  })
  it('names a vault fill by the item, or asks to pick one', () => {
    const name = (id: string) => (id === 'i1' ? 'Portal' : null)
    expect(actionText({ op: 'fill', target: t, item: 'i1', field: 'password' }, name)).toBe('Password ← vault item "Portal" (password)')
    expect(actionText({ op: 'fill', target: t, item: null, field: 'username' }, name)).toBe('Username ← pick a vault item')
  })
  it('spells fields out: Line 1, Security code, 2FA code, Expiry year', () => {
    const f = (field: Parameters<typeof actionText>[0] extends infer A ? (A extends { op: 'fill'; field: infer F } ? F : never) : never) =>
      actionText({ op: 'fill', target: t, item: null, field }, none)
    expect(f('line1')).toBe('Line 1 ← pick a vault item')
    expect(f('line2')).toBe('Line 2 ← pick a vault item')
    expect(f('cvc')).toBe('Security code ← pick a vault item')
    expect(f('code')).toBe('2FA code ← pick a vault item')
    expect(f('expiryYear2')).toBe('Expiry year ← pick a vault item')
    expect(f('postalCode')).toBe('Postal code ← pick a vault item')
  })
  it('reads a deleted vault item as missing, without quotes', () => {
    expect(actionText({ op: 'fill', target: t, item: 'gone', field: 'password' }, () => null)).toBe(
      'Password ← vault item (missing) (password)'
    )
  })
  it('adds the frame and the ask', () => {
    expect(actionText({ op: 'click', target: { ...t, frame: 'pay.test' } }, none)).toBe('Click button "Sign in" in frame pay.test')
    expect(actionText({ op: 'open', url: 'https://a.test/', ask: 'Address' }, none)).toBe('Open https://a.test/ (asked each run: Address)')
    expect(actionText({ op: 'type', target: { role: 'textbox', name: 'N', nth: 0 }, text: 'x', ask: 'Name' }, none)).toBe(
      'Type "x" in textbox "N" (asked each run: Name)'
    )
  })
})

describe('recordingBlockers', () => {
  it('lists an unpicked vault item and an upload, by index', () => {
    expect(
      recordingBlockers([
        { op: 'fill', target: t, item: null, field: 'password' },
        { op: 'unsupported', what: 'upload' },
        { op: 'fill', target: t, item: 'i1', field: 'password' },
        { op: 'click', target: t }
      ])
    ).toEqual([
      { index: 0, reason: 'Pick a vault item' },
      { index: 1, reason: "File uploads can't be replayed" }
    ])
  })
  it('has none for a replayable recording', () => {
    expect(recordingBlockers(every.filter((a) => (a.op !== 'fill' || a.item !== null) && a.op !== 'unsupported'))).toEqual([])
  })
})
