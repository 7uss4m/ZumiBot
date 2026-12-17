import { describe, expect, it } from 'vitest'
import {
  AGY_EFFORTS,
  CHAT_MODES,
  EFFORTS,
  effortFits,
  engineChatEffort,
  engineChatMode,
  engineEfforts,
  isChatMode,
  isEffort,
  modeFits,
  runMode
} from '../src/chatRun'

describe('chat permission modes and effort', () => {
  it('knows the modes a chat may keep: never auto (absent says that) and never one that skips approvals', () => {
    expect(['manual', 'acceptEdits', 'plan'].every(isChatMode)).toBe(true)
    expect(['auto', 'bypassPermissions', 'dontAsk', 'default', '', null, 3].some(isChatMode)).toBe(false)
  })

  it('Grok has no effort and runs only Ask and Plan', () => {
    expect(engineEfforts('grok')).toEqual([])
    expect(modeFits('grok', 'manual')).toBe(true)
    expect(modeFits('grok', 'plan')).toBe(true)
    expect(modeFits('grok', 'acceptEdits')).toBe(false)
  })

  it("knows the CLI's effort levels", () => {
    expect(['low', 'medium', 'high', 'xhigh', 'max'].every(isEffort)).toBe(true)
    expect(['minimal', 'none', 'High', '', undefined].some(isEffort)).toBe(false)
  })

  it('Claude and Antigravity run every mode; Codex also plans; ACP and AG-UI only Ask', () => {
    for (const m of CHAT_MODES) {
      expect(modeFits('claude', m)).toBe(true)
      expect(modeFits('agy', m)).toBe(true)
    }
    for (const engine of ['codex', 'acp', 'ag-ui'] as const) {
      expect(modeFits(engine, 'manual')).toBe(true)
      expect(modeFits(engine, 'acceptEdits')).toBe(false)
      expect(modeFits(engine, 'plan')).toBe(engine === 'codex')
    }
  })

  it('returns supported effort levels per engine and checks effortFits', () => {
    expect(AGY_EFFORTS).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(engineEfforts('claude')).toEqual(EFFORTS)
    expect(engineEfforts('claude')).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(engineEfforts('agy')).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(engineEfforts('codex')).toEqual([])
    expect(engineEfforts('acp')).toEqual(EFFORTS)
    expect(engineEfforts('ag-ui')).toEqual([])

    expect(effortFits('claude', 'max')).toBe(true)
    for (const e of ['low', 'medium', 'high', 'xhigh'] as const) {
      expect(effortFits('agy', e)).toBe(true)
    }
    expect(effortFits('agy', 'max')).toBe(false)
    expect(effortFits('codex', 'high')).toBe(false)
    expect(effortFits('acp', 'medium')).toBe(true)
    expect(effortFits('acp', 'max')).toBe(true)
    expect(effortFits('ag-ui', 'low')).toBe(false)
  })

  it("a setting the agent's engine cannot run is ignored or falls back, never handed to the wrong CLI", () => {
    expect(engineChatMode('claude', { permissionMode: 'plan' })).toBe('plan')
    expect(engineChatMode('agy', { permissionMode: 'acceptEdits' })).toBe('acceptEdits')
    expect(engineChatMode('agy', { permissionMode: 'plan' })).toBe('plan')
    expect(engineChatMode('codex', { permissionMode: 'plan' })).toBe('plan')
    expect(engineChatMode('codex', { permissionMode: 'acceptEdits' })).toBeUndefined()
    expect(engineChatMode('codex', { permissionMode: 'manual' })).toBe('manual')
    expect(engineChatMode('claude', {})).toBeUndefined()
    expect(engineChatEffort('claude', { effort: 'xhigh' })).toBe('xhigh')
    expect(engineChatEffort('agy', { effort: 'xhigh' })).toBe('xhigh')
    expect(engineChatEffort('agy', {})).toBe('medium')
    expect(engineChatEffort('agy', { effort: 'max' })).toBe('medium')
    expect(engineChatEffort('codex', { effort: 'xhigh' })).toBeUndefined()
    expect(engineChatEffort('claude', {})).toBe('medium')
    expect(engineChatEffort('acp', {})).toBe('medium')
    expect(engineChatEffort('acp', { effort: 'high' })).toBe('high')
    expect(engineChatEffort('ag-ui', { effort: 'high' })).toBeUndefined()
    expect(engineChatEffort('codex', {})).toBeUndefined()
  })

  it("a turn runs in the chat's mode, else the server's", () => {
    expect(runMode('auto', 'plan')).toBe('plan')
    expect(runMode('auto', undefined)).toBe('auto')
    expect(runMode('manual', undefined)).toBe('manual')
  })
})
