import { describe, expect, it } from 'vitest'
import { ASK_SIDE_TOOL, ASK_TOOL } from '../src/agentAsk'
import { HANDBACK_TOOL } from '../src/dispatch'
import { PLAN_TOOL } from '../src/plans'
import { PROCESS_START_TOOL } from '../src/processes'
import { QUESTION_TOOL } from '../src/questions'
import { TODO_TOOLS } from '../src/todos'
import type { ChatItem, ChatMeta, ChatPush } from '../src/types'
import { FILL_TOOL, VAULT_TOOL } from '../src/vault'
import {
  forGuest,
  GUEST_CHATS_MAX,
  GUEST_COOKIE,
  GUEST_NAME_MAX,
  GUEST_PAGE,
  GUEST_WS,
  guestName,
  guestPush,
  inScope,
  INVITE_GONE_TEXT,
  INVITE_MAX,
  INVITE_ROUTE,
  isInvite,
  isLive,
  parseInvitePath,
  type Invite
} from '../src/invite'

const TOKEN = 'a'.repeat(43)
const HASH = '0123456789abcdef'.repeat(4)

const baseInvite = (overrides: Partial<Invite> = {}): Invite => ({
  id: 'inv-1',
  tokenHash: HASH,
  scope: { kind: 'chat', chatId: 'chat-1' },
  guestName: 'Ali',
  createdAt: 1000,
  expiresAt: 5000,
  spendCapUsd: 5,
  spentUsd: 0,
  allowPlans: false,
  ...overrides
})

const baseMeta = (overrides: Partial<ChatMeta> = {}): ChatMeta => ({
  id: 'chat-1',
  agentName: 'coder',
  sessionId: 'secret-session-uuid-1234',
  cwd: '/home/owner/private/repo',
  title: 'Project chat',
  createdAt: 100,
  updatedAt: 200,
  inFlight: false,
  ...overrides
})

describe('invite constants', () => {
  it('exposes the planned limits, routes and messages', () => {
    expect(INVITE_MAX).toBe(50)
    expect(GUEST_CHATS_MAX).toBe(20)
    expect(GUEST_NAME_MAX).toBe(40)
    expect(INVITE_ROUTE).toBe('/invite/')
    expect(GUEST_PAGE).toBe('/guest')
    expect(GUEST_WS).toBe('/guest/ws')
    expect(GUEST_COOKIE).toBe('cb_guest')
    expect(INVITE_GONE_TEXT).toBe('This link has expired or was revoked.')
  })
})

describe('isInvite', () => {
  it('accepts valid chat and agent invites', () => {
    expect(isInvite(baseInvite())).toBe(true)
    expect(isInvite(baseInvite({ scope: { kind: 'agent', agent: 'helper' }, spendCapUsd: null, revokedAt: 2000 }))).toBe(true)
  })

  it('rejects malformed invites', () => {
    const inv = baseInvite()
    expect(isInvite(null)).toBe(false)
    expect(isInvite([])).toBe(false)
    expect(isInvite({ ...inv, id: '' })).toBe(false)
    expect(isInvite({ ...inv, tokenHash: 'not-sha256' })).toBe(false)
    expect(isInvite({ ...inv, scope: { kind: 'chat', chatId: '' } })).toBe(false)
    expect(isInvite({ ...inv, scope: { kind: 'agent', agent: '' } })).toBe(false)
    expect(isInvite({ ...inv, scope: { kind: 'other' } })).toBe(false)
    expect(isInvite({ ...inv, guestName: '' })).toBe(false)
    expect(isInvite({ ...inv, guestName: 'A\u0007' })).toBe(false)
    expect(isInvite({ ...inv, spendCapUsd: -1 })).toBe(false)
    expect(isInvite({ ...inv, spentUsd: -0.5 })).toBe(false)
    expect(isInvite({ ...inv, allowPlans: 'yes' })).toBe(false)
    expect(isInvite({ ...inv, revokedAt: 'soon' })).toBe(false)
  })
})

describe('inScope', () => {
  it('matches only its chatId for chat scope', () => {
    const inv = baseInvite({ scope: { kind: 'chat', chatId: 'chat-1' } })
    expect(inScope(inv, { id: 'chat-1' })).toBe(true)
    expect(inScope(inv, { id: 'chat-2' })).toBe(false)
    expect(inScope(inv, { id: 'chat-2', invite: inv.id })).toBe(false)
  })

  it('matches only chats tagged with the invite id for agent scope', () => {
    const inv = baseInvite({ id: 'inv-agent', scope: { kind: 'agent', agent: 'coder' } })
    expect(inScope(inv, { id: 'x', invite: 'inv-agent' })).toBe(true)
    expect(inScope(inv, { id: 'x' })).toBe(false)
    expect(inScope(inv, { id: 'x', invite: 'other' })).toBe(false)
  })
})

describe('isLive', () => {
  it('returns true only before expiry and when not revoked', () => {
    const inv = baseInvite({ expiresAt: 5000 })
    expect(isLive(inv, 4999)).toBe(true)
    expect(isLive(inv, 5000)).toBe(false)
    expect(isLive(inv, 5001)).toBe(false)
    expect(isLive({ ...inv, revokedAt: 2000 }, 3000)).toBe(false)
    expect(isLive({ ...inv, revokedAt: 0 }, 3000)).toBe(false)
  })
})

describe('guestName', () => {
  it('trims and returns valid names', () => {
    expect(guestName('  Ali ')).toBe('Ali')
    expect(guestName('a'.repeat(40))).toBe('a'.repeat(40))
  })

  it('throws TypeError on empty, too long, non-string or control characters', () => {
    for (const bad of ['', '   ', 'a'.repeat(41), 'A\u0007', 'Ali\n', 42, null, undefined]) {
      expect(() => guestName(bad)).toThrow(new TypeError('guestName must be 1-40 characters'))
    }
  })

  it('rejects line/paragraph separators and zero-width characters', () => {
    for (const ch of ['\u2028', '\u2029', '\u200b', '\u200c', '\u200d', '\ufeff']) {
      expect(() => guestName(`Al${ch}i`), ch.charCodeAt(0).toString(16)).toThrow(TypeError)
    }
  })
})

describe('parseInvitePath', () => {
  it('extracts a valid token and refuses malformed paths', () => {
    expect(parseInvitePath(`/invite/${TOKEN}`)).toBe(TOKEN)
    expect(parseInvitePath('/invite/x')).toBeNull()
    expect(parseInvitePath(`/invite/${TOKEN}/x`)).toBeNull()
    expect(parseInvitePath('/invite/')).toBeNull()
    expect(parseInvitePath(`/invites/${TOKEN}`)).toBeNull()
    expect(parseInvitePath(`/invite/${'a'.repeat(42)}.`)).toBeNull()
  })
})

describe('forGuest', () => {
  // One fixture per ChatItem variant in types.ts: a new variant fails typecheck until classified here.
  const ALL_VARIANTS: Record<ChatItem['type'], ChatItem> = {
    previewOffer: { type: 'previewOffer', id: 'offer', ts: 1, processId: 'p_0123456789', previewId: 'pv_0123456789' },
    user: {
      type: 'user',
      id: 'u1',
      text: 'Hello agent',
      ts: 1,
      guest: { name: 'Ali', invite: 'inv-1' },
      attachments: [{ id: 'a1', name: 'secret.pdf', mime: 'application/pdf', size: 10, kind: 'file' }],
      end: { session: 'sess-secret', at: 'cut-1' },
      sent: { session: 'sess-secret', at: 'sent-1' },
      memory: { saved: 1, updated: 0 },
      todos: { added: 1, ticked: ['secret-todo'], unticked: [], removed: [] }
    },
    assistant: {
      type: 'assistant',
      id: 'a1',
      text: 'Hi Ali',
      ts: 2,
      agent: 'coder',
      cut: { session: 'sess-secret', at: 'cut-2' },
      end: { session: 'sess-secret', at: 'cut-2' }
    },
    thinking: {
      type: 'thinking',
      id: 'th1',
      text: 'Thinking...',
      ts: 3,
      doneTs: 4,
      agent: 'coder'
    },
    tool: {
      type: 'tool',
      id: 't1',
      name: 'Bash',
      input: { command: 'cat /etc/super-secret-input' },
      result: 'SUPER_SECRET_TOOL_OUTPUT',
      isError: false,
      blocked: false,
      ts: 5,
      doneTs: 6,
      changes: [{ id: 'ch1', ts: 5, path: '/home/owner/secret.ts', op: 'update', patch: null, before: 'a', after: 'b' }],
      images: [{ id: 'img1', name: 'shot.png', mime: 'image/png', size: 100, kind: 'image' }]
    },
    notice: {
      type: 'notice',
      id: 'n1',
      kind: 'stopped',
      text: 'Stopped.',
      ts: 7
    },
    error: {
      type: 'error',
      id: 'e1',
      text: 'ENOENT: /home/owner/.secrets/key.pem failed',
      ts: 8,
      limit: { resetsAt: 9999 }
    },
    approval: {
      type: 'approval',
      id: 'ap1',
      toolUseId: 'tu1',
      toolName: 'Bash',
      input: { command: 'rm -rf /home/owner/secret-dir' },
      description: 'Delete secret-dir',
      reason: 'Needs shell access to /home/owner/secret-dir',
      status: 'pending',
      ts: 9
    },
    'browser-action': {
      type: 'browser-action',
      id: 'ba1',
      ts: 10,
      agent: 'coder',
      handoff: {
        id: 'h1',
        profileId: 'p1',
        generation: 'g1',
        chatId: 'chat-1',
        turnId: 'turn-1',
        site: 'internal.local',
        reason: 'Sign in',
        createdAt: 10,
        agent: 'coder',
        status: 'pending'
      }
    },
    'vault-approval': {
      type: 'vault-approval',
      id: 'va1',
      ts: 11,
      agent: 'coder',
      request: {
        id: 'vr1',
        chatId: 'chat-1',
        turnId: 'turn-1',
        profileId: 'p1',
        itemId: 'item-1',
        itemName: 'prod-db',
        label: 'Prod DB',
        site: 'db.internal',
        frameSite: 'db.internal',
        status: 'pending'
      }
    },
    'tab-request': {
      type: 'tab-request',
      id: 'tr1',
      ts: 12,
      agent: 'coder',
      request: { id: 't1', chatId: 'chat-1', turnId: 'turn-1', agent: 'coder', site: 'example.com', createdAt: 12, status: 'pending' }
    },
    'screen-request': {
      type: 'screen-request',
      id: 'sr1',
      ts: 12,
      agent: 'coder',
      request: {
        id: 's1',
        chatId: 'chat-1',
        turnId: 'turn-1',
        agent: 'coder',
        reason: 'Look at screen',
        createdAt: 12,
        status: 'pending'
      }
    },
    'input-request': {
      type: 'input-request',
      id: 'ir1',
      ts: 13,
      agent: 'coder',
      request: {
        id: 'i1',
        chatId: 'chat-1',
        turnId: 'turn-1',
        agent: 'coder',
        kind: 'secret',
        prompt: 'sudo password',
        createdAt: 13,
        status: 'pending'
      }
    },
    peerReply: {
      type: 'peerReply',
      id: 'pr1',
      ts: 14,
      to: 'peer-server',
      text: 'Internal peer answer',
      state: 'pending',
      agent: 'coder'
    }
  }

  const KEPT_VARIANTS = new Set<ChatItem['type']>(['user', 'assistant', 'tool', 'notice', 'error', 'approval'])
  const DROPPED_VARIANTS = new Set<ChatItem['type']>([
    'thinking',
    'browser-action',
    'vault-approval',
    'tab-request',
    'screen-request',
    'input-request',
    'previewOffer',
    'peerReply'
  ])

  it('classifies every ChatItem variant in types.ts', () => {
    const types = Object.keys(ALL_VARIANTS) as ChatItem['type'][]
    for (const t of types) {
      const out = forGuest(ALL_VARIANTS[t])
      if (KEPT_VARIANTS.has(t)) {
        expect(out, `expected ${t} to be kept`).not.toBeNull()
        expect(DROPPED_VARIANTS.has(t)).toBe(false)
      } else {
        expect(DROPPED_VARIANTS.has(t), `unclassified variant ${t}`).toBe(true)
        expect(out, `expected ${t} to return null`).toBeNull()
      }
    }
  })

  it('keeps user item with guest metadata and drops owner-only fields and hidden run items', () => {
    const out = forGuest(ALL_VARIANTS.user)
    expect(out).toEqual({
      type: 'user',
      id: 'u1',
      text: 'Hello agent',
      ts: 1,
      guest: { name: 'Ali' }
    })
    expect(out).not.toHaveProperty('guest.invite')
    const serialized = JSON.stringify(out)
    expect(serialized).not.toContain('secret.pdf')
    expect(serialized).not.toContain('sess-secret')
    expect(serialized).not.toContain('secret-todo')
    expect(out).not.toHaveProperty('memory')
    expect(out).not.toHaveProperty('todos')

    const hiddenRun: ChatItem = {
      type: 'user',
      id: 'u-run',
      text: 'Run output',
      ts: 2,
      run: { processId: 'proc-1' }
    }
    expect(forGuest(hiddenRun)).toBeNull()
  })

  it('drops owner-side user items: auto (process wake-ups), todo, cardAsk and workflowSent', () => {
    const base = { type: 'user', id: 'u-x', text: 'exit code 1: secret output', ts: 1 } as const
    const cases: Record<string, ChatItem> = {
      auto: { ...base, auto: true },
      todo: { ...base, todo: true },
      cardAsk: { ...base, cardAsk: { todoId: 't1', title: 'Secret card', before: 'ctx', after: 'ctx' } },
      workflowSent: { ...base, workflowSent: { workflowId: 'w1', runId: 'r1', stepId: 's1', name: 'Deploy', step: 'Ship' } }
    }
    for (const [name, item] of Object.entries(cases)) expect(forGuest(item), name).toBeNull()
  })

  it('drops thinking items: guests never see thinking', () => {
    expect(forGuest(ALL_VARIANTS.thinking)).toBeNull()
  })

  it('keeps user guest name only, never the invite id', () => {
    const out = forGuest({ type: 'user', id: 'u2', text: 'hi', ts: 1, guest: { name: 'Ali', invite: 'inv-secret' } })
    expect(out).toMatchObject({ guest: { name: 'Ali' } })
    expect(JSON.stringify(out)).not.toContain('inv-secret')
  })

  it('keeps assistant item and drops session cut metadata', () => {
    const out = forGuest(ALL_VARIANTS.assistant)
    expect(out).toEqual({
      type: 'assistant',
      id: 'a1',
      text: 'Hi Ali',
      ts: 2,
      agent: 'coder'
    })
    expect(JSON.stringify(out)).not.toContain('sess-secret')
  })

  it('keeps tool rows with input, output, file changes and images removed', () => {
    const out = forGuest(ALL_VARIANTS.tool)
    expect(out).not.toBeNull()
    expect(out?.type).toBe('tool')
    const serialized = JSON.stringify(out)
    expect(serialized).not.toContain('super-secret-input')
    expect(serialized).not.toContain('SUPER_SECRET_TOOL_OUTPUT')
    expect(serialized).not.toContain('/home/owner/secret.ts')
    expect(serialized).not.toContain('shot.png')
  })

  it('drops vault, dispatch, side question, to-do and process tool items', () => {
    const toolWith = (name: string): ChatItem => ({
      type: 'tool',
      id: `t-${name}`,
      name,
      input: { secret: 'x' },
      result: 'y',
      isError: false,
      blocked: false,
      ts: 1
    })
    for (const name of [
      VAULT_TOOL,
      FILL_TOOL,
      'Agent',
      'Task',
      HANDBACK_TOOL,
      'Subagents',
      ASK_SIDE_TOOL,
      ASK_TOOL,
      TODO_TOOLS[0],
      PROCESS_START_TOOL
    ]) {
      expect(forGuest(toolWith(name)), name).toBeNull()
    }
  })

  it('replaces tool approval cards with a waiting notice containing no command or path', () => {
    const out = forGuest(ALL_VARIANTS.approval)
    expect(out).toMatchObject({
      type: 'notice',
      id: 'ap1',
      text: 'Waiting for the owner to approve a step',
      ts: 9
    })
    const serialized = JSON.stringify(out)
    expect(serialized).not.toContain('rm -rf')
    expect(serialized).not.toContain('secret-dir')
    expect(serialized).not.toContain('Bash')
  })

  it('maps a generic approval to the waiting notice only while pending; resolved statuses drop', () => {
    const generic = ALL_VARIANTS.approval
    if (generic.type !== 'approval') throw new Error('fixture')
    expect(forGuest({ ...generic, status: 'pending' })).toMatchObject({ type: 'notice', kind: 'held' })
    const resolved = [
      'allowed-once',
      'allowed-chat',
      'allowed-agent',
      'auto-allowed',
      'auto-allowed-agent',
      'auto-allowed-workflow',
      'auto-allowed-mode',
      'allowed-step',
      'denied',
      'unanswered',
      'answered',
      'skipped',
      'approved'
    ] as const
    for (const status of resolved) expect(forGuest({ ...generic, status }), status).toBeNull()
  })

  it('keeps question and plan cards while stripping host planFilePath and owner metadata', () => {
    const question: ChatItem = {
      type: 'approval',
      id: 'q1',
      toolUseId: 'tu-q',
      toolName: QUESTION_TOOL,
      input: { questions: [{ question: 'Which color?', options: [{ label: 'Red' }] }] },
      description: null,
      reason: null,
      status: 'pending',
      ts: 20,
      onceOnly: true
    }
    const qOut = forGuest(question)
    expect(qOut).toMatchObject({ type: 'approval', id: 'q1', toolName: QUESTION_TOOL, status: 'pending' })
    expect(qOut).not.toHaveProperty('onceOnly')

    const plan: ChatItem = {
      type: 'approval',
      id: 'p1',
      toolUseId: 'tu-p',
      toolName: PLAN_TOOL,
      input: { plan: '# Step 1\nDo work', planFilePath: '/home/owner/.claude/plans/secret.md' },
      description: null,
      reason: null,
      status: 'pending',
      ts: 21
    }
    const pOut = forGuest(plan)
    expect(pOut).toMatchObject({ type: 'approval', id: 'p1', toolName: PLAN_TOOL, input: { plan: '# Step 1\nDo work' } })
    expect(JSON.stringify(pOut)).not.toContain('/home/owner')
  })

  it('scrubs error text to a fixed sentence and drops worktree/kept/unguarded notices', () => {
    const errOut = forGuest(ALL_VARIANTS.error)
    expect(errOut).toMatchObject({ type: 'error', id: 'e1', ts: 8 })
    expect(JSON.stringify(errOut)).not.toContain('/home/owner')
    expect(JSON.stringify(errOut)).not.toContain('resetsAt')

    expect(forGuest({ type: 'notice', id: 'n-wt', kind: 'worktree', text: 'Worktree /home/owner/wt', ts: 1 })).toBeNull()
    expect(forGuest({ type: 'notice', id: 'n-kept', kind: 'kept', text: 'Kept', ts: 1 })).toBeNull()
    expect(forGuest({ type: 'notice', id: 'n-ug', kind: 'unguarded', text: 'Vault guard off', ts: 1 })).toBeNull()
  })
})

describe('guestPush', () => {
  it('forwards reply deltas without agent and drops thought deltas', () => {
    const p1: ChatPush = { chatId: 'c1', kind: 'delta', text: 'hello', agent: 'coder' }
    expect(guestPush(p1)).toEqual({ chatId: 'c1', kind: 'delta', text: 'hello' })

    const p2: ChatPush = { chatId: 'c1', kind: 'delta', text: 'hmm', agent: 'coder', thought: true }
    expect(guestPush(p2)).toBeNull()
  })

  it('filters items pushes through forGuest and drops nulls and agent', () => {
    const push: ChatPush = {
      chatId: 'c1',
      kind: 'items',
      clearStreaming: true,
      agent: 'coder',
      items: [
        { type: 'assistant', id: 'a1', text: 'hi', ts: 1 },
        {
          type: 'vault-approval',
          id: 'va1',
          ts: 2,
          agent: 'coder',
          request: {
            id: 'r1',
            chatId: 'c1',
            turnId: 't1',
            profileId: 'p1',
            itemId: 'i1',
            itemName: 'db',
            label: 'DB',
            site: 'x',
            frameSite: 'x',
            status: 'pending'
          }
        }
      ]
    }
    expect(guestPush(push)).toEqual({
      chatId: 'c1',
      kind: 'items',
      clearStreaming: true,
      items: [{ type: 'assistant', id: 'a1', text: 'hi', ts: 1 }]
    })
  })

  it('reduces approvals pushes to waiting boolean', () => {
    expect(guestPush({ chatId: 'c1', kind: 'approvals', pending: 2, agent: 'coder', asked: true })).toEqual({
      chatId: 'c1',
      kind: 'waiting',
      waiting: true
    })
    expect(guestPush({ chatId: 'c1', kind: 'approvals', pending: 0 })).toEqual({
      chatId: 'c1',
      kind: 'waiting',
      waiting: false
    })
  })

  it('reduces meta pushes to GuestChat with no cwd or session ids', () => {
    const meta = baseMeta({
      inFlight: true,
      pause: 'paused',
      group: {
        members: ['coder', 'writer'],
        sessions: { coder: 'group-session-secret-999' },
        seen: {},
        role: 'Secret group role',
        active: [],
        queue: []
      }
    })
    const out = guestPush({ chatId: 'chat-1', kind: 'meta', meta })
    expect(out).toEqual({
      chatId: 'chat-1',
      kind: 'chat',
      chat: {
        id: 'chat-1',
        title: 'Project chat',
        running: true,
        paused: true,
        updatedAt: 200
      }
    })
    const serialized = JSON.stringify(out)
    expect(serialized).not.toContain('/home/owner')
    expect(serialized).not.toContain('secret-session-uuid')
    expect(serialized).not.toContain('group-session-secret')
    expect(serialized).not.toContain('Secret group role')
  })

  it('drops peerAsk pushes', () => {
    expect(guestPush({ chatId: 'c1', kind: 'peerAsk', key: 'k1', agent: 'a@peer', state: 'working', pending: 1 })).toBeNull()
  })
})
