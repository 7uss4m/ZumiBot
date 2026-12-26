import { expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import { liveState } from '../src/state/groupChat'
import { noPanelTab, tabChip, tabOffered, tabSent, tabToSend } from '../src/state/webTab'

const a = { key: 'a', origin: 'https://app.example.com' }
const b = { key: 'b', origin: 'http://localhost:4200' }

it('shows no chip for an extension that never spoke of a tab, then follows the tab', () => {
  expect(tabChip(noPanelTab)).toBeNull()
  expect(tabToSend(noPanelTab)).toBeNull()
  const none = tabOffered(noPanelTab, null)
  expect(tabChip(none)).toEqual({ state: 'ask' })
  expect(tabToSend(none)).toBeNull()
  const on = tabOffered(none, b)
  expect(tabChip(on)).toEqual({ state: 'on', site: 'localhost:4200' })
  expect(tabToSend(on)).toEqual(b)
})
it('✕ holds while the tab stays, and ends with the message or another tab', () => {
  const off = { ...tabOffered(noPanelTab, a), off: true }
  expect(tabChip(off)).toEqual({ state: 'off', site: 'app.example.com' })
  expect(tabToSend(off)).toBeNull()
  expect(tabOffered(off, { ...a }).off).toBe(true)
  expect(tabOffered(off, b).off).toBe(false)
  expect(tabOffered(off, null).off).toBe(false)
  expect(tabToSend(tabSent(off))).toEqual(a)
})
it('a waiting card means the agent waits for the user', () => {
  const card = (status: string) => [{ type: 'tab-request', id: 'r', request: { status } }] as unknown as Parameters<typeof liveState>[0]
  expect(liveState(card('pending'))).toBe('approval')
  expect(liveState(card('allowed'))).not.toBe('approval')
  expect((card('pending')[0] as ChatItem).type).toBe('tab-request')
})
