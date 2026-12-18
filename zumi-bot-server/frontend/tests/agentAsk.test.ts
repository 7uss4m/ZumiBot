import { describe, expect, it } from 'vitest'
import { ASK_SIDE_TOOL, ASK_TOOL } from '@zumibot/shared/agentAsk'
import type { SideQuestion } from '@zumibot/shared/btw'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { engineCaps } from '@zumibot/shared/engine'
import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'
import type { PeerOutboundView } from '@zumibot/shared/peers'
import {
  applyPeerAsk,
  askCardState,
  askLive,
  askableAgents,
  askedBarText,
  askedChatOf,
  askedPeerBar,
  liveAskCall,
  peerChatUrl,
  peerLabelOf,
  findSideEntry,
  mentionHandles,
  pendingAsked,
  sideAskCardState,
  userAuthor
} from '../src/state/agentAsk'

const chat = (id: string, agentName: string, extra: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName,
  sessionId: null,
  cwd: '/w',
  title: id,
  createdAt: 0,
  updatedAt: 0,
  inFlight: false,
  ...extra
})
const user = (extra: { from?: string } = {}): Extract<ChatItem, { type: 'user' }> => ({
  type: 'user',
  id: 'u1',
  text: 'hi',
  ts: 1,
  ...extra
})

describe('askedBarText', () => {
  const asked = { by: 'code-writer', from: 'c1', fromTitle: 'Login bug', chain: [] }
  it('names both agents by display name and the chat it started from', () => {
    expect(askedBarText(asked, 'b', true, [])).toEqual({
      lead: 'Conversation between @Code Writer and @B, started from',
      source: 'Login bug'
    })
  })
  it('has no source when that chat is gone', () => {
    expect(askedBarText(asked, 'b', false, [])).toEqual({ lead: 'Conversation between @Code Writer and @B, started from', source: null })
  })
  it('falls back to a plain title for an untitled source', () => {
    expect(askedBarText({ ...asked, fromTitle: '' }, 'b', true, []).source).toBe('New chat')
  })
  it('writes agent handles in the source title as display names', () => {
    expect(askedBarText({ ...asked, fromTitle: 'ask @code-writer' }, 'b', true, [{ name: 'code-writer' }]).source).toBe('ask @Code Writer')
  })
})

describe('askedChatOf', () => {
  const list = [
    chat('x1', 'b', { asked: { by: 'a', from: 'c1', fromTitle: 'T', chain: [] } }),
    chat('x2', 'b', { asked: { by: 'a', from: 'c2', fromTitle: 'T', chain: [] } }),
    chat('x3', 'c', { asked: { by: 'a', from: 'c1', fromTitle: 'T', chain: [] } }),
    chat('plain', 'b')
  ]
  it('finds the chat asked from that source for that agent, whatever the handle looks like', () => {
    expect(askedChatOf(list, 'c1', '@B')?.id).toBe('x1')
    expect(askedChatOf(list, 'c1', 'c')?.id).toBe('x3')
  })
  it('returns null for another source or an agent never asked', () => {
    expect(askedChatOf(list, 'c9', '@b')).toBeNull()
    expect(askedChatOf(list, 'c2', '@c')).toBeNull()
  })
})

describe('userAuthor', () => {
  it('is an agent when another agent asked', () => {
    expect(userAuthor(user({ from: 'a' }))).toEqual({ kind: 'agent', name: 'a' })
  })
  it('is you otherwise', () => {
    expect(userAuthor(user())).toEqual({ kind: 'you' })
  })
})

const askTool = (extra: Partial<Extract<ChatItem, { type: 'tool' }>> = {}): Extract<ChatItem, { type: 'tool' }> => ({
  type: 'tool',
  id: 't1',
  name: ASK_TOOL,
  input: { agent: '@B', message: 'Review this' },
  result: null,
  isError: false,
  blocked: false,
  ts: 1,
  ...extra
})

describe('askCardState', () => {
  const b = chat('x1', 'b', { asked: { by: 'a', from: 'c1', fromTitle: 'T', chain: [] } })
  it('is stopped when there is no result and the source chat is not running', () => {
    expect(askCardState(askTool(), b, { x1: 2 }, false)).toMatchObject({
      status: 'stopped',
      target: 'b',
      message: 'Review this',
      reply: null,
      chatId: 'x1'
    })
  })
  it('is waiting when there is no result and the asked chat has pending cards', () => {
    expect(askCardState(askTool(), b, { x1: 1 }, true).status).toBe('waiting')
  })
  it('is working when there is no result and nothing is pending', () => {
    expect(askCardState(askTool(), b, {}, true).status).toBe('working')
    expect(askCardState(askTool(), null, {}, true)).toMatchObject({ status: 'working', chatId: null })
  })
  it('is failed with the refusal as the reply when the result is an error', () => {
    expect(askCardState(askTool({ result: 'Refused.', isError: true }), null, {}, false)).toMatchObject({
      status: 'failed',
      reply: 'Refused.'
    })
  })
  it('is done with the reply otherwise', () => {
    expect(askCardState(askTool({ result: 'Looks fine.' }), b, {}, false)).toMatchObject({ status: 'done', reply: 'Looks fine.' })
  })
  it('gives an empty message when the input has none', () => {
    expect(askCardState(askTool({ input: { agent: 'b', message: 5 } }), b, {}, true).message).toBe('')
    expect(askCardState(askTool({ input: {} }), b, {}, true).message).toBe('')
  })
})

describe('askLive', () => {
  const ask = askTool()
  it('is live while the source runs and no user message follows the call', () => {
    expect(askLive([user(), ask], 't1', true)).toBe(true)
  })
  it('is not live once a user message follows, even if the source runs again', () => {
    expect(askLive([user(), ask, { ...user(), id: 'u2' }], 't1', true)).toBe(false)
    expect(askCardState(ask, null, {}, askLive([user(), ask, { ...user(), id: 'u2' }], 't1', true)).status).toBe('stopped')
  })
  it('is not live when the source is idle or the call is unknown', () => {
    expect(askLive([user(), ask], 't1', false)).toBe(false)
    expect(askLive([user()], 't1', true)).toBe(false)
  })
})

describe('askableAgents', () => {
  const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
    filePath: `/a/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...extra
  })
  it("leaves out the chat's own agent, Zumi Bot and broken agents, in name order", () => {
    const list = [agent('zed'), agent('me'), agent(ZUMI_BOT_NAME, { builtIn: true }), agent('broken', { error: 'bad' }), agent('amy')]
    expect(askableAgents(list, 'me').map((a) => a.name)).toEqual(['amy', 'zed'])
  })
  it('never lists a remote agent: its chat would carry the message and history off this machine', () => {
    const list = [agent('amy'), agent('rem', { provider: 'ag-ui', remoteHost: 'agents.example.com' }), agent('me')]
    expect(askableAgents(list, 'me').map((a) => a.name)).toEqual(['amy'])
    expect(askableAgents(list, 'me', [], (e) => ({ ...engineCaps(e), remote: false })).map((a) => a.name)).toEqual(['amy', 'rem'])
  })
  it('lists an ACP agent as both asker and target, and offers nothing to an asker without bridges (remote or cap off)', () => {
    const list = [agent('gem', { provider: 'acp' }), agent('rem', { provider: 'ag-ui' }), agent('me'), agent('amy')]
    expect(askableAgents(list, 'me').map((a) => a.name)).toEqual(['amy', 'gem'])
    expect(askableAgents(list, 'gem').map((a) => a.name)).toEqual(['amy', 'me'])
    expect(askableAgents(list, 'rem')).toEqual([])
    expect(askableAgents(list, 'gem', [], (e) => ({ ...engineCaps(e), bridges: false }))).toEqual([])
  })
  it('offers nothing when the chat is Zumi Bot, including paired servers (Zumi Bot never gets the ask tool)', () => {
    const list = [agent(ZUMI_BOT_NAME, { builtIn: true }), agent('amy')]
    expect(askableAgents(list, ZUMI_BOT_NAME, [peerView()])).toEqual([])
  })
})

describe('mentionHandles', () => {
  const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
    filePath: `/a/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...extra
  })
  const list = [agent('zed'), agent('me'), agent(ZUMI_BOT_NAME, { builtIn: true }), agent('broken', { error: 'bad' }), agent('amy')]
  it("is a room's members as they are, a missing one included", () => {
    expect(mentionHandles(list, 'me', ['me', 'gone', 'zed'])).toEqual(['me', 'gone', 'zed'])
  })
  it('in a single chat is every other agent but Zumi Bot, broken ones kept for a greyed chip', () => {
    expect(mentionHandles(list, 'me', null)).toEqual(['zed', 'broken', 'amy'])
  })
  it('adds the agents on paired servers as name@label, so a sent @name@label is one chip', () => {
    expect(mentionHandles(list, 'me', null, [peerView()])).toEqual(['zed', 'broken', 'amy', 'reviewer@mac', 'builder@mac'])
    expect(mentionHandles(list, 'me', ['me', 'zed'], [peerView()])).toEqual(['me', 'zed'])
  })
  it('returns nothing in a Zumi Bot single chat so mentions are not drawn as ask chips', () => {
    expect(mentionHandles(list, ZUMI_BOT_NAME, null, [peerView()])).toEqual([])
  })
})

describe('pendingAsked', () => {
  const approval = (id: string, status: 'pending' | 'denied' = 'pending'): Extract<ChatItem, { type: 'approval' }> => ({
    type: 'approval',
    id,
    toolUseId: null,
    toolName: 'Bash',
    input: {},
    description: null,
    reason: null,
    status,
    ts: 1
  })
  it('lists only the pending approvals', () => {
    expect(pendingAsked([approval('p1'), approval('p2', 'denied'), askTool()]).map((i) => i.id)).toEqual(['p1'])
  })
  it('is empty without items', () => {
    expect(pendingAsked(undefined)).toEqual([])
  })
})

const sideTool = (extra: Partial<Extract<ChatItem, { type: 'tool' }>> = {}): Extract<ChatItem, { type: 'tool' }> => ({
  type: 'tool',
  id: 's1',
  name: ASK_SIDE_TOOL,
  input: { agent: '@B', question: 'Is it safe?' },
  result: null,
  isError: false,
  blocked: false,
  ts: 1,
  ...extra
})

describe('sideAskCardState', () => {
  it('is working with no result while live, stopped when not live', () => {
    expect(sideAskCardState(sideTool(), true)).toEqual({ target: 'b', question: 'Is it safe?', status: 'working', answer: null })
    expect(sideAskCardState(sideTool(), false)).toMatchObject({ status: 'stopped', answer: null })
  })
  it('is done with the answer on a result', () => {
    expect(sideAskCardState(sideTool({ result: 'Yes.' }), false)).toMatchObject({ status: 'done', answer: 'Yes.' })
  })
  it('is failed with the refusal as the answer on an error result', () => {
    expect(sideAskCardState(sideTool({ result: 'No conversation.', isError: true }), true)).toMatchObject({
      status: 'failed',
      answer: 'No conversation.'
    })
  })
  it('gives an empty question when the input has none', () => {
    expect(sideAskCardState(sideTool({ input: { agent: 'b', question: 5 } }), true).question).toBe('')
    expect(sideAskCardState(sideTool({ input: {} }), true)).toMatchObject({ target: '', question: '' })
  })
})

describe('findSideEntry', () => {
  const entry = (id: string, extra: Partial<SideQuestion> = {}): SideQuestion => ({
    id,
    question: 'Is it safe?',
    agent: 'b',
    from: 'a',
    askedAt: 1000,
    after: null,
    state: 'done',
    answer: 'Yes.',
    ...extra
  })
  it('picks the newest entry from that asker with that exact question', () => {
    const list = [entry('e1', { askedAt: 1000 }), entry('e2', { askedAt: 3000 }), entry('e3', { askedAt: 2000 })]
    expect(findSideEntry(list, 'a', 'Is it safe?', 500)?.id).toBe('e2')
  })
  it('ignores other askers, the user, other questions and different wording', () => {
    const list = [
      entry('e1', { from: 'c' }),
      entry('e2', { from: undefined }),
      entry('e3', { question: 'Is it safe' }),
      entry('e4', { question: 'is it safe?' })
    ]
    expect(findSideEntry(list, 'a', 'Is it safe?', 0)).toBeNull()
  })
  it('allows a 5 second grace before the call but no more', () => {
    expect(findSideEntry([entry('e1', { askedAt: 5000 })], 'a', 'Is it safe?', 10000)?.id).toBe('e1')
    expect(findSideEntry([entry('e1', { askedAt: 4999 })], 'a', 'Is it safe?', 10000)).toBeNull()
  })
  it('trims the asked question like the server stores it', () => {
    const list = [entry('e1')]
    expect(findSideEntry(list, 'a', 'Is it safe?\n', 0)?.id).toBe('e1')
    expect(findSideEntry(list, 'a', '  Is it safe?', 0)?.id).toBe('e1')
    expect(findSideEntry(list, 'a', 'Is it safe? Really', 0)).toBeNull()
  })
  it('is null for an empty list', () => {
    expect(findSideEntry([], 'a', 'q', 0)).toBeNull()
  })
})

// ---- peer asks (an agent on another paired server) ----
const peerView = (over: Partial<PeerOutboundView> = {}): PeerOutboundView => ({
  id: 'p1',
  label: 'mac',
  url: 'https://mac.example.ts.net',
  mine: false,
  agents: [
    { name: 'reviewer', description: 'Reviews', color: '#fa0', icon: 'eye' },
    { name: 'builder', description: '', color: null, icon: null }
  ],
  agentsAt: 1,
  state: 'ok',
  ...over
})
const peerCall = (agent = 'reviewer@mac', over: Partial<Extract<ChatItem, { type: 'tool' }>> = {}): Extract<ChatItem, { type: 'tool' }> =>
  askTool({ id: 't9', input: { agent, message: 'Look' }, ...over })

describe('peerChatUrl', () => {
  it('joins the peer origin and the chat id', () => {
    expect(peerChatUrl('https://mac.example.ts.net', 'c-1')).toBe('https://mac.example.ts.net/chat/c-1')
  })
  it('keeps only a URL on the peer origin, over http(s)', () => {
    expect(peerChatUrl('https://mac.example.ts.net', '@evil.com/x')).toBe('https://mac.example.ts.net/chat/%40evil.com%2Fx')
    expect(peerChatUrl('javascript:alert(1)', 'c')).toBeNull()
    expect(peerChatUrl('not a url', 'c')).toBeNull()
  })
})

describe('askCardState for a peer ask', () => {
  const live = (state: 'working' | 'waiting', peerChatId?: string) => ({ state, pending: 1, ...(peerChatId ? { peerChatId } : {}) })
  it('names the server and has no link for a server that is not mine', () => {
    const s = askCardState(peerCall(), null, {}, true, { peers: [peerView()], live: live('working', 'rc1') })
    expect(s).toMatchObject({ status: 'working', target: 'reviewer@mac', peer: { label: 'mac', name: 'reviewer', url: null } })
  })
  it('links to the remote chat only for a mine peer that sent a chat id', () => {
    const peers = [peerView({ mine: true })]
    expect(askCardState(peerCall(), null, {}, true, { peers, live: live('working', 'rc1') }).peer?.url).toBe(
      'https://mac.example.ts.net/chat/rc1'
    )
    expect(askCardState(peerCall(), null, {}, true, { peers, live: live('working') }).peer?.url).toBeNull()
    expect(askCardState(peerCall(), null, {}, true, { peers, live: undefined }).peer?.url).toBeNull()
  })
  it('matches the label case-insensitively, and an unknown label still shows as a server without a link', () => {
    expect(
      askCardState(peerCall('Reviewer@MAC'), null, {}, true, { peers: [peerView({ mine: true })], live: live('working', 'r') }).peer
    ).toMatchObject({
      label: 'mac',
      url: 'https://mac.example.ts.net/chat/r'
    })
    expect(askCardState(peerCall('x@gone'), null, {}, true, { peers: [peerView()], live: undefined }).peer).toEqual({
      label: 'gone',
      name: 'x',
      url: null
    })
  })
  it('reads waiting for you on the server while the poll says waiting', () => {
    const s = askCardState(peerCall(), null, {}, true, { peers: [peerView()], live: live('waiting') })
    expect(s).toMatchObject({ status: 'waiting', statusText: 'Waiting for you on mac' })
  })
  it('ignores a finished poll state until the result arrives, and stopped stays stopped', () => {
    const done = { state: 'done' as const, pending: 0 }
    expect(askCardState(peerCall(), null, {}, true, { peers: [peerView()], live: done }).status).toBe('working')
    expect(askCardState(peerCall(), null, {}, false, { peers: [peerView()], live: live('waiting') }).status).toBe('stopped')
  })
  it('takes done, failed and the reply from the tool result, with the server still named', () => {
    const s = askCardState(peerCall('reviewer@mac', { result: 'Fine.' }), null, {}, false, { peers: [peerView()], live: undefined })
    expect(s).toMatchObject({ status: 'done', reply: 'Fine.', peer: { label: 'mac' } })
    expect(
      askCardState(peerCall('reviewer@mac', { result: 'No.', isError: true }), null, {}, false, { peers: [], live: undefined }).status
    ).toBe('failed')
  })
  it('a local ask has no peer and no status text', () => {
    const s = askCardState(askTool(), null, {}, true)
    expect(s.peer).toBeUndefined()
    expect(s.statusText).toBeNull()
  })
})

describe('applyPeerAsk and liveAskCall', () => {
  const push = (over: Partial<Extract<import('@zumibot/shared/types').ChatPush, { kind: 'peerAsk' }>> = {}) => ({
    chatId: 'c1',
    kind: 'peerAsk' as const,
    key: 'k',
    agent: 'Reviewer@Mac',
    state: 'working' as const,
    pending: 0,
    ...over
  })
  it('keeps the latest state per chat and handle, lower-cased, without touching the input', () => {
    const a = applyPeerAsk({}, push())
    const b = applyPeerAsk(a, push({ state: 'waiting', pending: 2, peerChatId: 'rc' }))
    expect(a).toEqual({ c1: { 'reviewer@mac': { state: 'working', pending: 0 } } })
    expect(b.c1['reviewer@mac']).toEqual({ state: 'waiting', pending: 2, peerChatId: 'rc' })
    expect(applyPeerAsk(b, push({ chatId: 'c2' })).c1).toBe(b.c1)
  })
  it('keeps the remote chat id a finished call sent when a later push has none', () => {
    const a = applyPeerAsk({}, push({ peerChatId: 'rc' }))
    expect(applyPeerAsk(a, push({ state: 'waiting' })).c1['reviewer@mac'].peerChatId).toBe('rc')
  })
  it('picks the newest unfinished call to that handle in a running chat', () => {
    const items: ChatItem[] = [
      user(),
      peerCall('reviewer@mac', { id: 'old', result: 'x' }),
      peerCall('reviewer@mac', { id: 'a' }),
      peerCall('Other@mac', { id: 'o' }),
      peerCall('@REVIEWER@mac', { id: 'b' })
    ]
    expect(liveAskCall(items, 'reviewer@mac', true)).toBe('b')
    expect(liveAskCall(items, 'reviewer@mac', false)).toBeNull()
    expect(liveAskCall(items, 'nobody@mac', true)).toBeNull()
  })
})

describe('askableAgents with peers', () => {
  const agent = (name: string): AgentSummary => ({
    filePath: `/a/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false
  })
  it('adds name@label entries for each server, with the label as a chip, after the local agents', () => {
    const out = askableAgents([agent('me'), agent('amy')], 'me', [peerView()])
    expect(out.map((a) => a.name)).toEqual(['amy', 'builder@mac', 'reviewer@mac'])
    expect(peerLabelOf(out[2])).toBe('mac')
    expect(peerLabelOf(out[0])).toBeNull()
    expect(out[2]).toMatchObject({ color: '#fa0', icon: 'eye', description: 'Reviews', error: null, builtIn: false })
  })
  it('leaves out a server that was revoked or runs another version, and offers nothing to an asker without bridges', () => {
    expect(
      askableAgents([agent('me')], 'me', [peerView({ state: 'revoked' }), peerView({ id: 'p2', label: 'v', state: 'version' })])
    ).toEqual([])
    expect(askableAgents([{ ...agent('rem'), provider: 'ag-ui' }], 'rem', [peerView()])).toEqual([])
    expect(askableAgents([{ ...agent('gem'), provider: 'acp' }], 'gem', [peerView()]).map((a) => a.name)).toEqual([
      'builder@mac',
      'reviewer@mac'
    ])
  })
})

describe('peer guards', () => {
  const peerAsked = (over: Partial<NonNullable<ChatMeta['asked']>> = {}): NonNullable<ChatMeta['asked']> => ({
    by: 'ann',
    from: 'c1',
    fromTitle: 'Plan',
    chain: [],
    peer: { id: 'p1', label: 'mac', mine: true },
    ...over
  })
  it('askedChatOf never matches a chat a peer asked in, even with the same id', () => {
    expect(askedChatOf([chat('x', 'b', { asked: peerAsked() })], 'c1', 'b')).toBeNull()
  })
  it('the owner bar reads asked by the agent on the server, with no link when the server is unknown or not mine', () => {
    expect(askedPeerBar(peerAsked({ from: '', fromTitle: '', peer: { id: 'p1', label: 'mac', mine: false } }), [peerView()], [])).toEqual({
      lead: 'Asked by @Ann on mac',
      source: null,
      href: null
    })
    expect(askedPeerBar(peerAsked(), [], [])).toEqual({ lead: 'Asked by @Ann on mac', source: null, href: null })
  })
  it('a mine peer that is also one of our servers links to the source chat', () => {
    expect(askedPeerBar(peerAsked(), [peerView({ id: 'p1', mine: true })], [])).toEqual({
      lead: 'Asked by @Ann on mac, from',
      source: 'Plan',
      href: 'https://mac.example.ts.net/chat/c1'
    })
    // another server's id, or one not marked mine, gives no link
    expect(askedPeerBar(peerAsked(), [peerView({ id: 'other', mine: true })], []).href).toBeNull()
    expect(askedPeerBar(peerAsked(), [peerView({ id: 'p1', mine: false })], []).href).toBeNull()
  })
})
