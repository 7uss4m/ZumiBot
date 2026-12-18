import { describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, type HubState } from '@zumibot/shared/hub'
import type { PeersView } from '@zumibot/shared/peers'
import { HUB_BACK_TEXT, canRetryHub, errorAfterHub } from '../src/state/hubError'

const view = (state: HubState): PeersView =>
  ({ hub: { peerId: 'p', label: 'office', modules: { ...HUB_MODULES_DEFAULT }, state, you: 'laptop' } }) as PeersView
const away = 'Hub (office) is unreachable.'

describe('the error strip and the hub', () => {
  it('offers Retry only for a hub that does not answer', () => {
    expect(canRetryHub({ text: away, load: true })).toBe(true)
    expect(canRetryHub({ text: 'Hub (office) is busy. Try again in a minute.', load: true })).toBe(false)
    expect(canRetryHub({ text: `Coder: ${away}`, load: false })).toBe(false)
    expect(canRetryHub(null)).toBe(false)
  })
  it('clears a failed load once the hub answers, and only then', () => {
    const e = { text: away, load: true }
    expect(errorAfterHub(e, view('unreachable'))).toBe(e)
    expect(errorAfterHub(e, view('ok'))).toBeNull()
  })
  it('keeps a failed change until the user retries, then says to check it', () => {
    const e = { text: away, load: false }
    expect(errorAfterHub(e, view('ok'))).toBe(e)
    expect(errorAfterHub(e, view('unreachable'), true)).toBe(e)
    expect(errorAfterHub(e, view('ok'), true)).toEqual({ text: HUB_BACK_TEXT, load: false })
  })
  it('leaves any other error alone', () => {
    const e = { text: 'Something else', load: true }
    expect(errorAfterHub(e, view('ok'))).toBe(e)
  })
})
