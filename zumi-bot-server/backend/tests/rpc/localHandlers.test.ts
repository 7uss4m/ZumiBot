import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { LOCAL_TEXT } from '@zumibot/shared/localModels'
import { LocalStore } from '../../src/core/local/localStore'
import { createLocalHandlers } from '../../src/rpc/handlers/localHandlers'

let dir: string
let h: ReturnType<typeof createLocalHandlers>
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'local-rpc-'))
  h = createLocalHandlers({ local: { store: new LocalStore(dir), check: async () => ({ ok: false, error: LOCAL_TEXT.unreachable }) } })
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test('saves an address and a trimmed token, and never sends the token back', async () => {
  expect(await h['local:save']!({ address: 'http://localhost:1234', token: ' tok-secret\n' })).toEqual({
    address: 'http://localhost:1234',
    tokenSet: true
  })
  expect(await h['local:status']!()).toEqual({ address: 'http://localhost:1234', tokenSet: true })
  expect(await h['local:check']!()).toEqual({ ok: false, error: LOCAL_TEXT.unreachable })
  expect(await h['local:save']!({ token: null })).toMatchObject({ tokenSet: false })
})

test('a refusal never quotes what was sent', async () => {
  for (const bad of [
    { address: 'http://tok-secret.example' },
    { token: 'tok-secret with spaces' },
    { token: '' },
    { token: 'tok-secret'.repeat(1000) },
    { 'tok-secret': 1 },
    'tok-secret'
  ]) {
    const err: unknown = await (h['local:save']!(bad) as Promise<unknown>).then(
      () => null,
      (e: unknown) => e
    )
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain('tok-secret')
  }
})
