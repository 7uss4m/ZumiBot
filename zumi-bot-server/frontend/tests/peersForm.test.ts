import { describe, expect, it } from 'vitest'
import type { AgentSummary } from '@zumibot/shared/types'
import {
  exposableAgents,
  hostOf,
  inviteExpiresText,
  labelError,
  labelFromCode,
  lastUsedText,
  outboundStateText,
  parseDailyCap
} from '../src/state/peersForm'

const agent = (name: string, o: Partial<AgentSummary> = {}) => ({ name, error: null, ...o }) as AgentSummary

describe('peers form', () => {
  it('exposableAgents drops Zumi Bot, broken and remote agents and sorts', () => {
    const list = [
      agent('ops'),
      agent('zumi-bot'),
      agent('dev'),
      agent('bad', { error: 'x' }),
      agent('ext', { provider: 'ag-ui' }),
      agent('cx', { provider: 'codex' })
    ]
    expect(exposableAgents(list)).toEqual(['cx', 'dev', 'ops'])
  })

  it('labelError refuses empty, bad characters, too long and taken labels', () => {
    expect(labelError('my-box', [])).toBeNull()
    expect(labelError('', [])).toMatch(/label/i)
    expect(labelError('My Box', [])).toMatch(/lowercase/i)
    expect(labelError('a'.repeat(25), [])).toMatch(/24/)
    expect(labelError('box', ['box'])).toMatch(/already/i)
    expect(labelError('box', ['other'])).toBeNull()
  })

  it('outboundStateText says what a state means', () => {
    expect(outboundStateText('ok')).toBe('')
    expect(outboundStateText('unreachable')).toBe("Can't reach it")
    expect(outboundStateText('revoked')).toBe('It removed this server')
    expect(outboundStateText('version')).toBe('Update needed (versions differ)')
  })

  it('inviteExpiresText counts minutes left, rounding up', () => {
    const now = 1_000_000
    expect(inviteExpiresText(now + 600_000, now)).toBe('Expires in 10 min')
    expect(inviteExpiresText(now + 61_000, now)).toBe('Expires in 2 min')
    expect(inviteExpiresText(now + 1_000, now)).toBe('Expires in 1 min')
    expect(inviteExpiresText(now, now)).toBe('Expired')
    expect(inviteExpiresText(now - 5, now)).toBe('Expired')
  })

  it('labelFromCode takes the first host label, normalized', () => {
    expect(labelFromCode('https://mac.tail1234.ts.net#' + 'x'.repeat(43))).toBe('mac')
    expect(labelFromCode('https://My_Box.example.com#abc')).toBe('my-box')
    expect(labelFromCode('garbage')).toBe('')
    expect(labelFromCode('')).toBe('')
  })

  it('lastUsedText reads a time as an age', () => {
    const now = 10 * 3_600_000
    expect(lastUsedText(null, now)).toBe('Never used')
    expect(lastUsedText(now - 20_000, now)).toBe('Last used just now')
    expect(lastUsedText(now - 5 * 60_000, now)).toBe('Last used 5 min ago')
    expect(lastUsedText(now - 3 * 3_600_000, now)).toBe('Last used 3 h ago')
    expect(lastUsedText(now - 72 * 3_600_000, now - 0 + 0)).toMatch(/^Last used/)
  })

  it('hostOf shows the host, or the text when it is no address', () => {
    expect(hostOf('https://mac.ts.net')).toBe('mac.ts.net')
    expect(hostOf('https://mac.ts.net:8443')).toBe('mac.ts.net:8443')
    expect(hostOf('not a url')).toBe('not a url')
  })

  it('parseDailyCap takes a whole number from 1 to 1000 only', () => {
    expect(parseDailyCap('20')).toBe(20)
    expect(parseDailyCap(' 1000 ')).toBe(1000)
    for (const bad of ['', '0', '1001', '1.5', '-3', 'ten', '1e2']) expect(parseDailyCap(bad), bad).toBeNull()
  })
})
