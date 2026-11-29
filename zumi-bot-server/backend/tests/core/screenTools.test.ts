import { afterEach, expect, it, vi } from 'vitest'
import {
  SCREEN_PROGRESS_MS,
  parseScreenCall,
  screenToolResult,
  screenTools,
  startScreenProgress
} from '../../src/core/screen/screenTools'
import { SCREEN_SYSTEM } from '../../src/core/screen/screenPrompt'

afterEach(() => {
  vi.useRealTimers()
})

it('describes one tool with a required, bounded reason', () => {
  expect(screenTools).toHaveLength(1)
  expect(screenTools[0].name).toBe('screen_look')
  expect(screenTools[0].inputSchema).toEqual({
    type: 'object',
    required: ['reason'],
    additionalProperties: false,
    properties: { reason: { type: 'string', minLength: 1, maxLength: 200 } }
  })
})

it('trims the reason and refuses unknown keys, blanks and long text', () => {
  expect(parseScreenCall('screen_look', { reason: '  the error dialog \n' })).toEqual({ reason: 'the error dialog' })
  expect(() => parseScreenCall('screen_look', { reason: 'x', chatId: 'other' })).toThrow('Invalid screen call')
  expect(() => parseScreenCall('screen_look', {})).toThrow('Invalid screen call')
  expect(() => parseScreenCall('screen_look', { reason: ' \t\n ' })).toThrow('Invalid screen call')
  expect(() => parseScreenCall('screen_look', { reason: 5 })).toThrow('Invalid screen call')
  expect(() => parseScreenCall('screen_look', 'x')).toThrow('Invalid screen call')
  expect(() => parseScreenCall('other', { reason: 'x' })).toThrow('Invalid screen call')
  expect(parseScreenCall('screen_look', { reason: 'x'.repeat(200) }).reason).toHaveLength(200)
  expect(() => parseScreenCall('screen_look', { reason: 'x'.repeat(201) })).toThrow('Invalid screen call')
})

it('returns the frame as an image block plus its size, and only fixed text otherwise', () => {
  const data = Buffer.from([1, 2, 3])
  expect(screenToolResult({ ok: true, mime: 'image/png', data, width: 1920, height: 1080 })).toEqual({
    content: [
      { type: 'image', data: data.toString('base64'), mimeType: 'image/png' },
      { type: 'text', text: 'Screen frame 1920×1080' }
    ]
  })
  expect(screenToolResult({ ok: false, status: 'denied' })).toEqual({
    content: [{ type: 'text', text: 'The user did not share their screen.' }]
  })
  expect(screenToolResult({ ok: false, status: 'unavailable' })).toEqual({
    content: [{ type: 'text', text: 'Screen sharing is unavailable in this run.' }]
  })
})

it('words the frame text by surface, and escapes quotes in the name', () => {
  const data = Buffer.from([1])
  const text = (extra: object) => (screenToolResult({ ok: true, mime: 'image/png', data, width: 8, height: 6, ...extra }).content[1] as { text: string }).text
  expect(text({ surface: 'window', source: 'RedApp' })).toBe('Screen frame 8×6 of the window "RedApp".')
  expect(text({ surface: 'window', source: 'say "hi"' })).toBe('Screen frame 8×6 of the window "say \\"hi\\"".')
  expect(text({ surface: 'monitor', source: 'Screen 1' })).toBe('Screen frame 8×6 of the whole screen.')
  expect(text({ surface: 'monitor' })).toBe('Screen frame 8×6 of the whole screen.')
  expect(text({ surface: 'window' })).toBe('Screen frame 8×6')
  expect(text({ surface: 'unknown', source: 'RedApp' })).toBe('Screen frame 8×6')
  expect(text({ source: 'RedApp' })).toBe('Screen frame 8×6')
})

it('sends a progress notification every 30 seconds until stopped', () => {
  vi.useFakeTimers()
  const sent: unknown[] = []
  const stop = startScreenProgress(async (p) => void sent.push(p), 'tok')
  expect(SCREEN_PROGRESS_MS).toBe(30000)
  vi.advanceTimersByTime(29999)
  expect(sent).toHaveLength(0)
  vi.advanceTimersByTime(1)
  vi.advanceTimersByTime(30000)
  expect(sent).toEqual([
    { progressToken: 'tok', progress: 1, message: 'Waiting for the user to share their screen' },
    { progressToken: 'tok', progress: 2, message: 'Waiting for the user to share their screen' }
  ])
  stop()
  vi.advanceTimersByTime(90000)
  expect(sent).toHaveLength(2)
})

it('a failed progress send does not throw', async () => {
  vi.useFakeTimers()
  let calls = 0
  const stop = startScreenProgress(async () => {
    calls++
    throw new Error('closed')
  }, 1)
  await vi.advanceTimersByTimeAsync(60000)
  stop()
  expect(calls).toBe(2)
})

it('tells the agent the rules of looking', () => {
  expect(SCREEN_SYSTEM).toContain('screen_look')
  expect(SCREEN_SYSTEM).toMatch(/window/)
  expect(SCREEN_SYSTEM).toMatch(/password/)
  expect(SCREEN_SYSTEM).toMatch(/denies/)
  expect(SCREEN_SYSTEM).toMatch(/loop/)
})
