import { describe, expect, it } from 'vitest'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  MINIAPP_REFRESH_CHOICES,
  canConfigureRefresh,
  chatLabelFor,
  computeMenuPosition,
  formatUpdatedAgo,
  hasAnyTrust,
  miniAppEmptyState,
  normalizeRenameTitle,
  refreshButtonLabel,
  workflowLabelFor
} from '../src/state/miniAppView'

function chat(overrides: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id: 'c1',
    agentName: 'alice',
    sessionId: null,
    cwd: '/work',
    title: 'Alice Chat',
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false,
    ...overrides
  }
}

describe('miniAppView state helpers', () => {
  it('formats relative data updatedAt timestamps', () => {
    const now = 10_000_000
    expect(formatUpdatedAgo(null, now)).toBeNull()
    expect(formatUpdatedAgo(now - 10_000, now)).toBe('Updated just now')
    expect(formatUpdatedAgo(now - 5 * 60_000, now)).toBe('Updated 5 min ago')
    expect(formatUpdatedAgo(now - 2 * 3_600_000, now)).toBe('Updated 2 hr ago')
    expect(formatUpdatedAgo(now - 3 * 86_400_000, now)).toBe('Updated 3 days ago')
  })

  it('formats refresh choices and button labels', () => {
    expect(MINIAPP_REFRESH_CHOICES.map((c) => c.value)).toEqual([null, '15m', '1h', '6h', 'daily'])
    expect(refreshButtonLabel(undefined)).toBe('Refresh…')
    expect(refreshButtonLabel({ routineId: 'r1', every: '15m' })).toBe('Refresh: 15 min')
    expect(refreshButtonLabel({ routineId: 'r1', every: '1h' })).toBe('Refresh: 1 h')
    expect(refreshButtonLabel({ routineId: 'r1', every: '6h' })).toBe('Refresh: 6 h')
    expect(refreshButtonLabel({ routineId: 'r1', every: 'daily' })).toBe('Refresh: daily')
  })

  it('checks whether a source chat supports quiet refresh', () => {
    const chats: ChatMeta[] = [
      chat({ id: 'single', agentName: 'alice' }),
      chat({ id: 'codex-agent-chat', agentName: 'codex-bot' }),
      chat({ id: 'continued-codex', agentName: 'alice', engine: 'codex' }),
      chat({ id: 'acp-chat', agentName: 'acp-bot' }),
      chat({ id: 'archived', archivedAt: 2000 }),
      chat({ id: 'asked', asked: { by: 'bob', from: 'p', fromTitle: 'P', chain: ['bob'] } }),
      chat({ id: 'room', group: { members: ['a', 'b'], sessions: {}, seen: {}, role: '', active: [], queue: [] } })
    ]
    const agents = [{ name: 'alice' }, { name: 'codex-bot', provider: 'codex' as const }, { name: 'acp-bot', provider: 'acp' as const }]
    expect(canConfigureRefresh('single', chats, agents)).toBe(true)
    expect(canConfigureRefresh('codex-agent-chat', chats, agents)).toBe(false)
    expect(canConfigureRefresh('continued-codex', chats, agents)).toBe(false)
    expect(canConfigureRefresh('acp-chat', chats, agents)).toBe(false)
    expect(canConfigureRefresh('archived', chats, agents)).toBe(false)
    expect(canConfigureRefresh('asked', chats, agents)).toBe(false)
    expect(canConfigureRefresh('room', chats, agents)).toBe(false)
    expect(canConfigureRefresh('missing', chats, agents)).toBe(false)
    expect(canConfigureRefresh(null, chats, agents)).toBe(false)
  })

  it('computes menu position, labels, trust checks, rename normalization, and empty state', () => {
    expect(computeMenuPosition({ right: 300, bottom: 40, top: 10 }, 1000, 196)).toEqual({ left: 104, top: 44, above: 6 })
    expect(computeMenuPosition({ right: 50, bottom: 40, top: 10 }, 1000, 196)).toEqual({ left: 8, top: 44, above: 6 })

    const chats = [chat({ id: 'c1', title: 'Roadmap' }), chat({ id: 'c2', title: '', agentName: 'bob' })]
    expect(chatLabelFor('c1', chats)).toBe('Roadmap')
    expect(chatLabelFor('c2', chats)).toBe('bob')
    expect(chatLabelFor('c3', chats)).toBe('c3')

    expect(workflowLabelFor('w1', [{ id: 'w1', name: 'Deploy' }])).toBe('Deploy')
    expect(workflowLabelFor('w2', [{ id: 'w1', name: 'Deploy' }])).toBe('w2')

    expect(hasAnyTrust({})).toBe(false)
    expect(hasAnyTrust({ askChatIds: ['c1'] })).toBe(true)
    expect(hasAnyTrust({ sendPromptChatIds: ['c1'] })).toBe(true)
    expect(hasAnyTrust({ runWorkflowIds: ['w1'] })).toBe(true)

    expect(normalizeRenameTitle('  New Title  ', 'Old')).toBe('New Title')
    expect(normalizeRenameTitle('   ', 'Old')).toBeNull()
    expect(normalizeRenameTitle('Old', 'Old')).toBeNull()

    expect(miniAppEmptyState('missing-id', true).title).toBe('Mini-App not found')
    expect(miniAppEmptyState(null, true).title).toBe('Select a Mini-App')
    expect(miniAppEmptyState(null, false).title).toBe('No pinned Mini-Apps yet')
  })
})
