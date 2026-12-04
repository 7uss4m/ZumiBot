import { describe, expect, it } from 'vitest'
import type { RestoreSummary } from '@zumibot/shared/backup'
import { busyPrompt, homeWarning, nextPiece, percent, restoreSettled, resultLine, sizeLabel, summaryLine } from '../src/state/backup'

const summary: RestoreSummary = {
  id: 'u',
  createdAt: Date.UTC(2026, 11, 4, 12),
  version: '0.4.4',
  home: '/home/a',
  sameHome: true,
  files: 1,
  bytes: 3 * 1024 * 1024,
  chats: 2,
  agents: 1
}

describe('backup state', () => {
  it('plans pieces from what the server has', () => {
    expect(nextPiece(0, 10, 4)).toEqual({ start: 0, end: 4 })
    expect(nextPiece(8, 10, 4)).toEqual({ start: 8, end: 10 })
    expect(nextPiece(10, 10, 4)).toBeNull()
  })
  it('labels sizes and progress', () => {
    expect(sizeLabel(500)).toBe('500 B')
    expect(sizeLabel(1536)).toBe('1.5 KB')
    expect(sizeLabel(20 * 1024 * 1024)).toBe('20 MB')
    expect(percent(5, 10)).toBe(50)
    expect(percent(0, 0)).toBe(100)
  })
  it('summarises a backup and warns about another home folder', () => {
    expect(summaryLine(summary, 'en-US')).toMatch(/by ZumiBot 0\.4\.4: 2 chats, 1 agent, 1 file \(3\.0 MB\)\.$/)
    expect(homeWarning(summary)).toBeNull()
    expect(homeWarning({ ...summary, sameHome: false })).toContain('/home/a')
  })
  it('words the busy prompt and the last result', () => {
    expect(busyPrompt(1)).toBe('1 reply is running. Restoring restarts the server and stops it.')
    expect(busyPrompt(3)).toBe('3 replies are running. Restoring restarts the server and stops them.')
    expect(resultLine(null)).toBeNull()
    expect(resultLine({ id: 'u', at: 0, ok: true, aside: 'before-restore-x' })).toMatchObject({ bad: false })
    expect(resultLine({ id: 'u', at: 0, ok: true, aside: 'before-restore-x' })!.text).toContain('before-restore-x')
    expect(resultLine({ id: 'u', at: 0, ok: false, error: 'Nope.' })).toMatchObject({ bad: true })
  })
  it('knows when the restart is over', () => {
    expect(restoreSettled('u', { pending: true, last: null })).toBe(false)
    expect(restoreSettled('u', { pending: false, last: { id: 'u', at: 1, ok: true } })).toBe(true)
  })
})
