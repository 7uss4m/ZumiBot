import { describe, it, expect } from 'vitest'
import { parseTabCommand, parseTabOffer, parseTabResult } from '../src/webTab'
import { panelMessage, shellMessage } from '../src/webPanel'
describe('tab contract', () => {
  const commands = [
    { op: 'observe' },
    { op: 'back' },
    { op: 'click', ref: '1' },
    { op: 'type', ref: '1', text: '' },
    { op: 'select', ref: '1', values: ['x'] },
    { op: 'scroll', deltaY: -10000 },
    { op: 'wait', ms: 10000, text: 'ready' },
    {
      op: 'steps',
      steps: [
        { op: 'type', ref: '1', text: '' },
        { op: 'click', ref: '2' }
      ]
    }
  ]
  it.each(commands)('round trips $op', (c) => expect(parseTabCommand(c)).toEqual(c))
  it.each([
    { op: 'observe', extra: true },
    { op: 'eval' },
    { op: 'type', ref: '1', text: 'x'.repeat(16385) },
    { op: 'wait', ms: 10001 },
    { op: 'click' },
    { op: 'click', ref: '1', stamp: {} },
    { op: 'steps', steps: [] },
    { op: 'steps', steps: Array(9).fill({ op: 'click', ref: '1' }) },
    { op: 'steps', steps: [{ op: 'back' }] },
    { op: 'steps', steps: [{ op: 'steps', steps: [{ op: 'click', ref: '1' }] }] },
    { op: 'steps', steps: Array(3).fill({ op: 'type', ref: '1', text: 'x'.repeat(16000) }) },
    { op: 'scroll', deltaY: 0.5 },
    { op: 'select', ref: '1', values: [] }
  ])('rejects invalid command %j', (c) => expect(parseTabCommand(c)).toBeNull())
  const offer = { key: '12345678-1234-4234-8234-123456789abc', origin: 'https://example.com' }
  it('accepts origin-only offers', () => {
    expect(parseTabOffer(offer)).toEqual(offer)
    for (const origin of ['https://example.com/', 'https://example.com/path', 'file:///tmp/a', 'https://example.com?secret'])
      expect(parseTabOffer({ ...offer, origin })).toBeNull()
    expect(parseTabOffer({ ...offer, key: 'no' })).toBeNull()
  })
  it('bounds and validates results', () => {
    const page = { path: '/', title: 'Title', text: 'Page', elements: [] }
    expect(parseTabResult({ ok: true, page })).toEqual({ ok: true, page })
    expect(parseTabResult({ ok: true, page: { ...page, text: 'x'.repeat(200001) } })).toBeNull()
    expect(
      parseTabResult({ ok: true, page: { ...page, elements: Array(401).fill({ ref: '1', role: '', name: '', text: '' }) } })
    ).toBeNull()
    expect(parseTabResult({ ok: false, code: 'unknown' })).toBeNull()
    const done = [{ op: 'click', label: 'Save' }, { op: 'wait' }]
    for (const r of [
      { ok: true, done, navigated: true, page },
      { ok: false, code: 'stale', done, page }
    ])
      expect(parseTabResult(r)).toEqual(r)
    for (const r of [
      { ok: true, code: 'stale' },
      { ok: true, done: [{ op: 'eval' }] },
      { ok: true, done: Array(9).fill({ op: 'wait' }) }
    ])
      expect(parseTabResult(r)).toBeNull()
  })
  it('validates messages', () => {
    expect(panelMessage({ type: 'tab-run', key: offer.key, id: 'command', command: commands[0] })).not.toBeNull()
    expect(panelMessage({ type: 'tab-run', key: offer.key, id: 'command', command: { op: 'eval' } })).toBeNull()
    expect(shellMessage({ type: 'tab', offer })).toEqual({ type: 'tab', offer })
    expect(shellMessage({ type: 'tab', offer: null })).toEqual({ type: 'tab', offer: null })
    expect(shellMessage({ type: 'tab-result', id: 'command', result: { ok: false, code: 'eval' } })).toBeNull()
    expect(shellMessage({ type: 'tab-ended', key: offer.key, code: 'denied' })).toBeNull()
  })
})
