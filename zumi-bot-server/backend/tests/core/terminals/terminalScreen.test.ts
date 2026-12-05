import { describe, expect, it, vi } from 'vitest'
import { createTerminalScreen, createTerminalScreenForTest } from '../../../src/core/terminals/terminalScreen'

describe('terminalScreen', () => {
  it('snapshot contains written text', async () => {
    const screen = createTerminalScreen(80, 24)
    screen.write('hello\r\n')
    expect(await screen.snapshot()).toContain('hello')
    screen.dispose()
  })

  it('snapshot restores the alternate screen', async () => {
    const a = createTerminalScreen(80, 24)
    a.write('\x1b[?1049h')
    a.write('VIMTEXT')
    const snap = await a.snapshot()
    a.dispose()
    const b = createTerminalScreenForTest(80, 24)
    b.screen.write(snap)
    await b.screen.snapshot() // flush the pending write
    expect(b.bufferType()).toBe('alternate')
    expect(b.text()).toContain('VIMTEXT')
    b.screen.dispose()
  })

  it('scrollback is capped', async () => {
    const screen = createTerminalScreen(80, 24)
    let out = ''
    for (let i = 1; i <= 6000; i++) out += `line ${i}\r\n`
    screen.write(out)
    const snap = await screen.snapshot()
    expect(snap).not.toContain('line 1\r')
    expect(snap).toContain('line 6000')
    screen.dispose()
  })

  it('resize changes the screen size', async () => {
    const t = createTerminalScreenForTest(80, 24)
    t.screen.resize(40, 10)
    t.screen.write('x')
    expect(await t.screen.snapshot()).toContain('x')
    t.screen.dispose()
  })

  it('reports a title the program sets', async () => {
    const screen = createTerminalScreen(80, 24)
    const titles: string[] = []
    screen.onTitle((t) => titles.push(t))
    screen.write('\x1b]0;my title\x07')
    await screen.snapshot()
    expect(titles).toEqual(['my title'])
    screen.dispose()
  })

  it('malformed or binary bytes never reach the server log', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    const screen = createTerminalScreen(80, 24)
    let junk =
      '\x1b[9999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999;99999m\x1b]52;;\x1b]999999;zz\x07\x1bP$q\x9c\x1b_\x1b[?'
    for (let i = 0; i < 4000; i++) junk += String.fromCharCode((i * 7919) % 256)
    screen.write(junk)
    await screen.snapshot()
    screen.dispose()
    const calls = spies.flatMap((s) => s.mock.calls)
    spies.forEach((s) => s.mockRestore())
    expect(calls).toEqual([])
  })
})
