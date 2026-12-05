import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TerminalSwitch } from '../../../src/core/terminals/terminalSwitch'

let dir: string
let file: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'terminal-switch-'))
  file = join(dir, 'terminals.json')
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('TerminalSwitch', () => {
  it('is on when there is no file', async () => {
    const s = new TerminalSwitch(file)
    await s.load()
    expect(s.enabled()).toBe(true)
  })

  it('keeps an off switch across a restart', async () => {
    const a = new TerminalSwitch(file)
    await a.load()
    await a.set(false)
    expect(a.enabled()).toBe(false)
    const b = new TerminalSwitch(file)
    await b.load()
    expect(b.enabled()).toBe(false)
    await b.set(true)
    const c = new TerminalSwitch(file)
    await c.load()
    expect(c.enabled()).toBe(true)
  })

  it('is on when the file is garbage or holds no boolean', async () => {
    for (const body of ['not json', '[]', '{"enabled":"no"}', '{}']) {
      await fs.writeFile(file, body)
      const s = new TerminalSwitch(file)
      await s.load()
      expect(s.enabled()).toBe(true)
    }
  })

  it('writes the file private, with no temp file left behind', async () => {
    const s = new TerminalSwitch(file)
    await s.load()
    await s.set(false)
    // Windows has no POSIX modes: a file always reads back as 0o666.
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ enabled: false })
    expect(await fs.readdir(dir)).toEqual(['terminals.json'])
  })
})
