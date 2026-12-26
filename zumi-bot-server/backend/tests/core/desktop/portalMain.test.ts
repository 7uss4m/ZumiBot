import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'
import { PORTAL_SCRIPT } from '../../../src/core/desktop/portalScript'

const fixture = fileURLToPath(new URL('../../fixtures/fakePortal.py', import.meta.url))
// GVfs would start on the private bus and try to mount over the user's own.
const env = { ...process.env, GIO_USE_VFS: 'local' }
const NEEDS = `import ctypes
from gi.repository import Gio
ctypes.CDLL('libxkbcommon.so.0')
schemas = Gio.SettingsSchemaSource.get_default()
assert all(schemas.lookup('org.gnome.desktop.' + name, True) for name in ('input-sources', 'wm.keybindings'))`
const ready =
  process.platform === 'linux' && spawnSync('dbus-run-session', ['--', '/usr/bin/python3', '-I', '-c', NEEDS], { env }).status === 0
const it = test.skipIf(!ready)
const open = { op: 'open' }
const click = { op: 'click', x: 100, y: 50, window: 7, glideMs: 0 }
const drag = { op: 'drag', fromX: 100, fromY: 50, toX: 120, toY: 50, window: 7, glideMs: 0 }
const type = { op: 'type', text: 'abcdef', last: 7 }
const ok = (last: number | null) => ({ ok: true, last })
const fail = (code: string) => ({ ok: false, code })
const key = (sym: number) => [
  ['key', sym, 1],
  ['key', sym, 0]
]
const chord = (modifier: number, sym: number) => [['key', modifier, 1], ...key(sym), ['key', modifier, 0]]
const switchLayout = chord(0xffeb, 32)

function run(commands: object[], options: object = {}, start = true) {
  const result = JSON.parse(
    execFileSync('dbus-run-session', ['--', '/usr/bin/python3', '-I', fixture], {
      input: JSON.stringify({ script: PORTAL_SCRIPT, commands: start ? [open, ...commands] : commands, options }),
      env,
      timeout: 4500,
      encoding: 'utf8'
    })
  ) as { lines: Record<string, unknown>[]; input: unknown[][]; times: number[]; closes: number; stderr: string }
  expect(result.lines[0]).toEqual({ ready: true })
  expect(result.stderr).toBe('')
  const replies = result.lines.filter((line) => 'id' in line).map(({ id: _id, ...reply }) => reply)
  if (start) {
    expect(result.lines.slice(1, 3)).toEqual([{ token: 'secret-new' }, { id: 0, ok: true }])
    replies.shift()
  }
  return { ...result, replies }
}

function check(commands: object[], replies: object[], input: unknown[][], options?: object) {
  const actual = run(commands, options)
  expect({ replies: actual.replies, input: actual.input }).toEqual({ replies, input })
}

it('clicks at stream coordinates and lets go', () => {
  check(
    [{ ...click, x: 200, y: 75 }],
    [ok(7)],
    [
      ['motion', 100, 50],
      ['button', 272, 1],
      ['button', 272, 0]
    ],
    {
      position: [100, 25]
    }
  )
})

it('sends physical pixels when GNOME lays monitors out in scaled ones', () => {
  const at = { scale: 1.25, position: [100, 25], size: [1536, 864] }
  const press = [
    ['button', 272, 1],
    ['button', 272, 0]
  ]
  check([{ ...click, x: 500, y: 425 }], [ok(7)], [['motion', 500, 500], ...press], at)
  // The logical screen ends at 1536, whatever the physical one holds.
  check([{ ...click, x: 1700 }], [fail('outside_shared_screen')], [], at)
})

it('reaches the part of a scaled screen that the portal refuses', () => {
  const at = { scale: 1.25, size: [1536, 864] }
  // 1500 x 850 is 1875 x 1062.5 physical: past the portal's 1536 x 864.
  check(
    [{ op: 'move', x: 1500, y: 850, glideMs: 0, last: 7 }],
    [ok(7)],
    [
      ['motion', 1535, 863],
      ['relative', (1875 - 1535) / 1.25, (1062.5 - 863) / 1.25]
    ],
    at
  )
  const { replies, input } = run([{ ...drag, fromX: 100, fromY: 50, toX: 1500, toY: 850 }], at)
  expect(replies).toEqual([ok(7)])
  const moves = input.filter(([kind]) => kind !== 'button') as [string, number, number][]
  const first = moves.findIndex(([kind]) => kind === 'relative')
  // Never back to an allowed point in mid-drag: the pointer would jump across the screen.
  expect(moves.slice(first).every(([kind]) => kind === 'relative')).toBe(true)
  const end = moves
    .slice(first)
    .reduce(([x, y], [, dx, dy]) => [x + dx, y + dy], [moves[first - 1]![1] / 1.25, moves[first - 1]![2] / 1.25])
  expect(end[0]).toBeCloseTo(1500)
  expect(end[1]).toBeCloseTo(850)
})

it('shares again after the display changed, and presses nothing before that', () => {
  const { replies, input, closes, lines } = run([click, click, open, { ...click, x: 1500 }], { rescale_after: 3 })
  expect(replies).toEqual([ok(7), fail('display_changed'), { ok: true }, ok(7)])
  const press = [
    ['button', 272, 1],
    ['button', 272, 0]
  ]
  expect(input).toEqual([['motion', 100, 50], ...press, ['motion', 1535, 62.5], ['relative', 272, 0], ...press])
  // The old share, then the new one at exit; closing it ourselves is not the user ending it.
  expect(closes).toBe(2)
  expect(lines.some((line) => 'ended' in line)).toBe(false)
})

it('knows the size of a rotated screen', () => {
  check([{ op: 'move', x: 1000, y: 1700, glideMs: 0, last: 7 }], [ok(7)], [['motion', 1000, 1700]], {
    transform: 1,
    size: [1080, 1920]
  })
})

it('leaves positions alone when GNOME lays monitors out in physical pixels', () => {
  check([{ op: 'move', x: 400, y: 300, glideMs: 0, last: 7 }], [ok(7)], [['motion', 400, 300]], { scale: 2, layout_mode: 2 })
})

it('maps middle and right, double click and modifiers', () => {
  check(
    [
      { ...click, button: 'middle', count: 2, modifiers: ['ctrl'] },
      { ...click, button: 'right' }
    ],
    [ok(7), ok(7)],
    [
      ['motion', 100, 50],
      ['key', 0xffe3, 1],
      ['button', 274, 1],
      ['button', 274, 0],
      ['button', 274, 1],
      ['button', 274, 0],
      ['key', 0xffe3, 0],
      ['motion', 100, 50],
      ['button', 273, 1],
      ['button', 273, 0]
    ]
  )
})

it('gives a held modifier time to reach the window before the button', () => {
  const { input, times } = run([{ ...click, modifiers: ['ctrl', 'shift'] }])
  const pressed = input.findIndex(([kind]) => kind === 'button')
  expect(input[pressed - 1]).toEqual(['key', 0xffe1, 1])
  expect(times[pressed]! - times[pressed - 1]!).toBeGreaterThanOrEqual(35)
})

it('stops typing on the first character after the focus moved', () => {
  check([type], [fail('focus_lost')], [...key(97), ...key(98), ...key(99)], { lose_after: 3 })
})

it('stops before the next character when the session closes', () => {
  const result = run([type, click], { close_after: 4 })
  expect(result.lines[3]).toEqual({ closed: true, ended: true })
  expect(result.replies).toEqual([fail('not_shared'), fail('not_shared')])
  expect(result.input).toEqual([...key(97), ...key(98)])
})

it('types nothing without a target window', () => {
  check([{ ...type, last: null }], [fail('no_target')], [])
})

it('types nothing when a character is in no layout', () => {
  check([{ ...type, text: 'ok 🙂' }], [fail('untypable')], [])
})

it('switches layout for a shortcut and switches back', () => {
  check([{ op: 'key', keys: ['ctrl', 's'], last: 7 }], [ok(7)], [...switchLayout, ...chord(0xffe3, 115), ...switchLayout], {
    arabic: true,
    windows: [{ id: 7, focused: false }]
  })
})

it('takes the first layout when the user has never switched', () => {
  check([{ ...type, text: 'a' }], [ok(7)], key(97), { recent: [] })
})

it('leaves the layout alone after focus is lost in the second layout', () => {
  check([type], [fail('focus_lost')], [...switchLayout, ...key(97), ...key(98), ...key(99)], {
    arabic: true,
    lose_after: 3
  })
})

it('releases what is held when the session ends in mid-drag', () => {
  const result = run([drag, click, open, { op: 'close' }], { close_after: 2 })
  expect(result.replies).toEqual([fail('not_shared'), fail('not_shared'), { ok: true }, { ok: true }])
  expect(result.lines[3]).toEqual({ closed: true, ended: true })
  expect(result.input).toEqual([
    ['motion', 100, 50],
    ['button', 272, 1],
    ['button', 272, 0]
  ])
})

it('asks for nothing and sends nothing while the screen is locked', () => {
  const result = run([open, click], { locked: true }, false)
  expect(result.replies).toEqual([fail('locked'), fail('locked')])
  expect(result.input).toEqual([])
  expect(result.closes).toBe(0)
})

it('checks both drag endpoints before moving or pressing', () => {
  check(
    [
      { ...drag, toX: 2000 },
      { ...click, x: 2000 }
    ],
    [fail('outside_shared_screen'), fail('outside_shared_screen')],
    []
  )
})

it('reports refusal without leaking a token', () => {
  const result = run([open], { refuse: true }, false)
  expect(result.lines).toEqual([{ ready: true }, { id: 0, ...fail('permission_denied') }])
  expect(result.input).toEqual([])
  expect(result.closes).toBe(1)
})

it('keeps focus local to the caller without opening a session', () => {
  const result = run([{ op: 'focus', window: 7 }, type], {}, false)
  expect(result.replies).toEqual([ok(7), fail('not_shared')])
  expect(result.input).toEqual([])
  expect(result.closes).toBe(0)
})

it('sends shifted keysyms directly and rejects unknown keys', () => {
  check(
    [
      { ...type, text: 'H{' },
      { op: 'key', keys: ['ctrl', 'not-a-key'], last: 7 }
    ],
    [ok(7), fail('unknown_key')],
    [...key(72), ...key(123)]
  )
})

it('releases held input after a failed Notify and stays responsive', () => {
  check([type, click], [fail('desktop_error'), ok(7)], [...key(97), ['motion', 100, 50], ['button', 272, 1], ['button', 272, 0]], {
    fail_after: 2
  })
})

it('scrolls with a signed discrete axis and closes at EOF', () => {
  const result = run([{ op: 'scroll', x: 100, y: 50, direction: 'left', amount: 3, last: 7, glideMs: 0 }])
  expect(result.replies).toEqual([ok(7)])
  expect(result.input).toEqual([
    ['motion', 100, 50],
    ['scroll', 1, -3]
  ])
  expect(result.closes).toBe(1)
})

it.each(['eof', 'sigterm'])('releases a held button and closes on %s during a drag', (stop) => {
  const result = run([], { stop })
  expect(result.input).toEqual([
    ['motion', 100, 50],
    ['button', 272, 1],
    ['button', 272, 0]
  ])
  expect(result.closes).toBe(1)
})
