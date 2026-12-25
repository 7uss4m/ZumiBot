import { expect, it } from 'vitest'
import { parseProcessCall, parseProcessWire, processTools, previewLine } from '../../src/core/processes/processTools'

it('offers only a process id, with chat ownership supplied by the bridge', () => {
  expect(processTools.find((t) => t.name === 'offer_preview')?.inputSchema).toMatchObject({
    required: ['processId'],
    additionalProperties: false
  })
  expect(parseProcessCall('offer_preview', { processId: 'p_0123456789' })).toEqual({ op: 'offer_preview', processId: 'p_0123456789' })
  expect(parseProcessWire({ op: 'offer_preview', processId: 'p_0123456789' })).toEqual({ op: 'offer_preview', processId: 'p_0123456789' })
  for (const args of [{ processId: 'bad' }, { processId: 'p_0123456789', chatId: 'foreign' }, { id: 'p_0123456789' }])
    expect(() => parseProcessCall('offer_preview', args)).toThrow()
})

it('returns no readiness hint for a missing, secondary or down preview', () => {
  const p = {
    id: 'pv_0123456789',
    processId: 'p',
    chatId: 'c',
    main: true,
    state: 'live' as const,
    port: 3000,
    url: 'https://private.test',
    publicLinks: []
  }
  expect(previewLine([p], 'p')).toBe('\nPreview: ready (use offer_preview if the user wants to see it)')
  expect(previewLine([p], 'other')).toBe('')
  expect(previewLine([{ ...p, main: false }], 'p')).toBe('')
  expect(previewLine([{ ...p, state: 'down' }], 'p')).toBe('')
})
