import { describe, expect, it } from 'vitest'
import { terminalEnv } from '../../../src/core/terminals/terminalEnv'

describe('terminalEnv', () => {
  it('drops ZumiBot and Claude Code names, like a background process', () => {
    const env = terminalEnv({
      PATH: '/bin',
      ZUMIBOT_DATA_DIR: '/d',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDECODE: '1',
      LANG: 'en_US.UTF-8'
    })
    expect(env).toEqual({ PATH: '/bin', LANG: 'en_US.UTF-8' })
  })

  it('drops the multiplexer and size variables of the server own terminal', () => {
    const env = terminalEnv({
      PATH: '/bin',
      LANG: 'C',
      TMUX: '/tmp/tmux-1/default,1,0',
      TMUX_PANE: '%3',
      STY: '123.pts-0',
      COLUMNS: '120',
      LINES: '40'
    })
    expect(env).toEqual({ PATH: '/bin', LANG: 'C' })
  })

  it('sets LANG=C.UTF-8 only when neither LANG nor LC_ALL is set', () => {
    expect(terminalEnv({ PATH: '/bin' }).LANG).toBe('C.UTF-8')
    expect(terminalEnv({ PATH: '/bin', LANG: '' }).LANG).toBe('C.UTF-8')
    expect(terminalEnv({ PATH: '/bin', LC_ALL: 'de_DE.UTF-8' }).LANG).toBeUndefined()
    expect(terminalEnv({ PATH: '/bin', LANG: 'fr_FR.UTF-8' }).LANG).toBe('fr_FR.UTF-8')
  })

  it("keeps the user's own CLAUDE_CODE_OAUTH_TOKEN so claude works in a terminal, and nothing else sign-in related is invented", () => {
    expect(terminalEnv({ PATH: '/bin', LANG: 'C', CLAUDE_CODE_OAUTH_TOKEN: 'tok' }).CLAUDE_CODE_OAUTH_TOKEN).toBe('tok')
    expect('CLAUDE_CODE_OAUTH_TOKEN' in terminalEnv({ PATH: '/bin', LANG: 'C' })).toBe(false)
  })

  it('still drops the vault, capability and every other Claude Code name beside the token', () => {
    const env = terminalEnv({
      PATH: '/bin',
      LANG: 'C',
      CLAUDE_CODE_OAUTH_TOKEN: 'tok',
      CLAUDE_CODE_ENTRYPOINT: 'x',
      ZUMIBOT_VAULT_KEY_FILE: '/k',
      ZUMIBOT_CAPABILITY: 'c'
    })
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_CODE_OAUTH_TOKEN', 'LANG', 'PATH'])
  })
})
