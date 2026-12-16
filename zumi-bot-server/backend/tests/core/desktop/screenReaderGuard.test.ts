import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { guardScreenReader } from '../../../src/core/desktop/screenReaderGuard'
import { writeFakeNodeBin } from '../../support/fakeBin'

// A fake gsettings over one state file: `get` prints it, `set` writes it, `monitor` flips it on once (as cua-driver's
// AT-SPI start can) and reports the change, then idles until killed.
const FAKE = `
import fs from 'node:fs'
const state = process.env.FAKE_STATE
const [verb, , , value] = process.argv.slice(2)
if (verb === 'get') process.stdout.write(fs.readFileSync(state, 'utf8') + '\\n')
else if (verb === 'set') {
  fs.writeFileSync(state, value)
  fs.appendFileSync(state + '.log', 'set ' + value + '\\n')
} else if (verb === 'monitor') fs.appendFileSync(state + '.log', 'monitor\\n')
if (verb === 'monitor') {
  setTimeout(() => {
    fs.writeFileSync(state, 'true')
    process.stdout.write('screen-reader-enabled: true\\n')
  }, 50)
  setInterval(() => {}, 1000)
}
`

let dir: string, gsettings: string, state: string
const env = () => ({ ...process.env, FAKE_STATE: state })
const until = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 20))
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'reader-guard-'))
  state = join(dir, 'state')
  gsettings = writeFakeNodeBin(dir, 'gsettings', FAKE)
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('guardScreenReader', () => {
  it('turns the screen reader back off when it flips on while the guard runs', async () => {
    await writeFile(state, 'false')
    const guard = await guardScreenReader(gsettings, env())
    const log = () => readFile(state + '.log', 'utf8').catch(() => '')
    await until(async () => (await log()).includes('set false'))
    // The monitor flipped it on, and the guard set it back.
    expect(await log()).toBe('monitor\nset false\n')
    expect(await readFile(state, 'utf8')).toBe('false')
    guard.stop()
  })
  it('leaves a screen reader the user had on alone', async () => {
    await writeFile(state, 'true')
    const guard = await guardScreenReader(gsettings, env())
    await new Promise((r) => setTimeout(r, 200))
    expect(await readFile(state, 'utf8')).toBe('true')
    // No monitor was started and nothing was set.
    expect(await readFile(state + '.log', 'utf8').catch(() => '')).toBe('')
    guard.stop()
  })
  it('does nothing without gsettings', async () => {
    const guard = await guardScreenReader(null, env())
    expect(() => guard.stop()).not.toThrow()
  })
})
