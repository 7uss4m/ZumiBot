import { describe, expect, it } from 'vitest'
import type { AutoskillSuggestion } from '@zumibot/shared/autoskill'
import { pruneAutoskill, AUTOSKILL_DEDUPE_MS, autoskillName } from '@zumibot/shared/autoskill'
import { leadingCommand } from '@zumibot/shared/commands'
import type { AgentSummary } from '@zumibot/shared/types'
import { autoskillKinds, autoskillText } from '../src/state/autoskill'
import { MAKE_REPEATABLE } from '../src/state/makeRepeatable'
import { waitingEntries } from '../src/state/inbox'
import { buildReport } from '../src/state/fleet'

const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...o
})
const offer = (o: Partial<AutoskillSuggestion> = {}): AutoskillSuggestion => ({
  id: 's1',
  name: 'pr-test-slack',
  summary: 'Checks a PR, runs the tests and posts to Slack.',
  steps: ['Check the PR', 'Run the tests'],
  kind: 'command',
  agent: 'coder',
  chatIds: ['a', 'b', 'c'],
  examples: ['check PR 1, then run tests'],
  createdAt: 5,
  status: 'pending',
  ...o
})

describe('autoskillKinds', () => {
  it('puts the model pick first and needs the agent for a command', () => {
    expect(autoskillKinds(offer(), [agent('coder')])).toEqual(['command', 'skill'])
    expect(autoskillKinds(offer({ kind: 'skill' }), [agent('coder')])).toEqual(['skill', 'command'])
    expect(autoskillKinds(offer(), [])).toEqual(['skill'])
    expect(autoskillKinds(offer(), [agent('coder', { provider: 'codex' })])).toEqual(['command'])
    expect(autoskillKinds(offer({ agent: null, kind: 'skill' }), [])).toEqual(['skill'])
  })
})

describe('autoskillText', () => {
  it('names the chats still here and leads with the command', () => {
    const text = autoskillText(offer(), 'skill', [{ id: 'a' }, { id: 'c' }])!
    expect(leadingCommand(text)?.name).toBe(MAKE_REPEATABLE)
    expect(text).toContain('skill /chat/a /chat/c\n')
    expect(text).not.toContain('/chat/b')
    expect(text).toContain('pr-test-slack: Checks a PR')
  })
  it('sends nothing when every chat is gone', () => {
    expect(autoskillText(offer(), 'skill', [])).toBeNull()
  })
})

describe('inbox', () => {
  it('a pending offer waits; a decided one does not', () => {
    const e = waitingEntries({
      chats: [],
      pendingByChat: {},
      itemsOf: () => undefined,
      approvals: [],
      autoskill: [offer(), offer({ id: 's2', status: 'dismissed' })]
    })
    expect(e.map((x) => x.key)).toEqual(['autoskill:s1'])
  })
  it('an offer never leaves this server in the fleet report', () => {
    const entries = waitingEntries({ chats: [], pendingByChat: {}, itemsOf: () => undefined, approvals: [], autoskill: [offer()] })
    const r = buildReport({ entries, chats: [], agents: [], unread: false, running: false, newMessages: false })
    expect(JSON.stringify(r)).not.toContain('pr-test-slack')
  })
})

describe('shared', () => {
  it('names are lowercase-hyphenated', () => {
    expect(autoskillName('PR Test_Slack')).toBe('pr-test-slack')
    expect(autoskillName('é!')).toBeNull()
  })
  it('prune drops decided entries past the dedupe window, keeps pending', () => {
    const f = pruneAutoskill(
      {
        v: 1,
        scannedAt: null,
        suggestions: [offer({ createdAt: 0 }), offer({ id: 'old', status: 'dismissed', decidedAt: 0 })]
      },
      AUTOSKILL_DEDUPE_MS + 1
    )
    expect(f.suggestions.map((s) => s.id)).toEqual(['s1'])
  })
})
