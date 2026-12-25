import { describe, expect, it } from 'vitest'
import { TODO_DESC_MAX } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import {
  NIGHT_SHIFT_DEFAULT_PRIORITY,
  TITLE_SOFT_MAX,
  buildCreateInput,
  canQueueNightShift,
  createdToastMessage,
  defaultAssignee,
  deriveCardNotes,
  deriveCardTitle,
  isQueuedForNightShift,
  prefillSendToBoard
} from '../src/state/sendToBoard'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  name,
  description: '',
  color: 'blue',
  icon: null,
  builtIn: false,
  filePath: `/agents/${name}.md`,
  error: null,
  ...extra
})

const chat = (over: Partial<ChatMeta> = {}): Pick<ChatMeta, 'cwd' | 'worktree' | 'agentName' | 'group'> => ({
  cwd: '/repo',
  agentName: 'Builder',
  ...over
})

describe('deriveCardTitle', () => {
  it('picks the first non-empty line and strips leading markdown prefixes', () => {
    expect(deriveCardTitle('\n\n## Fix race condition\nDetails below')).toBe('Fix race condition')
    expect(deriveCardTitle('- [ ] Add retry logic\nMore context')).toBe('Add retry logic')
    expect(deriveCardTitle('> 1. Refactor auth middleware')).toBe('Refactor auth middleware')
  })

  it('truncates long lines cleanly on a word boundary with an ellipsis', () => {
    const long = `Investigate ${'very '.repeat(35)}slow query`
    const title = deriveCardTitle(long)
    expect([...title].length).toBeLessThanOrEqual(TITLE_SOFT_MAX)
    expect(title.endsWith('…')).toBe(true)
  })

  it('returns empty for blank input', () => {
    expect(deriveCardTitle('   \n\t\n  ')).toBe('')
  })
})

describe('deriveCardNotes', () => {
  it('omits notes when the entire message fits cleanly in the title', () => {
    expect(deriveCardNotes('Fix the login bug')).toBe('')
    expect(deriveCardNotes('- Fix the login bug')).toBe('')
  })

  it('keeps full text as notes when the message is multi-line or longer than the soft title cap', () => {
    const multi = 'Fix login\n\nCheck token refresh and cookies.'
    expect(deriveCardNotes(multi)).toBe(multi)
    const long = 'a '.repeat(80).trim()
    expect(deriveCardNotes(long)).toBe(long)
  })

  it('prefers selectedText over messageText and caps at TODO_DESC_MAX', () => {
    expect(deriveCardNotes('Line 1\nLine 2\nLine 3', 'Just this phrase')).toBe('')
    expect(deriveCardNotes('Full message', 'Selected line 1\nSelected line 2')).toBe('Selected line 1\nSelected line 2')
    const huge = 'x'.repeat(TODO_DESC_MAX + 500)
    expect(deriveCardNotes(huge).length).toBe(TODO_DESC_MAX)
  })
})

describe('defaultAssignee & prefillSendToBoard', () => {
  const agents: AgentSummary[] = [
    agent('Builder'),
    agent('Reviewer'),
    agent(ZUMI_BOT_NAME),
    agent('Broken', { error: 'bad yaml' }),
    agent('Remote', { provider: 'ag-ui' })
  ]

  it('prefers itemAgent when givable, else the single chat agent, else null', () => {
    expect(defaultAssignee(chat({ agentName: 'Builder' }), 'Reviewer', agents)).toBe('Reviewer')
    expect(defaultAssignee(chat({ agentName: 'Builder' }), null, agents)).toBe('Builder')
    expect(defaultAssignee(chat({ agentName: ZUMI_BOT_NAME }), null, agents)).toBeNull()
    expect(defaultAssignee(chat({ agentName: 'Broken' }), null, agents)).toBeNull()
    expect(defaultAssignee(chat({ agentName: 'Remote' }), null, agents)).toBeNull()
    expect(defaultAssignee(chat({ group: { members: ['Builder', 'Reviewer'] } }), null, agents)).toBeNull()
    expect(defaultAssignee(chat({ group: { members: ['Builder', 'Reviewer'] } }), 'Reviewer', agents)).toBe('Reviewer')
  })

  it('prefills title, notes, agent and resolves worktree source folder', () => {
    const draft = prefillSendToBoard({
      source: {
        chatId: 'c1',
        itemId: 'm1',
        messageText: '## Ship dark mode\nUpdate tokens and check contrast.',
        itemAgent: 'Builder'
      },
      chat: chat({
        cwd: '/repo-wt',
        worktree: { source: '/repo', branch: 'feat', base: 'abc', createdAt: 1 }
      }),
      agents
    })
    expect(draft).toEqual({
      title: 'Ship dark mode',
      notes: '## Ship dark mode\nUpdate tokens and check contrast.',
      assignee: 'Builder',
      folder: '/repo',
      priority: null
    })
  })
})

describe('canQueueNightShift & buildCreateInput', () => {
  it('requires a non-user agent and non-empty folder for Night Shift', () => {
    expect(canQueueNightShift('Builder', '/repo')).toBe(true)
    expect(canQueueNightShift('Builder', '   ')).toBe(false)
    expect(canQueueNightShift('user', '/repo')).toBe(false)
    expect(canQueueNightShift(null, '/repo')).toBe(false)
  })

  it('sends no folder when none is picked', () => {
    const draft = { title: 'A', notes: '', assignee: null, folder: ' ', priority: null }
    expect(buildCreateInput(draft, 'board', { chatId: 'c1', itemId: 'm1' }).folder).toBeNull()
  })

  it('defaults priority to medium for Night Shift while preserving explicit priority', () => {
    const target = { chatId: 'c1', itemId: 'm1' }
    const base = { title: '  Add tests  ', notes: '  Cover edge cases  ', assignee: 'Builder', folder: '/repo', priority: null }
    expect(buildCreateInput(base, 'nightShift', target)).toEqual({
      text: 'Add tests',
      description: 'Cover edge cases',
      chatId: 'c1',
      itemId: 'm1',
      assignee: 'Builder',
      folder: '/repo',
      priority: NIGHT_SHIFT_DEFAULT_PRIORITY
    })
    expect(buildCreateInput({ ...base, priority: 'urgent' }, 'nightShift', target).priority).toBe('urgent')
    expect(buildCreateInput({ ...base, notes: '   ', assignee: 'user' }, 'board', target)).toEqual({
      text: 'Add tests',
      chatId: 'c1',
      itemId: 'm1',
      assignee: 'user',
      folder: '/repo',
      priority: null
    })
  })

  it('reports Night Shift queuing accurately for both buttons and reflects Night Shift enabled state in the toast', () => {
    expect(isQueuedForNightShift({ assignee: 'Builder', folder: '/repo', priority: 'high' })).toBe(true)
    expect(isQueuedForNightShift({ assignee: 'Builder', folder: '/repo', priority: null })).toBe(false)
    expect(isQueuedForNightShift({ assignee: 'user', folder: '/repo', priority: 'high' })).toBe(false)
    expect(isQueuedForNightShift({ assignee: 'Builder', folder: '', priority: 'high' })).toBe(false)

    expect(createdToastMessage(false, false)).toBe('Added to board')
    expect(createdToastMessage(false, true)).toBe('Added to board')
    expect(createdToastMessage(true, true)).toBe('Queued for Night Shift')
    expect(createdToastMessage(true, null)).toBe('Queued for Night Shift')
    expect(createdToastMessage(true, false)).toBe('Queued · Night Shift is off')
  })
})
