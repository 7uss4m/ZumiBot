import { describe, expect, it } from 'vitest'
import { parseCliVersion, recheckDue } from '@zumibot/shared/diagnostics'
import { cliLine, diskLine, formatBytes, formatUptime, recheckLine, serversSummary, sortServers } from '../src/state/diagnostics'

const GB = 1024 ** 3

describe('diagnostics formatting', () => {
  it('formatBytes', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(3.42 * GB)).toBe('3.4 GB')
    expect(formatBytes(120 * GB)).toBe('120 GB')
    expect(formatBytes(-5)).toBe('0 B')
  })

  it('formatUptime keeps the two largest units', () => {
    expect(formatUptime(45.7)).toBe('45 s')
    expect(formatUptime(12 * 60)).toBe('12 min')
    expect(formatUptime(3 * 3600 + 5 * 60)).toBe('3 h 5 min')
    expect(formatUptime(3 * 3600)).toBe('3 h')
    expect(formatUptime(2 * 86_400 + 4 * 3600 + 59)).toBe('2 d 4 h')
  })

  it('cliLine', () => {
    expect(cliLine({ path: null, version: null })).toBe('Not found')
    expect(cliLine({ path: '/x', version: null })).toBe('Found, version unknown')
    expect(cliLine({ path: '/x', version: '1.2.3' })).toBe('1.2.3')
  })

  it('diskLine warns under 5 GB or 5%', () => {
    expect(diskLine(null)).toEqual({ text: 'Unknown', low: false })
    expect(diskLine({ free: 50 * GB, total: 500 * GB })).toEqual({ text: '50 GB free of 500 GB', low: false })
    expect(diskLine({ free: 4 * GB, total: 20 * GB }).low).toBe(true)
    expect(diskLine({ free: 40 * GB, total: 1000 * GB }).low).toBe(true)
  })

  it('serversSummary', () => {
    expect(serversSummary([])).toBe('No MCP servers')
    const s = (status: 'connected' | 'needs-auth' | 'failed' | 'disabled' | 'pending') => ({ name: 'n', status, source: 'user' as const })
    expect(serversSummary([s('connected'), s('connected'), s('needs-auth'), s('failed'), s('disabled'), s('pending')])).toBe(
      '2 connected, 1 needs sign-in, 1 failed, 1 off, 1 unknown'
    )
    expect(serversSummary([s('needs-auth'), s('needs-auth')])).toBe('2 need sign-in')
  })
})

describe('sortServers', () => {
  it('puts failed, then needs sign-in first, keeps the CLI order within a status, and off servers last', () => {
    const s = (name: string, status: 'connected' | 'needs-auth' | 'failed' | 'disabled' | 'pending' | 'unknown') => ({
      name,
      status,
      source: 'user' as const
    })
    const list = [
      s('a', 'connected'),
      s('b', 'disabled'),
      s('c', 'needs-auth'),
      s('d', 'failed'),
      s('e', 'pending'),
      s('f', 'needs-auth'),
      s('g', 'failed')
    ]
    expect(sortServers(list).map((x) => x.name)).toEqual(['d', 'g', 'c', 'f', 'e', 'a', 'b'])
    expect(list[0].name).toBe('a') // the input is not reordered
  })
})

describe('the e2e reminder', () => {
  it('parseCliVersion reads both CLIs', () => {
    expect(parseCliVersion('2.1.322 (Claude Code)\n')).toBe('2.1.322')
    expect(parseCliVersion('codex-cli 0.164.0-alpha.2')).toBe('0.164.0-alpha.2')
    expect(parseCliVersion('nothing')).toBeNull()
  })

  it('is due when Claude Code reports a version not marked run', () => {
    const v = (version: string | null) => ({ path: '/c', version })
    expect(recheckDue({ claude: v('2.1.322'), checkedClaude: null })).toBe(true)
    expect(recheckDue({ claude: v('2.1.322'), checkedClaude: '2.1.300' })).toBe(true)
    expect(recheckDue({ claude: v('2.1.322'), checkedClaude: '2.1.322' })).toBe(false)
    expect(recheckDue({ claude: v(null), checkedClaude: null })).toBe(false)
    expect(recheckLine({ claude: v('2.1.322'), checkedClaude: '2.1.300' })).toMatchObject({ due: true })
    expect(recheckLine({ claude: v('2.1.322'), checkedClaude: '2.1.300' }).text).toMatch(/npm run e2e.*probe:sandbox/)
    expect(recheckLine({ claude: v(null), checkedClaude: null }).due).toBe(false)
  })
})
