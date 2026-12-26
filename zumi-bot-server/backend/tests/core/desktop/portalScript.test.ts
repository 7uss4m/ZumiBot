import { execFileSync, spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { PORTAL_LIB } from '../../../src/core/desktop/portalScript'

const hasXkb =
  process.platform === 'linux' && spawnSync('python3', ['-I', '-c', "import ctypes; ctypes.CDLL('libxkbcommon.so.0')"]).status === 0

function run<T>(script: string, ...args: string[]): T {
  return JSON.parse(
    execFileSync('python3', ['-I', '-c', PORTAL_LIB + '\nimport json, sys\n' + script, ...args], {
      encoding: 'utf8'
    })
  ) as T
}

const tables = "tables = load_layouts([('xkb', 'us'), ('xkb', 'ara')])\n"

function plan(text: string, active: number): [number, string][] | null {
  return run(
    tables +
      `text = sys.argv[1]
runs = plan_syms(list(map(char_sym, text)), tables, int(sys.argv[2]))
result = None
if runs is not None:
    offset = 0
    result = []
    for layout, syms in runs:
        result.append((layout, text[offset:offset + len(syms)]))
        offset += len(syms)
print(json.dumps(result))`,
    text,
    String(active)
  )
}

function keys(names: string[], active: number): number {
  return run(
    tables +
      `runs = plan_syms([key_sym(name) for name in json.loads(sys.argv[1])], tables, int(sys.argv[2]))
print(json.dumps(runs[-1][0]))`,
    JSON.stringify(names),
    String(active)
  )
}

describe.skipIf(!hasXkb)('Wayland keyboard layout planning', () => {
  it('never switches layout for an editing key', () => {
    const names = ['escape', 'backspace', 'delete', 'insert', 'home', 'end', 'pageup', 'pagedown']
    expect(run(`print(json.dumps(plan_syms([key_sym(n) for n in json.loads(sys.argv[1])], [{}], 0)[0][0]))`, JSON.stringify(names))).toBe(0)
  })

  it('types in the active layout when it has every character', () => {
    expect(plan('Hello, {1}\n', 0)).toEqual([[0, 'Hello, {1}\n']])
    expect(plan('مرحبا', 1)).toEqual([[1, 'مرحبا']])
  })

  it('switches only where the current layout lacks a character', () => {
    expect(plan('abc مرحبا', 0)).toEqual([
      [0, 'abc '],
      [1, 'مرحبا']
    ])
    expect(plan('abc مرحبا 1\txyz', 0)).toEqual([
      [0, 'abc '],
      [1, 'مرحبا 1\t'],
      [0, 'xyz']
    ])
  })

  it('refuses the whole text when no layout has a character', () => {
    expect(plan('ok 🙂', 0)).toBeNull()
    expect(plan('ñ', 0)).toBeNull()
  })

  it('finds the layout for a shortcut', () => {
    expect(keys(['ctrl', 's'], 1)).toBe(0)
    expect(keys(['ctrl', 'enter'], 1)).toBe(1)
  })

  it('loads variants, records shifted symbols and preserves non-XKB source indices', () => {
    expect(
      run(`tables = load_layouts([('ibus', 'test'), ('xkb', 'us+intl')])
print(json.dumps([tables[0], tables[1][char_sym('a')], tables[1][char_sym('A')],
                  key_sym('dead_acute') in tables[1]]))`)
    ).toEqual([{}, false, true, true])
  })

  it('keeps neutral keys in a layout even when its table is empty', () => {
    expect(
      run(`syms = [key_sym(name) for name in ['return', 'tab', 'space', 'left', 'f1', 'f35', 'ctrl', 'alt', 'shift', 'super']]
print(json.dumps(plan_syms(syms, [{}], 0)))`)
    ).toEqual([[0, [0xff0d, 0xff09, 0x20, 0xff51, 0xffbe, 0xffe0, 0xffe3, 0xffe9, 0xffe1, 0xffeb]]])
  })
})
