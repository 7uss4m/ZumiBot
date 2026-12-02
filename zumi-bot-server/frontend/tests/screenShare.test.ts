import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import { pendingFromItems } from '../src/state/resync'
import { cardView, frameMeta, frameSize, metaHeaders, needsCountdown, noDisplayMediaNote, screenPending } from '../src/state/screenShare'

describe('screen share frameSize', () => {
  it('keeps a frame that fits', () => {
    expect(frameSize(1920, 1080)).toEqual({ width: 1920, height: 1080 })
    expect(frameSize(800, 600)).toEqual({ width: 800, height: 600 })
  })
  it('scales the long edge down to 1920 and keeps the aspect', () => {
    expect(frameSize(3840, 2160)).toEqual({ width: 1920, height: 1080 })
    expect(frameSize(5120, 2880)).toEqual({ width: 1920, height: 1080 })
    expect(frameSize(1080, 2400)).toEqual({ width: 864, height: 1920 })
  })
  it('gives whole pixels, at least one', () => {
    const { width, height } = frameSize(2001, 7)
    expect(Number.isInteger(width) && Number.isInteger(height)).toBe(true)
    expect(height).toBeGreaterThanOrEqual(1)
  })
})

describe('screen share needsCountdown', () => {
  it('counts down for a whole screen or an unknown source only', () => {
    expect(needsCountdown('window')).toBe(false)
    expect(needsCountdown('browser')).toBe(false)
    expect(needsCountdown('monitor')).toBe(true)
    expect(needsCountdown('unknown')).toBe(true)
  })
})

describe('screen share noDisplayMediaNote', () => {
  it('asks a desktop shell (window or island) to update, and a bare browser for a computer', () => {
    expect(noDisplayMediaNote(true)).toBe('Update the desktop app to share your screen.')
    expect(noDisplayMediaNote(false)).toBe('Screen sharing needs a computer.')
  })
})

describe('screen share cardView', () => {
  const base = { status: 'pending', hasDisplayMedia: true, held: false, countingDown: null } as const
  it('offers Share screen until this tab holds a capture', () => {
    expect(cardView(base)).toEqual({ kind: 'share', canDeny: true })
  })
  it('offers Allow once this tab holds the capture', () => {
    expect(cardView({ ...base, held: true })).toEqual({ kind: 'allow', canDeny: true })
  })
  it('a capture held in another tab still shows Share screen here', () => {
    expect(cardView({ ...base, held: false })).toMatchObject({ kind: 'share' })
  })
  it('says sharing is unavailable without display media, but keeps Deny', () => {
    expect(cardView({ ...base, hasDisplayMedia: false })).toEqual({ kind: 'noDisplayMedia', canDeny: true })
  })
  it('counts down 3, 2, 1', () => {
    for (const n of [3, 2, 1])
      expect(cardView({ ...base, held: true, countingDown: n })).toMatchObject({ kind: 'counting', secondsLeft: n })
  })
  it('shows the outcome of a decided card', () => {
    expect(cardView({ ...base, status: 'shared', width: 1920, height: 1080 })).toEqual({
      kind: 'done',
      canDeny: false,
      outcome: 'Shared 1920×1080'
    })
    expect(cardView({ ...base, status: 'shared' }).outcome).toBe('Shared')
    expect(cardView({ ...base, status: 'shared', width: 1920, height: 1080, source: 'RedApp' }).outcome).toBe('Shared "RedApp" 1920×1080')
    expect(cardView({ ...base, status: 'shared', source: '' }).outcome).toBe('Shared')
    expect(cardView({ ...base, status: 'denied' }).outcome).toBe('Not shared')
    expect(cardView({ ...base, status: 'stopped' }).outcome).toBe('Stopped')
    expect(cardView({ ...base, status: 'expired' }).outcome).toBe('No answer')
    expect(cardView({ ...base, status: 'interrupted' }).outcome).toBe('Cancelled')
  })
})

describe('screen share pending looks', () => {
  const item = (id: string, status: 'pending' | 'shared'): ChatItem => ({
    type: 'screen-request',
    id,
    ts: 1,
    agent: 'a',
    request: { id, chatId: 'c', turnId: 't', agent: 'a', reason: 'r', createdAt: 1, status }
  })
  it('lists only the pending looks, and they count as waiting', () => {
    const items = [item('1', 'pending'), item('2', 'shared')]
    expect(screenPending(items).map((i) => i.id)).toEqual(['1'])
    expect(pendingFromItems(items)).toBe(1)
  })
})

describe('screen share frameMeta', () => {
  it('trims the label and maps a tab to a window', () => {
    expect(frameMeta('  RedApp ', 'window')).toEqual({ source: 'RedApp', surface: 'window' })
    expect(frameMeta('Docs', 'browser')).toEqual({ source: 'Docs', surface: 'window' })
    expect(frameMeta('Screen 1', 'monitor')).toEqual({ source: 'Screen 1', surface: 'monitor' })
  })
  it('drops an empty label and raw source ids', () => {
    for (const label of [undefined, '', '   ', 'screen:0:0', 'window:123:0', 'web-contents-media-stream://x'])
      expect(frameMeta(label, 'unknown')).toEqual({ surface: 'unknown' })
  })
  it('cuts the label to 200 characters without splitting a surrogate pair', () => {
    expect(frameMeta('a'.repeat(500), 'window').source).toHaveLength(200)
    const cut = frameMeta('😀'.repeat(250), 'window').source!
    expect(Array.from(cut)).toHaveLength(200)
    expect(() => encodeURIComponent(cut)).not.toThrow()
  })
  it('metaHeaders encodes the name and omits it when absent', () => {
    expect(metaHeaders({ source: 'A B/é', surface: 'window' })).toEqual({
      'X-Screen-Surface': 'window',
      'X-Screen-Source': 'A%20B%2F%C3%A9'
    })
    expect(metaHeaders({ surface: 'monitor' })).toEqual({ 'X-Screen-Surface': 'monitor' })
  })
})
