import { describe, expect, it, vi } from 'vitest'
import type { PickChip } from '@zumibot/shared/picks'
import type { AgentRename, AgentSummary, ChatItem, ChatMeta, ItemsPage, WirePush } from '@zumibot/shared/types'
import { emptyChatView, newChatView } from '../src/state/chatView'
import { emptyDraftFiles, type DraftFiles } from '../src/state/draftFiles'
import { emptyNewChatDraft } from '../src/state/newChat'
import type { PendingSend, UserItem } from '../src/state/pendingSends'
import {
  applyAgentsLoaded,
  applyApprovalsPush,
  applyChatsListLoaded,
  applyDeleteChat,
  applyItemsPush,
  applyPeerAskPush,
  applyReconnectReset,
  applyRenamedAgents,
  applySetDraft,
  applySetNaming,
  applySetReply,
  applySetToolsOpen,
  applyUpsertChat,
  createChatsStore,
  createInitialChatsState,
  draftsSnapshot,
  NO_PICKS,
  type ChatsStoreDeps
} from '../src/state/chatsStore'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(err: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

const makeAgent = (over: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: '/agents/scout.md',
  name: 'Scout',
  description: 'A scout',
  color: '#3b82f6',
  icon: null,
  error: null,
  builtIn: false,
  ...over
})

const makeChat = (over: Partial<ChatMeta> = {}): ChatMeta => ({
  id: 'c1',
  agentName: 'Scout',
  sessionId: null,
  cwd: '/repo',
  title: 'First chat',
  createdAt: 1,
  updatedAt: 1,
  inFlight: false,
  ...over
})

const makeGroupChat = (id: string, members: string[]): ChatMeta =>
  makeChat({
    id,
    agentName: '',
    title: 'Room',
    group: {
      members,
      sessions: Object.fromEntries(members.map((m) => [m, null])),
      seen: Object.fromEntries(members.map((m) => [m, null])),
      role: '',
      active: [],
      queue: []
    }
  })

const userItem = (id: string, text = id): UserItem => ({ type: 'user', id, text, ts: 1 })
const assistantItem = (id: string, text = id, agent?: string): ChatItem => ({
  type: 'assistant',
  id,
  text,
  ts: 2,
  ...(agent ? { agent } : {})
})

const makePick = (id = 'pick00000001'): PickChip => ({
  id,
  role: 'target',
  label: 'Button',
  page: 'https://example.com/'
})

const readyFiles: DraftFiles = {
  files: [
    {
      key: 'k1',
      name: 'a.txt',
      status: 'ready',
      attachment: { id: 'att1', name: 'a.txt', mime: 'text/plain', size: 10, kind: 'file' }
    }
  ],
  error: null
}

function fakeDeps(over: Partial<ChatsStoreDeps> = {}) {
  const callOrder: string[] = []
  const listChatsPending: Deferred<ChatMeta[]>[] = []
  const chatItemsCalls: { chatId: string; before?: string; until?: string; deferred: Deferred<ItemsPage> }[] = []
  const pendingApprovalsPending: Deferred<Record<string, number>>[] = []
  const listAgentsPending: Deferred<AgentSummary[]>[] = []
  const gitFolderCalls: { cwd: string; deferred: Deferred<{ repo: boolean; worktree: boolean }> }[] = []

  let chatPushCb: ((p: WirePush) => void) | null = null
  let agentsChangedCb: ((r: AgentRename[]) => void) | null = null

  const onChatPushOff = vi.fn(() => {
    chatPushCb = null
  })
  const onAgentsChangedOff = vi.fn(() => {
    agentsChangedCb = null
  })

  const listChats = vi.fn(() => {
    callOrder.push('listChats')
    const d = deferred<ChatMeta[]>()
    listChatsPending.push(d)
    return d.promise
  })
  const chatItems = vi.fn((chatId: string, before?: string, until?: string) => {
    callOrder.push(before ? `chatItems:${chatId}:${before}` : `chatItems:${chatId}`)
    const d = deferred<ItemsPage>()
    chatItemsCalls.push({ chatId, before, until, deferred: d })
    return d.promise
  })
  const pendingApprovals = vi.fn(() => {
    callOrder.push('pendingApprovals')
    const d = deferred<Record<string, number>>()
    pendingApprovalsPending.push(d)
    return d.promise
  })
  const onChatPush = vi.fn((cb: (p: WirePush) => void) => {
    chatPushCb = cb
    return onChatPushOff
  })
  const listAgents = vi.fn(() => {
    callOrder.push('listAgents')
    const d = deferred<AgentSummary[]>()
    listAgentsPending.push(d)
    return d.promise
  })
  const onAgentsChanged = vi.fn((cb: (r: AgentRename[]) => void) => {
    agentsChangedCb = cb
    return onAgentsChangedOff
  })
  const gitFolder = vi.fn((cwd: string) => {
    callOrder.push(`gitFolder:${cwd}`)
    const d = deferred<{ repo: boolean; worktree: boolean }>()
    gitFolderCalls.push({ cwd, deferred: d })
    return d.promise
  })

  const onAgentRenamed = vi.fn()
  const onChatStopped = vi.fn()
  let heldCaptures: string[] = []
  const getHeldCaptures = vi.fn(() => heldCaptures)
  const onQuietError = vi.fn()
  const onError = vi.fn()

  const deps: ChatsStoreDeps = {
    listChats,
    chatItems,
    pendingApprovals,
    onChatPush,
    listAgents,
    onAgentsChanged,
    gitFolder,
    onAgentRenamed,
    getHeldCaptures,
    onChatStopped,
    onQuietError,
    onError,
    ...over
  }

  return {
    deps,
    callOrder,
    listChats,
    listChatsPending,
    chatItems,
    chatItemsCalls,
    pendingApprovals,
    pendingApprovalsPending,
    onChatPush,
    onChatPushOff,
    listAgents,
    listAgentsPending,
    onAgentsChanged,
    onAgentsChangedOff,
    gitFolder,
    gitFolderCalls,
    onAgentRenamed,
    onChatStopped,
    getHeldCaptures,
    onQuietError,
    onError,
    setHeldCaptures(ids: string[]) {
      heldCaptures = ids
    },
    pushChat(p: WirePush) {
      if (!chatPushCb) throw new Error('onChatPush not subscribed')
      chatPushCb(p)
    },
    pushAgentsChanged(renamed: AgentRename[]) {
      if (!agentsChangedCb) throw new Error('onAgentsChanged not subscribed')
      agentsChangedCb(renamed)
    }
  }
}

describe('chatsStore pure transitions', () => {
  it('applyAgentsLoaded keeps the Voice Assistant out of the pickable agents but keeps it for opening its chat', () => {
    const helper = makeAgent({ name: 'helper' })
    const voice = makeAgent({ name: 'voice-assistant' })
    const state = applyAgentsLoaded(createInitialChatsState(), [helper, voice])
    // Every picker, mention list and the island read `agents`: Jarvis must never be offered there.
    expect(state.agents.map((a) => a.name)).toEqual(['helper'])
    // Live Voice's Open chat finds the voice chat's agent here, so the chat opens with its history.
    expect(state.hiddenAgents.map((a) => a.name)).toEqual(['voice-assistant'])
    expect(state.agentsLoaded).toBe(true)
    // No Voice Assistant: the list is kept as is.
    const plain = [helper]
    expect(applyAgentsLoaded(createInitialChatsState(), plain).agents).toBe(plain)
    expect(applyAgentsLoaded(createInitialChatsState(), plain).hiddenAgents).toEqual([])
  })

  it('createInitialChatsState separates new-chat text from per-chat restored drafts', () => {
    const state = createInitialChatsState({ new: 'hello new', c1: 'unsent one', c2: 'unsent two' })
    expect(state.newDraft).toEqual({ ...emptyNewChatDraft, text: 'hello new' })
    expect(state.drafts).toEqual({ c1: 'unsent one', c2: 'unsent two' })
    expect(state.chatsLoaded).toBe(false)
    expect(state.agentsLoaded).toBe(false)
    expect(state.newGit).toBeNull()
    expect(draftsSnapshot(state)).toEqual({ c1: 'unsent one', c2: 'unsent two', new: 'hello new' })

    const empty = createInitialChatsState()
    expect(empty.newDraft.text).toBe('')
    expect(empty.drafts).toEqual({})
  })

  it('preserves state and slice identity when pure updates are no-ops', () => {
    const base = createInitialChatsState({ c1: 'hi' })
    expect(applySetDraft(base, 'c1', 'hi')).toBe(base)
    expect(applySetNaming(base, 'c1', false)).toBe(base)
    expect(applySetReply(base, 'c1', null)).toBe(base)
    expect(applyApprovalsPush(base, { chatId: 'c1', kind: 'approvals', pending: 0 })).toBe(base)
    expect(applyRenamedAgents(base, [])).toBe(base)
    expect(applyRenamedAgents(base, [{ from: 'Missing', to: 'Other' }])).toBe(base)
    expect(applyReconnectReset(base)).toBe(base)
    expect(applyDeleteChat(base, 'missing')).toBe(base)

    const withChat = applyUpsertChat(base, makeChat({ id: 'c1' }))
    expect(applyUpsertChat(withChat, withChat.chats[0])).toBe(withChat)
    expect(withChat.drafts).toBe(base.drafts)
    expect(withChat.chatViews).toBe(base.chatViews)

    const withAgents = applyAgentsLoaded(withChat, [makeAgent()])
    expect(applyAgentsLoaded(withAgents, withAgents.agents)).toBe(withAgents)

    const withTools = applySetToolsOpen(withAgents, 'c1', true)
    expect(applySetToolsOpen(withTools, 'c1', true)).toBe(withTools)

    const withPeer = applyPeerAskPush(withTools, {
      chatId: 'c1',
      kind: 'peerAsk',
      key: 'k1',
      agent: 'Bob@peer',
      state: 'working',
      pending: 0,
      peerChatId: 'p1'
    })
    expect(
      applyPeerAskPush(withPeer, {
        chatId: 'c1',
        kind: 'peerAsk',
        key: 'k1',
        agent: 'Bob@peer',
        state: 'working',
        pending: 0
      })
    ).toBe(withPeer)
  })

  it('applyChatsListLoaded merges with prior meta pushes on first connect and replaces on reconnect', () => {
    const pushedNewer = makeChat({ id: 'c2', title: 'Pushed title' })
    const s0 = applyUpsertChat(createInitialChatsState(), pushedNewer)

    const listFromServer = [makeChat({ id: 'c1', title: 'One' }), makeChat({ id: 'c2', title: 'Older title' })]
    const first = applyChatsListLoaded(s0, listFromServer, true)
    expect(first.chatsLoaded).toBe(true)
    expect(first.chats.map((c) => [c.id, c.title])).toEqual([
      ['c1', 'One'],
      ['c2', 'Pushed title']
    ])

    const reconnected = applyChatsListLoaded(first, [makeChat({ id: 'c1', title: 'Updated' })], false)
    expect(reconnected.chatsLoaded).toBe(true)
    expect(reconnected.chats.map((c) => [c.id, c.title])).toEqual([['c1', 'Updated']])
  })

  it('applyItemsPush keeps unchanged view reference when skipPush is a no-op on a known view', () => {
    const base = createInitialChatsState()
    const freshPush: Extract<WirePush, { kind: 'items' }> = {
      chatId: 'c1',
      kind: 'items',
      seq: 1,
      base: null,
      from: 0,
      items: [userItem('u1')],
      clearStreaming: false
    }
    const loaded = applyItemsPush(base, freshPush, true)
    const skipped: Extract<WirePush, { kind: 'items' }> = {
      chatId: 'c1',
      kind: 'items',
      seq: 3,
      base: 2,
      from: 1,
      items: [],
      clearStreaming: false
    }
    expect(applyItemsPush(loaded, skipped, false)).toBe(loaded)
  })
})

describe('createChatsStore', () => {
  it('initializes from restoredDrafts with stable getState identity and attaches/detaches subscriptions', () => {
    const fake = fakeDeps({ restoredDrafts: { new: 'draft new', c1: 'draft c1' } })
    const store = createChatsStore(fake.deps)

    const s0 = store.getState()
    expect(s0.newDraft.text).toBe('draft new')
    expect(s0.drafts).toEqual({ c1: 'draft c1' })
    expect(store.getState()).toBe(s0)
    expect(fake.onAgentsChanged).not.toHaveBeenCalled()
    expect(fake.onChatPush).not.toHaveBeenCalled()

    const a = vi.fn()
    const b = vi.fn()
    const offA = store.subscribe(a)
    const offB = store.subscribe(b)
    expect(fake.onAgentsChanged).toHaveBeenCalledTimes(1)
    expect(fake.onChatPush).toHaveBeenCalledTimes(1)

    offA()
    expect(fake.onAgentsChangedOff).not.toHaveBeenCalled()
    expect(fake.onChatPushOff).not.toHaveBeenCalled()

    offB()
    expect(fake.onAgentsChangedOff).toHaveBeenCalledTimes(1)
    expect(fake.onChatPushOff).toHaveBeenCalledTimes(1)

    // Re-subscribing re-attaches both listeners.
    const offC = store.subscribe(vi.fn())
    expect(fake.onAgentsChanged).toHaveBeenCalledTimes(2)
    expect(fake.onChatPush).toHaveBeenCalledTimes(2)
    offC()
  })

  it('handles every chats:push kind in order, keeping unchanged slice references', () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const s0 = store.getState()

    // 1. meta push (running)
    const running = makeChat({ id: 'c1', inFlight: true })
    fake.pushChat({ chatId: 'c1', kind: 'meta', meta: running })
    const s1 = store.getState()
    expect(s1.chats).toEqual([running])
    expect(s1.chatViews).toBe(s0.chatViews)
    expect(s1.approvals).toBe(s0.approvals)
    expect(s1.peerLive).toBe(s0.peerLive)
    expect(fake.onChatStopped).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledTimes(1)

    // 2. meta push (stopped) stops screen capture
    const stopped = makeChat({ id: 'c1', inFlight: false })
    fake.pushChat({ chatId: 'c1', kind: 'meta', meta: stopped })
    expect(store.getState().chats).toEqual([stopped])
    expect(fake.onChatStopped).toHaveBeenCalledWith('c1')
    expect(onChange).toHaveBeenCalledTimes(2)

    // 3. approvals push
    const beforeApprovals = store.getState()
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 2 })
    const s3 = store.getState()
    expect(s3.approvals).toEqual({ c1: 2 })
    expect(s3.chats).toBe(beforeApprovals.chats)
    expect(s3.chatViews).toBe(beforeApprovals.chatViews)
    expect(onChange).toHaveBeenCalledTimes(3)

    // Repeat same approvals count -> no notification, identity stable.
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 2 })
    expect(store.getState()).toBe(s3)
    expect(onChange).toHaveBeenCalledTimes(3)

    // 4. peerAsk push does not create an empty chatView
    fake.pushChat({
      chatId: 'c2',
      kind: 'peerAsk',
      key: 'k1',
      agent: 'Alice@srv',
      state: 'waiting',
      pending: 1,
      peerChatId: 'pc1'
    })
    const s4 = store.getState()
    expect(s4.peerLive).toEqual({ c2: { 'alice@srv': { state: 'waiting', pending: 1, peerChatId: 'pc1' } } })
    expect(s4.chatViews.c2).toBeUndefined()
    expect(s4.chatViews).toBe(s3.chatViews)
    expect(onChange).toHaveBeenCalledTimes(4)

    // 5. delta push (reply + thought)
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'think ', thought: true })
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'hel' })
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'lo' })
    expect(store.getState().chatViews.c1).toMatchObject({ thought: 'think ', streaming: 'hello' })
    expect(onChange).toHaveBeenCalledTimes(7)

    // 6. items fresh list clears streaming and sets itemSync held
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 1,
      base: null,
      from: 0,
      items: [userItem('u1', 'hi')],
      clearStreaming: true
    })
    expect(store.getState().chatViews.c1).toMatchObject({
      items: [userItem('u1', 'hi')],
      start: 0,
      streaming: '',
      thought: ''
    })
    expect(onChange).toHaveBeenCalledTimes(8)

    // 7. items delta building on held seq=1
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 2,
      base: 1,
      from: 1,
      items: [assistantItem('a1', 'yo')],
      clearStreaming: false
    })
    expect(store.getState().chatViews.c1.items).toEqual([userItem('u1', 'hi'), assistantItem('a1', 'yo')])
    expect(onChange).toHaveBeenCalledTimes(9)

    unsub()
  })

  it('triggers reload via real itemSync on seq gap for a loaded chat, and does not reload an unloaded chat', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Unloaded chat receives a delta push (gap from unsynced): skipped, no reload; puts emptyChatView like App today.
    fake.pushChat({
      chatId: 'unloaded',
      kind: 'items',
      seq: 5,
      base: 4,
      from: 0,
      items: [userItem('u1')],
      clearStreaming: false
    })
    expect(fake.chatItems).not.toHaveBeenCalled()
    expect(store.getState().chatViews.unloaded).toBe(emptyChatView)
    const afterFirstUnloaded = store.getState()
    // Second skipped delta for that unloaded chat keeps state identity.
    fake.pushChat({
      chatId: 'unloaded',
      kind: 'items',
      seq: 6,
      base: 5,
      from: 0,
      items: [userItem('u2')],
      clearStreaming: false
    })
    expect(store.getState()).toBe(afterFirstUnloaded)

    // Loaded chat: ensureItems -> loadItems resolves with seq 4, start 0.
    store.ensureItems('c1')
    expect(fake.chatItemsCalls).toHaveLength(1)
    fake.chatItemsCalls[0].deferred.resolve({ items: [userItem('u1')], start: 0, seq: 4, quoted: [] })
    await flush()
    expect(store.getState().chatViews.c1.items).toEqual([userItem('u1')])

    // Matching delta seq 5 (base 4) applies directly with no reload.
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 5,
      base: 4,
      from: 1,
      items: [assistantItem('a1')],
      clearStreaming: false
    })
    expect(fake.chatItemsCalls).toHaveLength(1)
    expect(store.getState().chatViews.c1.items).toEqual([userItem('u1'), assistantItem('a1')])

    // Add live streaming text, then send a gapped delta (base 6 != held 5) with clearStreaming: true.
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'partial' })
    expect(store.getState().chatViews.c1.streaming).toBe('partial')
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 7,
      base: 6,
      from: 2,
      items: [userItem('u2')],
      clearStreaming: true
    })
    // Skipped push still clears live text, keeps old items until reload lands, and kicks off reload.
    expect(store.getState().chatViews.c1.streaming).toBe('')
    expect(store.getState().chatViews.c1.items).toEqual([userItem('u1'), assistantItem('a1')])
    expect(fake.chatItemsCalls).toHaveLength(2)
    expect(fake.chatItemsCalls[1].chatId).toBe('c1')

    // While reload is in flight, another gapped delta (seq 8) is recorded as missed instead of firing a 3rd load.
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 8,
      base: 7,
      from: 3,
      items: [assistantItem('a2')],
      clearStreaming: false
    })
    expect(fake.chatItemsCalls).toHaveLength(2)

    // Reload returns seq 7 (< missed 8): takes page AND triggers one more reload for seq 8.
    fake.chatItemsCalls[1].deferred.resolve({
      items: [userItem('u1'), assistantItem('a1'), userItem('u2')],
      start: 0,
      seq: 7,
      quoted: []
    })
    await flush()
    expect(store.getState().chatViews.c1.items).toHaveLength(3)
    expect(fake.chatItemsCalls).toHaveLength(3)

    // Final reload returns seq 8: settles with no further reload.
    fake.chatItemsCalls[2].deferred.resolve({
      items: [userItem('u1'), assistantItem('a1'), userItem('u2'), assistantItem('a2')],
      start: 0,
      seq: 8,
      quoted: []
    })
    await flush()
    expect(store.getState().chatViews.c1.items).toHaveLength(4)
    expect(fake.chatItemsCalls).toHaveLength(3)
    unsub()
  })

  it('ensureItems skips refetch when a fresh items push already synced the chat; failed load allows retry', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const unsub = store.subscribe(vi.fn())

    // Fresh list arrives before opening c1.
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 3,
      base: null,
      from: 0,
      items: [userItem('u1')],
      clearStreaming: false
    })
    store.ensureItems('c1')
    expect(fake.chatItems).not.toHaveBeenCalled()

    // Failed load on c2 deletes from loadedChats so ensureItems retries.
    store.ensureItems('c2')
    expect(fake.chatItemsCalls).toHaveLength(1)
    // Duplicate ensureItems while in flight is ignored.
    store.ensureItems('c2')
    expect(fake.chatItemsCalls).toHaveLength(1)

    const err = new Error('network')
    fake.chatItemsCalls[0].deferred.reject(err)
    await flush()
    expect(fake.onQuietError).toHaveBeenCalledWith(err)

    store.ensureItems('c2')
    expect(fake.chatItemsCalls).toHaveLength(2)
    unsub()
  })

  it('first resync vs reconnect resync: preserves meta pushes on first, strips live + reloads open chat on reconnect', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // First connect
    store.resync(true, 'c1')
    expect(fake.callOrder).toEqual(['listAgents', 'listChats', 'pendingApprovals'])
    expect(store.getState().chatsLoaded).toBe(false)
    expect(store.getState().agentsLoaded).toBe(false)

    // Meta push lands before chats:list resolves
    const pushedC2 = makeChat({ id: 'c2', title: 'Fresh push', inFlight: true })
    fake.pushChat({ chatId: 'c2', kind: 'meta', meta: pushedC2 })
    expect(store.getState().chatsLoaded).toBe(false)

    // Held captures: c1 is not inFlight, c2 is inFlight, c3 is gone from list
    fake.setHeldCaptures(['c1', 'c2', 'c3'])
    fake.listAgentsPending[0].resolve([makeAgent()])
    fake.listChatsPending[0].resolve([makeChat({ id: 'c1', inFlight: false }), makeChat({ id: 'c2', title: 'Stale', inFlight: true })])
    fake.pendingApprovalsPending[0].resolve({ c1: 1 })
    await flush()

    expect(fake.onChatStopped).toHaveBeenCalledWith('c1')
    expect(fake.onChatStopped).toHaveBeenCalledWith('c3')
    expect(fake.onChatStopped).not.toHaveBeenCalledWith('c2')
    expect(store.getState().chatsLoaded).toBe(true)
    expect(store.getState().agentsLoaded).toBe(true)
    expect(store.getState().chats.map((c) => [c.id, c.title])).toEqual([
      ['c1', 'First chat'],
      ['c2', 'Fresh push']
    ])
    expect(store.getState().approvals).toEqual({ c1: 1 })

    // Populate live streaming/thought on c1 and c2, plus olderTried
    store.ensureItems('c1')
    fake.chatItemsCalls[0].deferred.resolve({ items: [userItem('u1')], start: 5, seq: 1, quoted: [] })
    await flush()
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'live1' })
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'think1', thought: true })
    fake.pushChat({ chatId: 'c2', kind: 'delta', text: 'live2', agent: 'Scout' })
    store.recordOlderTried('c1', 1, 2)
    expect(store.olderTriedFor('c1', 1)).toBe(2)

    // Reconnect with openChatId = 'c1'
    fake.callOrder.length = 0
    onChange.mockClear()
    store.resync(false, 'c1')

    // Single synchronous notification for reconnect reset (approvals cleared + live fields stripped)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(store.getState().approvals).toEqual({})
    expect(store.getState().chatViews.c1).toMatchObject({ streaming: '', streamingBy: {}, thought: '', thoughtBy: {} })
    expect(store.getState().chatViews.c2).toMatchObject({ streaming: '', streamingBy: {}, thought: '', thoughtBy: {} })
    expect(store.olderTriedFor('c1', 1)).toBe(0)
    // Open chat reloaded immediately; RPC order pinned
    expect(fake.callOrder).toEqual(['listAgents', 'listChats', 'pendingApprovals', 'chatItems:c1'])

    // Reconnect list replaces chats (c2 deleted while offline disappears)
    fake.listChatsPending[1].resolve([makeChat({ id: 'c1', title: 'After reconnect' })])
    fake.chatItemsCalls[1].deferred.resolve({ items: [userItem('u1'), assistantItem('a1')], start: 5, seq: 9, quoted: [] })
    await flush()
    expect(store.getState().chats.map((c) => c.id)).toEqual(['c1'])
    expect(store.getState().chatViews.c1.items).toHaveLength(2)

    // c2 was forgotten from loadedChats on reconnect, so opening it loads its items again
    store.ensureItems('c2')
    expect(fake.chatItemsCalls[2].chatId).toBe('c2')
    unsub()
  })

  it('approvals clear and merge keeps pushes that arrived during chats:pending (including 0) and gates stale replies', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Seed old approvals
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 3 })
    fake.pushChat({ chatId: 'c2', kind: 'approvals', pending: 1 })
    expect(store.getState().approvals).toEqual({ c1: 3, c2: 1 })

    // Reconnect clears old approvals immediately and asks server for pending counts
    onChange.mockClear()
    store.resyncApprovals(true)
    expect(store.getState().approvals).toEqual({})
    expect(onChange).toHaveBeenCalledTimes(1)

    // Pushes arrive while request #1 is in flight: c2 becomes 4, c3 drops to 0
    fake.pushChat({ chatId: 'c2', kind: 'approvals', pending: 4 })
    fake.pushChat({ chatId: 'c3', kind: 'approvals', pending: 0 })

    // Server answers with stale counts for c2 and c3, plus c4=2
    fake.pendingApprovalsPending[0].resolve({ c2: 99, c3: 5, c4: 2 })
    await flush()
    expect(store.getState().approvals).toEqual({ c2: 4, c4: 2 })

    // Gate check: newer resyncApprovals invalidates an older in-flight answer
    store.resyncApprovals(false)
    store.resyncApprovals(false)
    fake.pendingApprovalsPending[2].resolve({ c9: 1 })
    await flush()
    expect(store.getState().approvals).toEqual({ c9: 1 })
    const afterNewer = store.getState()

    fake.pendingApprovalsPending[1].resolve({ c1: 99 })
    await flush()
    expect(store.getState()).toBe(afterNewer)
    unsub()
  })

  it('agents:changed refreshes agents (gated) and renames across chats, chatViews, newDraft and island callback', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const single = makeChat({ id: 'c1', agentName: 'OldName' })
    const group = makeGroupChat('g1', ['OldName', 'Other'])
    const untouched = makeChat({ id: 'c2', agentName: 'Other' })
    store.upsertChat(single)
    store.upsertChat(group)
    store.upsertChat(untouched)
    store.setNewDraft({ ...emptyNewChatDraft, agentName: 'OldName', members: ['OldName', 'Other'] })
    fake.pushChat({
      chatId: 'g1',
      kind: 'items',
      seq: 1,
      base: null,
      from: 0,
      items: [assistantItem('a1', 'hello', 'OldName'), assistantItem('a2', 'world', 'Other')],
      clearStreaming: false
    })

    onChange.mockClear()
    fake.pushAgentsChanged([{ from: 'OldName', to: 'NewName' }])

    // One synchronous notification for the rename across chats, chatViews and newDraft
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fake.listAgents).toHaveBeenCalledTimes(1)
    expect(fake.onAgentRenamed).toHaveBeenCalledWith([{ from: 'OldName', to: 'NewName' }])

    const s = store.getState()
    expect(s.chats[0].agentName).toBe('NewName')
    expect(s.chats[1].group?.members).toEqual(['NewName', 'Other'])
    expect(s.chats[2]).toBe(untouched) // untouched chat kept identity
    expect(s.chatViews.g1.items[0]).toMatchObject({ agent: 'NewName' })
    expect(s.chatViews.g1.items[1]).toMatchObject({ agent: 'Other' })
    expect(s.newDraft.agentName).toBe('NewName')
    expect(s.newDraft.members).toEqual(['NewName', 'Other'])

    // Agents request gate: a second refreshAgents invalidates the first answer
    store.refreshAgents()
    const newerList = [makeAgent({ name: 'NewName' })]
    fake.listAgentsPending[1].resolve(newerList)
    await flush()
    expect(store.getState().agents).toBe(newerList)
    expect(store.getState().agentsLoaded).toBe(true)

    const afterNewer = store.getState()
    fake.listAgentsPending[0].resolve([makeAgent({ name: 'Stale' })])
    await flush()
    expect(store.getState()).toBe(afterNewer)
    unsub()
  })

  it('loadOlder enforces single-flight per chat, prepends page, and clears loadingOlder on settle', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // No-op when chat has no view or start === 0
    store.loadOlder('missing')
    store.chatCreated(makeChat({ id: 'fresh' }))
    store.loadOlder('fresh')
    expect(fake.chatItems).not.toHaveBeenCalled()

    // Load latest page starting at index 2
    store.ensureItems('c1')
    fake.chatItemsCalls[0].deferred.resolve({ items: [userItem('u2'), assistantItem('a3')], start: 2, seq: 5, quoted: [] })
    await flush()

    onChange.mockClear()
    store.loadOlder('c1', 'u0')
    expect(store.getState().loadingOlder.c1).toBe(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fake.chatItemsCalls).toHaveLength(2)
    expect(fake.chatItemsCalls[1]).toMatchObject({ chatId: 'c1', before: 'u2', until: 'u0' })

    // Second concurrent call for the same chat is ignored (single-flight)
    store.loadOlder('c1')
    expect(fake.chatItemsCalls).toHaveLength(2)

    fake.chatItemsCalls[1].deferred.resolve({ items: [userItem('u0'), assistantItem('a1')], start: 0, seq: 5, quoted: [] })
    await flush()

    expect(store.getState().loadingOlder.c1).toBeUndefined()
    expect(store.getState().chatViews.c1.start).toBe(0)
    expect(store.getState().chatViews.c1.items.map((i) => i.id)).toEqual(['u0', 'a1', 'u2', 'a3'])

    // Now start is 0, so another loadOlder is a no-op
    store.loadOlder('c1')
    expect(fake.chatItemsCalls).toHaveLength(2)
    unsub()
  })

  // One splice per jump: drawing a long history once per page made a far jump several times slower.
  const longPage = (from: number, count: number): ItemsPage => ({
    items: Array.from({ length: count }, (_, i) => userItem(`u${from + i}`)),
    start: from,
    seq: 5,
    quoted: []
  })
  const heldAt = async (start: number): Promise<{ fake: ReturnType<typeof fakeDeps>; store: ReturnType<typeof createChatsStore> }> => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    store.ensureItems('c1')
    fake.chatItemsCalls[0].deferred.resolve(longPage(start, 2))
    await flush()
    return { fake, store }
  }

  it('a jump past what one request holds asks on, and adds every page at once', async () => {
    const { fake, store } = await heldAt(1000)
    store.loadOlder('c1', 'u20')
    fake.chatItemsCalls[1].deferred.resolve(longPage(400, 600))
    await flush()
    expect(store.getState().chatViews.c1.start).toBe(1000)
    expect(store.getState().loadingOlder.c1).toBe(true)
    expect(fake.chatItemsCalls[2]).toMatchObject({ before: 'u400', until: 'u20' })
    fake.chatItemsCalls[2].deferred.resolve(longPage(10, 390))
    await flush()
    const view = store.getState().chatViews.c1
    expect([view.start, view.items.length, view.items[0].id]).toEqual([10, 992, 'u10'])
    expect(new Set(view.items.map((i) => i.id)).size).toBe(992)
    expect(fake.chatItemsCalls).toHaveLength(3)
    expect(store.getState().loadingOlder.c1).toBeUndefined()
  })

  it('a jump keeps the pages it has when a later one fails, and stops when the server does not know the message', async () => {
    const a = await heldAt(1000)
    a.store.loadOlder('c1', 'u20')
    a.fake.chatItemsCalls[1].deferred.resolve(longPage(400, 600))
    await flush()
    a.fake.chatItemsCalls[2].deferred.reject(new Error('offline'))
    await flush()
    expect(a.store.getState().chatViews.c1.start).toBe(400)
    expect(a.store.getState().loadingOlder.c1).toBeUndefined()

    const b = await heldAt(1000)
    b.store.loadOlder('c1', 'gone')
    b.fake.chatItemsCalls[1].deferred.resolve(longPage(940, 60))
    await flush()
    expect(b.fake.chatItemsCalls).toHaveLength(2)
    expect(b.store.getState().chatViews.c1.start).toBe(940)
  })

  it('a jump stops asking once its chat shows another list', async () => {
    const { fake, store } = await heldAt(1000)
    store.loadOlder('c1', 'u20')
    store.deleteChat('c1')
    fake.chatItemsCalls[1].deferred.resolve(longPage(400, 600))
    await flush()
    expect(fake.chatItemsCalls).toHaveLength(2)
  })

  it('deleteChat removes only the exact 9 slices plus sync/loaded bookkeeping and leaves replies/sendNotices/loadingOlder/olderTried/naming/peerLive untouched', () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    const c1 = makeChat({ id: 'c1' })
    const c2 = makeChat({ id: 'c2' })
    store.upsertChat(c1)
    store.upsertChat(c2)
    store.chatCreated(c1)
    store.setDraft('c1', 'draft1')
    store.setDraft('c2', 'draft2')
    store.updateFiles('c1', () => readyFiles)
    store.updatePicks('c1', () => [makePick()])
    store.setSendError('c1', 'err1')
    const pending: PendingSend = { item: userItem('p1'), error: null }
    store.updatePending('c1', () => [pending])
    store.setToolsOpen('c1', true)
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 2 })

    // Slices that App's deleteChat intentionally leaves behind (pinned known behaviour)
    store.setReply('c1', 'a1')
    store.setSendNotice('c1', { text: 'Started', workflowId: 'w1', runId: 'r1' })
    store.setNaming('c1', true)
    store.recordOlderTried('c1', 2, 1)
    fake.pushChat({ chatId: 'c1', kind: 'peerAsk', key: 'k', agent: 'Bob@srv', state: 'working', pending: 0 })

    // Also start an older load on c1 so loadingOlder['c1'] is true
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 2,
      base: null,
      from: 5,
      items: [userItem('u5')],
      clearStreaming: false
    })
    store.loadOlder('c1')
    expect(store.getState().loadingOlder.c1).toBe(true)

    onChange.mockClear()
    const beforeDelete = store.getState()
    store.deleteChat('c1')

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(fake.onChatStopped).toHaveBeenCalledWith('c1')

    const s = store.getState()
    // Removed slices:
    expect(s.chats).toEqual([c2])
    expect(s.chatViews.c1).toBeUndefined()
    expect(s.drafts).toEqual({ c2: 'draft2' })
    expect(s.draftFiles.c1).toBeUndefined()
    expect(s.draftPicks.c1).toBeUndefined()
    expect(s.sendErrors.c1).toBeUndefined()
    expect(s.pendingSends.c1).toBeUndefined()
    expect(s.toolsOpen.c1).toBeUndefined()
    expect(s.approvals.c1).toBeUndefined()

    // Untouched slices keep their exact references and entries:
    expect(s.replies).toBe(beforeDelete.replies)
    expect(s.replies.c1).toBe('a1')
    expect(s.sendNotices).toBe(beforeDelete.sendNotices)
    expect(s.sendNotices.c1).toEqual({ text: 'Started', workflowId: 'w1', runId: 'r1' })
    expect(s.loadingOlder).toBe(beforeDelete.loadingOlder)
    expect(s.loadingOlder.c1).toBe(true)
    expect(s.naming).toBe(beforeDelete.naming)
    expect(s.naming.has('c1')).toBe(true)
    expect(s.peerLive).toBe(beforeDelete.peerLive)
    expect(s.peerLive.c1).toBeDefined()
    expect(store.olderTriedFor('c1', 2)).toBe(1)

    // loadedChats and itemSyncs were cleared: ensureItems('c1') now fetches again
    store.ensureItems('c1')
    expect(fake.chatItems).toHaveBeenLastCalledWith('c1')
    unsub()
  })

  it('reloadChatList replaces chats using the shared chatList gate without changing chatsLoaded', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.reloadChatList()
    store.reloadChatList()
    const latest = [makeChat({ id: 'c2' })]
    fake.listChatsPending[1].resolve(latest)
    await flush()

    expect(store.getState().chats).toBe(latest)
    expect(store.getState().chatsLoaded).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)

    // Older focus request ignored
    const afterLatest = store.getState()
    fake.listChatsPending[0].resolve([makeChat({ id: 'stale' })])
    await flush()
    expect(store.getState()).toBe(afterLatest)
    expect(onChange).toHaveBeenCalledTimes(1)
    unsub()
  })

  it('refreshNewGit writes only while newDraft.cwd still matches and clears on error', async () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.setNewDraft((prev) => ({ ...prev, cwd: '/repo-a' }))
    const pA = store.refreshNewGit('/repo-a')
    // User switches folder before /repo-a resolves
    store.setNewDraft((prev) => ({ ...prev, cwd: '/repo-b' }))
    const pB = store.refreshNewGit('/repo-b')

    fake.gitFolderCalls[0].deferred.resolve({ repo: true, worktree: false })
    await pA
    expect(store.getState().newGit).toBeNull()

    fake.gitFolderCalls[1].deferred.resolve({ repo: true, worktree: true })
    await pB
    expect(store.getState().newGit).toEqual({ cwd: '/repo-b', repo: true, worktree: true })

    // Error for current cwd sets newGit back to null
    const pErr = store.refreshNewGit('/repo-b')
    fake.gitFolderCalls[2].deferred.reject(new Error('nope'))
    await pErr
    expect(store.getState().newGit).toBeNull()
    unsub()
  })

  it('notifies subscribers once per compound action and handles failChat/beginSend/restoreSendDraft/writers', () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    store.upsertChat(makeChat({ id: 'c1', title: 'Alpha' }))
    store.setDraft('c1', 'hello')
    store.updateFiles('c1', () => readyFiles)
    store.updatePicks('c1', () => [makePick()])
    store.setReply('c1', 'a1')
    store.setSendError('c1', 'old err')
    store.setSendNotice('c1', { text: 'Started', workflowId: 'w1', runId: 'r1' })

    // beginSend updates pendingSends, clears error/notice/draft/files/picks/reply in ONE notification
    onChange.mockClear()
    const item = userItem('m1', 'hello')
    store.beginSend('c1', { asTask: false, text: 'hello', item, fromComposer: true, clearPicks: true })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(store.getState().pendingSends.c1).toEqual([{ item, error: null }])
    expect(store.getState().sendErrors.c1).toBeUndefined()
    expect(store.getState().sendNotices.c1).toBeUndefined()
    expect(store.getState().drafts.c1).toBe('')
    expect(store.getState().draftFiles.c1).toBe(emptyDraftFiles)
    expect(store.getState().draftPicks.c1).toBe(NO_PICKS)
    expect(store.getState().replies.c1).toBeUndefined()

    // restoreSendDraft restores all 4 in ONE notification
    onChange.mockClear()
    store.restoreSendDraft('c1', { text: 'hello', replyTo: 'a1', files: readyFiles, picks: [makePick()] })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(store.getState().drafts.c1).toBe('hello')
    expect(store.getState().replies.c1).toBe('a1')
    expect(store.getState().draftFiles.c1).toBe(readyFiles)
    expect(store.getState().draftPicks.c1).toEqual([makePick()])

    // failChat sets sendErrors and reports to error strip only when another chat is open
    onChange.mockClear()
    store.failChat('c1', 'Boom', 'c1')
    expect(store.getState().sendErrors.c1).toBe('Boom')
    expect(fake.onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledTimes(1)

    store.failChat('c1', 'Boom2', 'c2')
    expect(store.getState().sendErrors.c1).toBe('Boom2')
    expect(fake.onError).toHaveBeenCalledWith('Alpha: Boom2')
    expect(onChange).toHaveBeenCalledTimes(2)

    // chatCreated sets newChatView, upserts chat, leaves group mode in ONE notification
    store.enterGroupMode()
    onChange.mockClear()
    const created = makeChat({ id: 'c-new' })
    store.chatCreated(created)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(store.getState().chatViews['c-new']).toBe(newChatView)
    expect(store.getState().newDraft.mode).toBe('single')

    // draftsSnapshot includes both per-chat drafts and newDraft.text
    store.setNewDraft((prev) => ({ ...prev, text: 'new text' }))
    expect(store.draftsSnapshot()).toEqual({ c1: 'hello', new: 'new text' })
    unsub()
  })

  it('applies interleaved events in exact arrival order', () => {
    const fake = fakeDeps()
    const store = createChatsStore(fake.deps)
    const log: string[] = []
    const unsub = store.subscribe(() => {
      const s = store.getState()
      log.push(
        `chats:${s.chats.length}|items:${s.chatViews.c1?.items.length ?? -1}|stream:${s.chatViews.c1?.streaming ?? ''}|app:${s.approvals.c1 ?? 0}`
      )
    })

    fake.pushChat({ chatId: 'c1', kind: 'meta', meta: makeChat({ id: 'c1', inFlight: true }) })
    fake.pushChat({ chatId: 'c1', kind: 'delta', text: 'A' })
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 1 })
    fake.pushChat({
      chatId: 'c1',
      kind: 'items',
      seq: 1,
      base: null,
      from: 0,
      items: [userItem('u1')],
      clearStreaming: true
    })
    fake.pushChat({ chatId: 'c1', kind: 'approvals', pending: 0 })
    fake.pushChat({ chatId: 'c1', kind: 'meta', meta: makeChat({ id: 'c1', inFlight: false }) })

    expect(log).toEqual([
      'chats:1|items:-1|stream:|app:0',
      'chats:1|items:0|stream:A|app:0',
      'chats:1|items:0|stream:A|app:1',
      'chats:1|items:1|stream:|app:1',
      'chats:1|items:1|stream:|app:0',
      'chats:1|items:1|stream:|app:0'
    ])
    unsub()
  })
})
