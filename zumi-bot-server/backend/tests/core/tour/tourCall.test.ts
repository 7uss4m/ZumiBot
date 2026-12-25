import { afterEach, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateTour } from '@zumibot/shared/diffTour'
import { runTour } from '../../../src/core/tour/tourCall'
import { diffInput } from '../../../src/core/tour/tourInput'

// The real spawn, against the fake claude: arguments, stdin, the answer, the cost and an abort.
const FAKE = fileURLToPath(new URL('../../fixtures/fake-claude.mjs', import.meta.url))
let dir = ''
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

async function bin(): Promise<string> {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-tour-'))
  const path = join(dir, 'claude')
  await fs.writeFile(path, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "$@"\n`, { mode: 0o755 })
  return path
}
const diff = diffInput(
  ['a.test.ts', 'b.ts', 'c.types.ts', 'd.md', 'z.ts'].map((path) => ({
    path,
    kind: 'modified' as const,
    before: { text: 'a\n' },
    after: { text: 'b\n' }
  })),
  { values: [], cards: [] }
)
const input = { chat: '<user id="u1">Do it</user>', diff: diff.text, leftOut: diff.leftOut }

test.skipIf(process.platform === 'win32')('a run answers with stops that validate, and reports its cost', async () => {
  const onCost = vi.fn()
  const raw = await runTour({ source: 'open', bin: await bin(), cwd: dir, input, signal: new AbortController().signal, onCost })
  const got = validateTour(raw, { hunks: diff.hunks, messages: ['u1'] })!
  expect(got.stops.map((s) => [s.layer, s.why])).toEqual([
    ['core', 'The first message asks for it.'],
    ['logic', null],
    ['tests', 'The first message asks for it.']
  ])
  expect(onCost).toHaveBeenCalledWith(expect.objectContaining({ totalUsd: 0.12 }), null)
})

test.skipIf(process.platform === 'win32')('a failed answer is null, and an abort ends the wait at once', async () => {
  const claude = await bin()
  const env = (over: Record<string, string>): NodeJS.ProcessEnv => ({ ...process.env, ...over })
  expect(
    await runTour({ source: 'open', bin: claude, cwd: dir, env: env({ FAKE_TOUR: 'fail' }), input, signal: new AbortController().signal })
  ).toBeNull()
  const ctl = new AbortController()
  const slow = runTour({ source: 'open', bin: claude, cwd: dir, env: env({ FAKE_TOUR_MS: '60000' }), input, signal: ctl.signal })
  setTimeout(() => ctl.abort(), 100)
  expect(await slow).toBeNull()
})
