import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
// @ts-expect-error a plain .mjs script without types
import { LOGIN_SNOW, loginSnow } from '../scripts/loginSnow.mjs'

describe('sign-in pages snow', () => {
  it('is the engine as it is now: run npm run gen:login-snow -w @zumibot/frontend after changing snowEngine.ts', () => {
    expect(readFileSync(LOGIN_SNOW as string, 'utf8')).toBe((loginSnow as () => string)())
  })
})
