import { describe, expect, it } from 'vitest'
import type { ChatConflict } from '@zumibot/shared/conflicts'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { conflictChipView, headsUpMessage, pauseAction } from '../src/state/conflicts'

const agents: AgentSummary[] = [
  { filePath: '/a/dev.md', name: 'dev', description: '', color: null, icon: null, error: null, builtIn: false },
  { filePath: '/a/rev.md', name: 'rev', description: '', color: null, icon: null, error: null, builtIn: false },
  {
    filePath: '/a/acp.md',
    name: 'acp-bot',
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    provider: 'acp'
  }
]

const chat = (id: string, extra: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'dev',
  sessionId: null,
  cwd: `/repo-${id}`,
  title: `Chat ${id}`,
  createdAt: 1000,
  updatedAt: 1000,
  inFlight: false,
  ...extra
})

const conflict = (overrides: Partial<ChatConflict> = {}): ChatConflict => ({
  chatId: 'c1',
  otherChatId: 'c2',
  branch: 'zumibot/one',
  otherBranch: 'zumibot/two',
  files: ['src/a.ts', 'src/b.ts'],
  count: 2,
  fileCount: 4,
  otherFileCount: 2,
  order: {
    first: 'c2',
    then: 'c1',
    firstBranch: 'zumibot/two',
    thenBranch: 'zumibot/one',
    reason: 'fewer changed files (2 vs 4)'
  },
  ...overrides
})

describe('pauseAction', () => {
  it('enables pausing for a running normal chat', () => {
    const c = chat('c1', { inFlight: true })
    expect(pauseAction(c, agents, 'Pause this chat', false)).toEqual({
      label: 'Pause this chat',
      disabled: false,
      title: 'Pause after the current step finishes'
    })
  })

  it('disables with clear tooltips for idle, paused, pausing, compacting, asked, offline or missing, and enables an ACP chat', () => {
    expect(pauseAction(chat('c1', { inFlight: false }), agents, 'Pause', false)).toMatchObject({
      disabled: true,
      title: 'Not running'
    })
    expect(pauseAction(chat('c1', { inFlight: true, pause: 'pausing' }), agents, 'Pause', false)).toMatchObject({
      disabled: true,
      title: 'Already pausing'
    })
    expect(pauseAction(chat('c1', { inFlight: false, pause: 'paused' }), agents, 'Pause', false)).toMatchObject({
      disabled: true,
      title: 'Already paused'
    })
    expect(pauseAction(chat('c1', { inFlight: true, compacting: true }), agents, 'Pause', false)).toMatchObject({
      disabled: true,
      title: 'Compacting context'
    })
    expect(
      pauseAction(
        chat('c1', {
          inFlight: true,
          asked: { by: 'dev', from: 'c0', fromTitle: 'Parent', chain: ['dev'] }
        }),
        agents,
        'Pause',
        false
      )
    ).toMatchObject({ disabled: true, title: 'Read-only asked chat' })
    expect(pauseAction(chat('c1', { inFlight: true }), agents, 'Pause', true)).toMatchObject({
      disabled: true,
      title: 'Not connected'
    })
    expect(pauseAction(null, agents, 'Pause', false)).toMatchObject({
      disabled: true,
      title: 'Chat is unavailable'
    })
    expect(pauseAction(chat('c1', { inFlight: true, agentName: 'acp-bot' }), agents, 'Pause', false)).toMatchObject({
      disabled: false,
      title: 'Pause after the current step finishes'
    })
  })
})

const makeFiles = (n: number): string[] => Array.from({ length: n }, (_, i) => `src/f${i + 1}.ts`)

describe('headsUpMessage', () => {
  it('names the first chat title, branch, and 1 overlapping file', () => {
    expect(headsUpMessage('zumibot/radar-agent-db14ec', 'Login refactor', ['src/app.ts'], 1)).toBe(
      'Heads-up: "Login refactor", another chat working on branch zumibot/radar-agent-db14ec, also changes 1 file: src/app.ts. "Login refactor" should merge first. Don\'t rebase yet; keep going, and avoid further edits to these files where you can. When I tell you it has merged, rebase this branch onto zumibot/radar-agent-db14ec and resolve the conflicts.'
    )
  })

  it('drops branch clauses gracefully when no branch is known', () => {
    expect(headsUpMessage(null, 'Login refactor', ['src/app.ts'], 1)).toBe(
      'Heads-up: "Login refactor", another chat, also changes 1 file: src/app.ts. "Login refactor" should merge first. Don\'t rebase yet; keep going, and avoid further edits to these files where you can. When I tell you it has merged, rebase this branch onto it and resolve the conflicts.'
    )
  })

  it('lists all files without overflow for 3 files and exactly 10 files', () => {
    const three = headsUpMessage('zumibot/one', 'Login refactor', ['src/a.ts', 'src/b.ts', 'src/c.ts'], 3)
    expect(three).toContain('also changes 3 files: src/a.ts, src/b.ts, src/c.ts.')
    expect(three).not.toContain('more')

    const tenNames = makeFiles(10)
    const ten = headsUpMessage('zumibot/one', 'Login refactor', tenNames, 10)
    expect(ten).toContain(`also changes 10 files: ${tenNames.join(', ')}.`)
    expect(ten).not.toContain('more')
  })

  it('caps listed names at 10 and reports remaining count against totalCount at both 10-name and 50-name caps', () => {
    const elevenNames = makeFiles(11)
    expect(headsUpMessage('zumibot/one', 'Login refactor', elevenNames, 11)).toContain(
      `also changes 11 files: ${elevenNames.slice(0, 10).join(', ')} and 1 more.`
    )

    const twelveNames = makeFiles(12)
    expect(headsUpMessage('zumibot/one', 'Login refactor', twelveNames, 12)).toContain(
      `also changes 12 files: ${twelveNames.slice(0, 10).join(', ')} and 2 more.`
    )

    const fiftyNames = makeFiles(50)
    expect(headsUpMessage('zumibot/one', 'Login refactor', fiftyNames, 50)).toContain(
      `also changes 50 files: ${fiftyNames.slice(0, 10).join(', ')} and 40 more.`
    )

    expect(headsUpMessage('zumibot/one', 'Login refactor', fiftyNames, 51)).toContain(
      `also changes 51 files: ${fiftyNames.slice(0, 10).join(', ')} and 41 more.`
    )

    expect(headsUpMessage('zumibot/one', 'Login refactor', fiftyNames, 60)).toContain(
      `also changes 60 files: ${fiftyNames.slice(0, 10).join(', ')} and 50 more.`
    )
  })
})

describe('conflictChipView', () => {
  it('returns null when there are no conflicts', () => {
    expect(conflictChipView(chat('c1'), [], [], agents, false)).toBeNull()
  })

  it('builds viewer-relative merge order, branch line, tooltip, heads-up, and pause states when the other chat merges first', () => {
    const c1 = chat('c1', { title: 'Billing UI', inFlight: true })
    const c2 = chat('c2', { title: 'Checkout API', inFlight: false })
    const view = conflictChipView(c1, [conflict()], [c1, c2], agents, false)!

    expect(view.label).toBe('Conflict: 2 files with Checkout API')
    expect(view.shortLabel).toBe('2 files')
    expect(view.title).toBe(
      'Conflict: 2 files with Checkout API\nCheckout API: src/a.ts, src/b.ts\nClick for merge order or to pause a chat'
    )
    expect(view.items).toHaveLength(1)
    const item = view.items[0]!
    expect(item.countLabel).toBe('2 overlapping files')
    expect(item.mergeSuggestion).toBe('Merge Checkout API first, then have this chat rebase on it')
    expect(item.mergeBranches).toBe('Branches: zumibot/two, then zumibot/one')
    expect(item.mergeReason).toBe('fewer changed files (2 vs 4)')
    expect(item.rebaseTargetId).toBe('c1')
    expect(item.rebaseButtonLabel).toBe('Send heads-up to this chat')
    expect(item.rebaseButtonTitle).toBe('Sends a message now: tells it which files overlap and to rebase after "Checkout API" merges')
    expect(item.rebasePrompt).toBe(
      'Heads-up: "Checkout API", another chat working on branch zumibot/two, also changes 2 files: src/a.ts, src/b.ts. "Checkout API" should merge first. Don\'t rebase yet; keep going, and avoid further edits to these files where you can. When I tell you it has merged, rebase this branch onto zumibot/two and resolve the conflicts.'
    )
    expect(item.rebaseDisabled).toBe(false)
    expect(item.pauseSelf.disabled).toBe(false)
    expect(item.pauseOther).toMatchObject({ label: 'Pause Checkout API', disabled: true, title: 'Not running' })
  })

  it('uses viewer-relative wording when this chat merges first while naming this chat by title in the heads-up and tooltip', () => {
    const c1 = chat('c1', { title: 'Login refactor' })
    const c2 = chat('c2', { title: 'Session fix' })
    const view = conflictChipView(
      c1,
      [
        conflict({
          branch: 'zumibot/radar-agent-db14ec',
          otherBranch: 'zumibot/radar-agent-4e5045',
          files: ['src/app.ts'],
          count: 1,
          order: {
            first: 'c1',
            then: 'c2',
            firstBranch: 'zumibot/radar-agent-db14ec',
            thenBranch: 'zumibot/radar-agent-4e5045',
            reason: 'fewer changed files (1 vs 3)'
          }
        })
      ],
      [c1, c2],
      agents,
      false
    )!

    expect(view.label).toBe('Conflict: 1 file with Session fix')
    expect(view.shortLabel).toBe('1 file')
    expect(view.title).toBe('Conflict: 1 file with Session fix\nSession fix: src/app.ts\nClick for merge order or to pause a chat')
    const item = view.items[0]!
    expect(item.countLabel).toBe('1 overlapping file')
    expect(item.mergeSuggestion).toBe('Merge this chat first, then have Session fix rebase on it')
    expect(item.mergeBranches).toBe('Branches: zumibot/radar-agent-db14ec, then zumibot/radar-agent-4e5045')
    expect(item.rebaseButtonLabel).toBe('Send heads-up to Session fix')
    expect(item.rebaseButtonTitle).toBe('Sends a message now: tells it which files overlap and to rebase after "Login refactor" merges')
    expect(item.rebasePrompt).toBe(
      'Heads-up: "Login refactor", another chat working on branch zumibot/radar-agent-db14ec, also changes 1 file: src/app.ts. "Login refactor" should merge first. Don\'t rebase yet; keep going, and avoid further edits to these files where you can. When I tell you it has merged, rebase this branch onto zumibot/radar-agent-db14ec and resolve the conflicts.'
    )
    expect(item.rebasePrompt).not.toContain('this chat')
    expect(item.rebaseTargetId).toBe('c2')
  })

  it('omits detached side(s) in mergeBranches and falls back to branch then id when other chat is missing', () => {
    const c1 = chat('c1', { title: 'Login refactor' })
    const c2 = chat('c2', { title: 'Session fix' })

    const onlyFirst = conflictChipView(
      c1,
      [
        conflict({
          otherBranch: null,
          order: { first: 'c1', then: 'c2', firstBranch: 'zumibot/one', thenBranch: null, reason: 'r' }
        })
      ],
      [c1, c2],
      agents,
      false
    )!
    expect(onlyFirst.items[0]!.mergeBranches).toBe('Branch: zumibot/one')

    const onlySecond = conflictChipView(
      c1,
      [
        conflict({
          branch: null,
          order: { first: 'c1', then: 'c2', firstBranch: null, thenBranch: 'zumibot/two', reason: 'r' }
        })
      ],
      [c1, c2],
      agents,
      false
    )!
    expect(onlySecond.items[0]!.mergeBranches).toBe('Branch: zumibot/two')
    expect(onlySecond.items[0]!.rebasePrompt).toContain('Heads-up: "Login refactor", another chat, also changes 2 files:')
    expect(onlySecond.items[0]!.rebasePrompt).toContain('rebase this branch onto it and resolve the conflicts.')

    const neither = conflictChipView(
      c1,
      [
        conflict({
          branch: null,
          otherBranch: null,
          order: { first: 'c1', then: 'c2', firstBranch: null, thenBranch: null, reason: 'r' }
        })
      ],
      [c1, c2],
      agents,
      false
    )!
    expect(neither.items[0]!.mergeBranches).toBeNull()

    const missingWithBranch = conflictChipView(c1, [conflict({ otherBranch: 'zumibot/two' })], [c1], agents, false)!
    expect(missingWithBranch.items[0]!.otherTitle).toBe('zumibot/two')
    expect(missingWithBranch.items[0]!.mergeSuggestion).toBe('Merge zumibot/two first, then have this chat rebase on it')

    const missingWithoutBranch = conflictChipView(
      c1,
      [conflict({ otherBranch: null, order: { first: 'c2', then: 'c1', firstBranch: null, thenBranch: 'zumibot/one', reason: 'r' } })],
      [c1],
      agents,
      false
    )!
    expect(missingWithoutBranch.items[0]!.otherTitle).toBe('c2')
    expect(missingWithoutBranch.items[0]!.mergeSuggestion).toBe('Merge c2 first, then have this chat rebase on it')
  })

  it('reports exact countLabel, file rows, and overflow without leaking the heads-up 10-name cap into the popover', () => {
    const c1 = chat('c1', { title: 'Login refactor' })
    const c2 = chat('c2', { title: 'Session fix' })

    const check = (filesCount: number, totalCount: number, expectedLabel: string, expectedMore: number): void => {
      const files = makeFiles(filesCount)
      const view = conflictChipView(c1, [conflict({ files, count: totalCount })], [c1, c2], agents, false)!
      const item = view.items[0]!
      expect(item.countLabel).toBe(expectedLabel)
      expect(item.files).toHaveLength(filesCount)
      expect(item.more).toBe(expectedMore)
      const headsUpMatch = item.rebasePrompt.match(/also changes (\d+) files?:/)
      expect(Number(headsUpMatch?.[1])).toBe(totalCount)
      expect(Number(item.countLabel.split(' ')[0])).toBe(totalCount)
    }

    check(1, 1, '1 overlapping file', 0)
    check(3, 3, '3 overlapping files', 0)
    check(10, 10, '10 overlapping files', 0)
    check(11, 11, '11 overlapping files', 0)
    check(12, 12, '12 overlapping files', 0)
    check(50, 50, '50 overlapping files', 0)
    check(50, 51, '51 overlapping files', 1)
    check(50, 60, '60 overlapping files', 10)
  })

  it('summarizes multiple conflicting chats, giving each item its own count matching its heads-up, and reports overflow count in tooltip', () => {
    const c1 = chat('c1', { title: 'One' })
    const c2 = chat('c2', { title: 'Two' })
    const c3 = chat('c3', { title: 'Three' })
    const view = conflictChipView(
      c1,
      [
        conflict({ otherChatId: 'c2', files: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'], count: 7 }),
        conflict({
          otherChatId: 'c3',
          files: ['a.ts'],
          count: 1,
          order: { first: 'c1', then: 'c3', firstBranch: 'zumibot/one', thenBranch: 'zumibot/three', reason: 'r' }
        })
      ],
      [c1, c2, c3],
      agents,
      false
    )!

    expect(view.label).toBe('Conflict: 7 files with 2 chats')
    expect(view.shortLabel).toBe('7 files')
    expect(view.title).toContain('Conflict: 7 files with 2 chats')
    expect(view.title).toContain('Two: a.ts, b.ts, c.ts, d.ts, e.ts, +2 more')
    expect(view.title).toContain('Three: a.ts')
    expect(view.items[0]!.countLabel).toBe('7 overlapping files')
    expect(view.items[0]!.rebasePrompt).toContain('also changes 7 files:')
    expect(view.items[0]!.more).toBe(1)
    expect(view.items[1]!.countLabel).toBe('1 overlapping file')
    expect(view.items[1]!.rebasePrompt).toContain('also changes 1 file: a.ts.')
    expect(view.items[1]!.more).toBe(0)
  })

  it('disables rebase action when offline', () => {
    const c1 = chat('c1', { title: 'One', inFlight: true })
    const c2 = chat('c2', { title: 'Two', inFlight: true })
    const view = conflictChipView(c1, [conflict()], [c1, c2], agents, true)!
    expect(view.items[0]!.rebaseDisabled).toBe(true)
    expect(view.items[0]!.rebaseDisabledReason).toBe('Not connected')
    expect(view.items[0]!.rebaseButtonTitle).toBe('Not connected')
    expect(view.items[0]!.pauseSelf.disabled).toBe(true)
    expect(view.items[0]!.pauseOther.disabled).toBe(true)
  })
})
