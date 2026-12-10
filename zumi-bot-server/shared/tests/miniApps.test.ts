import { describe, expect, it } from 'vitest'
import {
  addMiniAppTouch,
  emptyMiniAppTouch,
  miniAppTouchEmpty,
  MINIAPP_APPS_MAX,
  MINIAPP_CODE_MAX,
  MINIAPP_DATA_MAX,
  MINIAPP_FILE_MAX,
  MINIAPP_CREATE_TOOL,
  MINIAPP_GET_TOOL,
  MINIAPP_LIST_TOOL,
  MINIAPP_REFRESH_OPTIONS,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_SET_REFRESH_TOOL,
  MINIAPP_STATE_MAX,
  MINIAPP_TITLE_MAX,
  MINIAPP_UPDATE_TOOL,
  buildMiniAppRefreshRoutineInput,
  extractHtmlTitle,
  grantTrustedAskChat,
  grantTrustedChat,
  grantTrustedWorkflow,
  hasTrustedAskChat,
  hasTrustedChat,
  hasTrustedWorkflow,
  isSecretPath,
  parseMiniAppInfo,
  refreshEveryToSchedule,
  revokeTrustedAskChat,
  revokeTrustedChat,
  revokeTrustedWorkflow,
  scheduleToRefreshEvery,
  withMiniAppTools
} from '../src/miniApps'
import { APPS, appsFromPath, appsPath } from '../src/appPaths'

describe('miniApp constants', () => {
  it('defines expected size and count caps', () => {
    expect(MINIAPP_CODE_MAX).toBe(200 * 1024)
    expect(MINIAPP_STATE_MAX).toBe(256 * 1024)
    expect(MINIAPP_DATA_MAX).toBe(512 * 1024)
    expect(MINIAPP_FILE_MAX).toBe(5 * 1024 * 1024)
    expect(MINIAPP_APPS_MAX).toBe(100)
    expect(MINIAPP_TITLE_MAX).toBe(100)
  })
})

describe('parseMiniAppInfo', () => {
  it('parses default html, explicit jsx/tsx, and quoted title', () => {
    expect(parseMiniAppInfo('miniapp')).toEqual({ format: 'html', title: null })
    expect(parseMiniAppInfo('miniapp html title="Sales CSV Explorer"')).toEqual({ format: 'html', title: 'Sales CSV Explorer' })
    expect(parseMiniAppInfo("miniapp tsx title='Trace Viewer'")).toEqual({ format: 'tsx', title: 'Trace Viewer' })
    expect(parseMiniAppInfo('miniapp jsx')).toEqual({ format: 'jsx', title: null })
    expect(parseMiniAppInfo('javascript')).toBeNull()
  })

  it('handles whitespace, title without explicit format, and non-matching prefixes', () => {
    expect(parseMiniAppInfo('  miniapp  ')).toEqual({ format: 'html', title: null })
    expect(parseMiniAppInfo('miniapp title="Quick Calc"')).toEqual({ format: 'html', title: 'Quick Calc' })
    expect(parseMiniAppInfo('miniapp html title=""')).toEqual({ format: 'html', title: null })
    expect(parseMiniAppInfo('miniapp-v2')).toBeNull()
    expect(parseMiniAppInfo('')).toBeNull()
  })
})

describe('extractHtmlTitle', () => {
  it('reads <title> text and trims it', () => {
    expect(extractHtmlTitle('<html><head><title>  My Calc </title></head></html>')).toBe('My Calc')
    expect(extractHtmlTitle('<div>no title</div>')).toBeNull()
  })

  it('handles empty title tags and attributes', () => {
    expect(extractHtmlTitle('<TITLE lang="en">  Trace \n  Viewer </TITLE>')).toBe('Trace Viewer')
    expect(extractHtmlTitle('<title>   </title>')).toBeNull()
  })
})

describe('isSecretPath', () => {
  it('blocks common secret files and .git internals', () => {
    for (const p of [
      '.env',
      'sub/.env.local',
      'cert.pem',
      'priv.key',
      'id_rsa',
      'id_ed25519',
      '.npmrc',
      '.netrc',
      'credentials.json',
      '.git/config',
      'a/.git/HEAD'
    ]) {
      expect(isSecretPath(p), p).toBe(true)
    }
    for (const p of ['data.csv', 'logs/app.log', 'report.json', 'env-notes.md']) {
      expect(isSecretPath(p), p).toBe(false)
    }
  })

  it('blocks additional secret extensions, credentials variants, and backslash paths', () => {
    for (const p of ['bundle.p12', 'cert.pfx', 'sub\\id_rsa.pub', '.GIT\\HEAD', 'secrets/credentials', '.ssh/config']) {
      expect(isSecretPath(p), p).toBe(true)
    }
  })
})

describe('trust helpers', () => {
  it('grants and revokes per-chat and per-workflow trust without duplicates', () => {
    let t = grantTrustedChat({}, 'c1')
    t = grantTrustedChat(t, 'c1')
    expect(hasTrustedChat(t, 'c1')).toBe(true)
    expect(hasTrustedChat(t, 'c2')).toBe(false)
    expect(t.sendPromptChatIds).toEqual(['c1'])
    expect(hasTrustedChat(revokeTrustedChat(t, 'c1'), 'c1')).toBe(false)

    let w = grantTrustedWorkflow({}, 'w1')
    w = grantTrustedWorkflow(w, 'w1')
    expect(hasTrustedWorkflow(w, 'w1')).toBe(true)
    expect(w.runWorkflowIds).toEqual(['w1'])
    expect(hasTrustedWorkflow(revokeTrustedWorkflow(w, 'w1'), 'w1')).toBe(false)
  })

  it('preserves unrelated trust fields and does not mutate input', () => {
    const base = { sendPromptChatIds: ['c1'], runWorkflowIds: ['w1'] }
    const next = grantTrustedChat(base, 'c2')
    expect(base.sendPromptChatIds).toEqual(['c1'])
    expect(next).toEqual({ sendPromptChatIds: ['c1', 'c2'], runWorkflowIds: ['w1'] })
    expect(revokeTrustedWorkflow(next, 'w1')).toEqual({ sendPromptChatIds: ['c1', 'c2'] })
  })
})

describe('apps paths', () => {
  it('round-trips /apps and /apps/<id>', () => {
    expect(APPS).toBe('/apps')
    expect(appsPath(null)).toBe('/apps')
    expect(appsPath('app-1')).toBe('/apps/app-1')
    expect(appsPath('a b')).toBe('/apps/a%20b')
    expect(appsFromPath('/apps')).toEqual({ appId: null })
    expect(appsFromPath('/apps/app-1')).toEqual({ appId: 'app-1' })
    expect(appsFromPath('/apps/a%20b')).toEqual({ appId: 'a b' })
    expect(appsFromPath('/apps/a/b')).toBeNull()
    expect(appsFromPath('/apps/')).toBeNull()
    expect(appsFromPath('/apps/%E0%A4%A')).toBeNull()
    expect(appsFromPath('/workflows')).toBeNull()
  })
})

describe('refresh schedule <-> routine mapping', () => {
  it('round-trips every refresh cadence between MiniAppRefreshEvery and Schedule', () => {
    expect(MINIAPP_REFRESH_OPTIONS).toEqual(['15m', '1h', '6h', 'daily'])
    for (const every of MINIAPP_REFRESH_OPTIONS) {
      const schedule = refreshEveryToSchedule(every)
      expect(scheduleToRefreshEvery(schedule)).toBe(every)
    }
    expect(scheduleToRefreshEvery({ freq: 'once', date: '2026-12-10', time: '10:00' })).toBeNull()
    expect(scheduleToRefreshEvery({ freq: 'custom', cron: '*/5 * * * *' })).toBeNull()
  })

  it('builds a quiet RoutineInput bound to the source chat and referencing miniapps_set_data', () => {
    const input = buildMiniAppRefreshRoutineInput({
      app: { id: 'app-1', title: 'Sales Board', chatId: 'chat-1' },
      every: '1h',
      timeZone: 'America/New_York'
    })
    expect(input).toMatchObject({
      id: null,
      name: 'Refresh Sales Board',
      enabled: true,
      quiet: true,
      timeZone: 'America/New_York',
      target: { kind: 'chat', chatId: 'chat-1' },
      trigger: { kind: 'schedule', schedule: { freq: 'hourly', minute: 0, days: [0, 1, 2, 3, 4, 5, 6] } }
    })
    expect(input.prompt).toContain('miniapps_set_data')
    expect(input.prompt).toContain('app-1')

    const updated = buildMiniAppRefreshRoutineInput({
      app: { id: 'app-1', title: 'Sales Board', chatId: 'chat-1', refresh: { routineId: 'r-9', every: '1h' } },
      every: 'daily',
      timeZone: 'UTC'
    })
    expect(updated.id).toBe('r-9')
    expect(updated.trigger).toEqual({ kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] } })

    expect(() =>
      buildMiniAppRefreshRoutineInput({
        app: { id: 'app-1', title: 'No Chat', chatId: null },
        every: '15m',
        timeZone: 'UTC'
      })
    ).toThrow(/source chat/i)
  })

  it('grants and revokes askChatIds trust cleanly', () => {
    const t = grantTrustedAskChat({}, 'chat-1')
    expect(hasTrustedAskChat(t, 'chat-1')).toBe(true)
    expect(revokeTrustedAskChat(t, 'chat-1')).toEqual({})
  })
})

describe('withMiniAppTools', () => {
  it('appends only read-only mini-app tools when an explicit tools list has no write tool', () => {
    expect(withMiniAppTools(null)).toBeNull()
    expect(withMiniAppTools(['Read'])).toEqual(['Read', MINIAPP_LIST_TOOL, MINIAPP_GET_TOOL])
    expect(withMiniAppTools(['Read', 'Grep', 'Glob', 'WebFetch'])).toEqual([
      'Read',
      'Grep',
      'Glob',
      'WebFetch',
      MINIAPP_LIST_TOOL,
      MINIAPP_GET_TOOL
    ])
    // Preserves an explicitly listed write mini-app tool without adding the other one.
    expect(withMiniAppTools(['Read', MINIAPP_SET_DATA_TOOL])).toEqual(['Read', MINIAPP_SET_DATA_TOOL, MINIAPP_LIST_TOOL, MINIAPP_GET_TOOL])
  })

  it('appends every mini-app tool when an explicit tools list already includes a write tool', () => {
    for (const writeTool of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'Bash(npm test)', 'ApplyPatch']) {
      expect(withMiniAppTools(['Read', writeTool]), writeTool).toEqual([
        'Read',
        writeTool,
        MINIAPP_LIST_TOOL,
        MINIAPP_GET_TOOL,
        MINIAPP_CREATE_TOOL,
        MINIAPP_SET_DATA_TOOL,
        MINIAPP_UPDATE_TOOL,
        MINIAPP_SET_REFRESH_TOOL
      ])
    }
  })
})

describe('addMiniAppTouch', () => {
  it('lists each app once, under the earliest kind, with its latest title', () => {
    const t = emptyMiniAppTouch()
    addMiniAppTouch(t, 'data', { id: 'a', title: 'A' })
    addMiniAppTouch(t, 'refresh', { id: 'b', title: 'B' }, '1h')
    addMiniAppTouch(t, 'edited', { id: 'a', title: 'A2' }) // moves up from data
    addMiniAppTouch(t, 'data', { id: 'a', title: 'A3' }) // stays edited, renamed
    addMiniAppTouch(t, 'refresh', { id: 'b', title: 'B' }, null) // the last schedule wins
    expect(t).toEqual({ created: [], edited: [{ id: 'a', title: 'A3' }], data: [], refresh: [{ id: 'b', title: 'B', every: null }] })
    expect(miniAppTouchEmpty(t)).toBe(false)
    expect(miniAppTouchEmpty(emptyMiniAppTouch())).toBe(true)
  })
})
