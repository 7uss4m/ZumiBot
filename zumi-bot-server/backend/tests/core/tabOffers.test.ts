import { it, expect } from 'vitest'
import { TabOffers } from '../../src/core/webtab/tabOffers'
it('keeps queued offers when a used message goes idle', () => {
  const offers = new TabOffers()
  const tab = { key: 'key', origin: 'https://example.com', connId: 'connection' }
  offers.offer('chat', 'first', tab)
  offers.offer('chat', 'queued', { ...tab, key: 'queued' })
  expect(offers.take('chat', 'first')).toEqual(tab)
  expect(offers.take('chat', 'first')).toEqual(tab)
  offers.idle('chat')
  expect(offers.take('chat', 'first')).toBeNull()
  expect(offers.take('chat', 'queued')?.key).toBe('queued')
  offers.dropConnection('connection')
  expect(offers.take('chat', 'queued')).toBeNull()
})
