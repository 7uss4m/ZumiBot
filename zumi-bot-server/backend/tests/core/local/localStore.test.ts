import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { LOCAL_TEXT } from '@zumibot/shared/localModels'
import { LocalStore } from '../../../src/core/local/localStore'

const A = 'http://127.0.0.1:11434'
let dir: string
let store: LocalStore
beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'local-store-'))
  store = new LocalStore(dir)
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

test('starts empty and keeps an address and token in a file only the user can read', async () => {
  expect(await store.status()).toEqual({ address: null, tokenSet: false })
  expect(await store.connection()).toBeNull()
  expect(await store.save({ address: `${A}/`, token: 'tok-secret' })).toEqual({ address: A, tokenSet: true })
  expect(JSON.stringify(await store.status())).not.toContain('tok-secret')
  expect(await new LocalStore(dir).connection()).toEqual({ address: A, token: 'tok-secret' })
  if (process.platform !== 'win32') expect((await fs.stat(join(dir, 'local.json'))).mode & 0o777).toBe(0o600)
})

test('a new address drops the token made for the old one; the same address keeps it', async () => {
  await store.save({ address: A, token: 'tok' })
  expect(await store.save({ address: A })).toEqual({ address: A, tokenSet: true })
  expect(await store.save({ address: 'http://127.0.0.1:1234' })).toEqual({ address: 'http://127.0.0.1:1234', tokenSet: false })
})

test('an address off this machine is refused, and one edited into the file by hand is not used', async () => {
  await store.save({ address: A })
  await expect(store.save({ address: 'http://192.168.1.5:11434' })).rejects.toThrow(LOCAL_TEXT.address)
  expect(await store.status()).toEqual({ address: A, tokenSet: false })
  await fs.writeFile(join(dir, 'local.json'), JSON.stringify({ address: 'https://api.example.com', token: 'tok' }))
  expect(await store.connection()).toBeNull()
  expect(await store.status()).toEqual({ address: null, tokenSet: false })
})
