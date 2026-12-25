import { expect, test, vi } from 'vitest'
import { createLocalFlagsProbe } from '../../../src/core/local/localFlags'

const HELP = '  --agents <json>\n  --setting-sources <sources>\n  --strict-mcp-config\n  --tools <tools...>\n'
const probe = (run: () => Promise<string | null>) => createLocalFlagsProbe({ env: () => ({}), run, version: async () => '1' })

test('every flag must be listed, and a binary is asked once', async () => {
  const run = vi.fn(async () => HELP)
  const supports = probe(run)
  expect([await supports('/c'), await supports('/c')]).toEqual([true, true])
  expect(run).toHaveBeenCalledTimes(1)
  // `--agents` must not pass for a missing `--agent`-like flag's sake: each is matched whole.
  expect(await probe(async () => HELP.replace('--tools', '--disallowed--tools'))('/c')).toBe(false)
})

test('a help that could not be read is a no, and is asked again', async () => {
  let help: string | null = null
  const supports = probe(async () => help)
  expect(await supports('/c')).toBe(false)
  help = HELP
  expect(await supports('/c')).toBe(true)
})
