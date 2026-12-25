import { chatSource, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { createHash, randomUUID } from 'node:crypto'
import {
  ASK_MAX_HOPS,
  ASK_PARALLEL,
  ASK_PER_TURN,
  ASK_REPLY_MAX,
  askedTitle,
  findAskTarget,
  peerAskedTitle
} from '@zumibot/shared/agentAsk'
import { PEER_TITLE_MAX, parsePeerHandle, type PeerAgent, type PeerAskBody, type PeerPoll, type PeerSideBody } from '@zumibot/shared/peers'
import { SIDE_LIMIT_TEXT, SIDE_TIMEOUT_TEXT, type SideQuestion } from '@zumibot/shared/btw'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import {
  capRefusal,
  engineCaps,
  engineOfAgent,
  isLocalAgent,
  isRemoteAgent,
  isUserOnlyAgent,
  LOCAL_REFUSALS,
  type Engine,
  type EngineCaps
} from '@zumibot/shared/engine'
import type { AgentSummary, AskedFrom, ChatPush } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'
import type { AskCall, AskOwner, SideAskCall } from './askIpc'
import type { InboundPeer, OutboundPeer } from '../peers/peerStore'
import type { PeerFinal } from '../peers/peerAsks'
import type { PeerCallEnd, PeerClient } from '../peers/peerClient'
import type { HeldAnswer } from '../peers/peerReplies'
import { REFUSAL, word, type PeerWho } from './askPrompt'

/** The chat a peer's ask made: found by peer, the asker's chat key and B. */
const isPeerChat = (c: { asked?: AskedFrom; agentName: string }, peerId: string, chatKey: string, name: string): boolean =>
  c.asked?.peer?.id === peerId && c.asked.chatKey === chatKey && c.agentName === name

/** A refusal's message is a fixed sentence the asking agent may read; nothing else ever goes in one. */
export class AskRefusal extends Error {}

export type AskedOutcome =
  | { kind: 'ok'; reply: string | null }
  | { kind: 'busy' }
  | { kind: 'stopped' }
  | { kind: 'limited'; resetsAt: number | null }
  | { kind: 'error' }

export interface AgentAsksDeps {
  agents(): Promise<AgentSummary[]>
  chats: Pick<ChatStore, 'list' | 'get' | 'create' | 'update'>
  run(
    chatId: string,
    o: {
      from: string
      message: string
      chain: string[]
      // Absent for a peer's ask: nothing on this server waits on it, so its cards are the owner's own.
      parent?: string
      signal: AbortSignal
      auto?: true
      peer?: AskedFrom['peer']
      // The chat's waiting-card count, on every change.
      onPending?: (n: number) => void
    }
  ): Promise<AskedOutcome>
  push(p: ChatPush): void
  side(
    chatId: string,
    o: { question: string; from: string; link: { chatId: string; entryId: string } | null; signal: AbortSignal }
  ): Promise<SideQuestion>
  /** What each engine can do (default engineCaps): a side question to an engine whose side questions are off is refused. */
  caps?(engine: Engine): EngineCaps
  /** What a peer's ask needs of this server (peers/peerStore); absent: no peer can ask. `freshFolder`: the scratch folder a peer's chat starts in, never one of the user's projects. */
  peerOwner?: { countAsk(id: string): Promise<boolean>; serverId(): Promise<string>; freshFolder(): Promise<string> }
  /** The servers this one may ask and the client that asks them (peers/peerClient); absent: a `name@label` handle is unknown. */
  peers?: { outbound(): Promise<OutboundPeer[]>; client: Pick<PeerClient, 'ask' | 'side'>; serverId(): Promise<string> }
  /**
   * Holds a reply for the owner's OK (peers/peerReplies): a pending card in the chat, until it is sent (maybe edited), declined
   * or the signal aborts. Absent: no reply that needs the OK can leave.
   */
  holdReply?(chatId: string, o: { to: string; text: string; agent: string; signal: AbortSignal }): Promise<HeldAnswer>
  /** What the peer asks of this chat wait on (one key per call, 0 when it ends), so the chat's waiting count and push include them. */
  remotePending?(chatId: string, key: string, n: number, agent?: string): void
}

/** A peer's agent as one safe plain line: control characters and runs of whitespace collapsed, cut to what the owner accepts. */
const peerTitle = (t: string): string =>
  t
    .replace(/[\u0000-\u001f\u007f\s]+/g, ' ')
    .trim()
    .slice(0, PEER_TITLE_MAX)

/** A peer call that ended before any reply, for the peer ask's live push. */
const endState = (f: PeerFinal | PeerCallEnd): 'done' | 'stopped' | 'failed' | 'limited' | 'busy' => ('state' in f ? f.state : 'failed')

interface TurnCount {
  asks: number
  running: number
}

/** Runs B for an `ask` call of A: checks the limits, finds or makes the A to B chat, runs one turn in it and turns the outcome into the tool's answer. */
export class AgentAsks {
  private readonly turns = new Map<string, TurnCount>()
  // Two asks to the same agent that start together must find one chat, not make two.
  private readonly making = new Map<string, Promise<string>>()
  // Running peer asks per inbound peer: ASK_PARALLEL applies to each peer, so one cannot starve the others.
  private readonly peerRunning = new Map<string, number>()
  private closed = false

  constructor(private readonly d: AgentAsksDeps) {}

  async ask(owner: AskOwner, call: AskCall, signal: AbortSignal): Promise<string> {
    if (chatSource(await this.d.chats.get(owner.chatId)) === 'private') throw new AskRefusal(PRIVATE_REFUSAL)
    // A side run may only side-question: a full ask from it would start work from an answer that must not change anything.
    if (owner.side) throw new AskRefusal(REFUSAL.sideRunAsk)
    const all = await this.d.agents()
    const caller = owner.agent()
    const handle = parsePeerHandle(call.agent)
    if (handle.label !== null) return this.askPeer(owner, call, caller, all, handle.name, handle.label, signal)
    const target = this.targetOf(all, caller, call.agent, await this.peerHandles())
    if (owner.chain.includes(target.name)) throw new AskRefusal(REFUSAL.inChain(target.name))
    if (owner.chain.length >= ASK_MAX_HOPS) throw new AskRefusal(REFUSAL.tooDeep)
    this.mustLoad(target)
    const count = this.claim(owner)

    let outcome: AskedOutcome
    try {
      const chatId = await this.chatFor(owner, caller, target.name)
      outcome = await this.d.run(chatId, {
        from: caller,
        message: call.message,
        chain: [...owner.chain, caller],
        parent: owner.chatId,
        signal,
        ...(owner.auto ? { auto: true as const } : {})
      })
    } catch (error) {
      if (error instanceof AskRefusal) throw error
      // The thrown text never reaches the agent: it may name a path.
      if (signal.aborted) throw new AskRefusal(REFUSAL.stopped(target.name))
      const now = findAskTarget(await this.d.agents().catch(() => all), target.name)
      throw new AskRefusal(now === null || now.error !== null ? REFUSAL.broken(target.name) : REFUSAL.failed(target.name))
    } finally {
      count.running--
    }
    switch (outcome.kind) {
      case 'ok':
        if (outcome.reply === null || outcome.reply === '') return REFUSAL.noText(target.name)
        return outcome.reply.length > ASK_REPLY_MAX ? outcome.reply.slice(0, ASK_REPLY_MAX) + REFUSAL.cut : outcome.reply
      case 'busy':
        throw new AskRefusal(REFUSAL.busy(target.name))
      case 'stopped':
        throw new AskRefusal(REFUSAL.stopped(target.name))
      case 'limited':
        throw new AskRefusal(REFUSAL.limited(target.name, outcome.resetsAt))
      case 'error':
        throw new AskRefusal(REFUSAL.failed(target.name))
    }
  }

  /** Asks B a quick side question about the A to B chat this source chat already has, and returns the answer text. Never makes a chat, and hop rules do not apply: B only answers. */
  async sideAsk(owner: AskOwner, call: SideAskCall, signal: AbortSignal): Promise<string> {
    if (chatSource(await this.d.chats.get(owner.chatId)) === 'private') throw new AskRefusal(PRIVATE_REFUSAL)
    const all = await this.d.agents()
    const caller = owner.agent()
    const handle = parsePeerHandle(call.agent)
    if (handle.label !== null) return this.sideAskPeer(owner, call, caller, all, handle.name, handle.label, signal)
    const target = this.targetOf(all, caller, call.agent, await this.peerHandles())
    this.mustLoad(target)
    // The fixed sentence, not a failed answer, while the target's engine has no side questions (a later probe kept them off).
    const engine = engineOfAgent(target)
    if (!(this.d.caps ?? engineCaps)(engine).btw) throw new AskRefusal(capRefusal(engine, 'btw'))
    const name = target.name
    const chat = (await this.d.chats.list()).find((c) => !c.asked?.peer && c.asked?.from === owner.chatId && c.agentName === name)
    if (!chat) throw new AskRefusal(REFUSAL.noConversation(name))
    // askFrom links B's entry before it looks at the signal, so a stale call must never reach it.
    if (signal.aborted) throw new AskRefusal(REFUSAL.sideStopped(name))
    const count = this.claim(owner)

    let entry: SideQuestion
    try {
      entry = await this.d.side(chat.id, { question: call.question, from: caller, link: owner.side ?? null, signal })
    } catch (error) {
      // The thrown text never reaches the agent: it may name a path.
      if (signal.aborted) throw new AskRefusal(REFUSAL.sideStopped(name))
      throw new AskRefusal(error instanceof Error && error.message === SIDE_LIMIT_TEXT ? REFUSAL.sideLimit(name) : REFUSAL.sideFailed(name))
    } finally {
      count.running--
    }
    switch (entry.state) {
      case 'done':
        // A normal result, like `ask`'s noText: the question was answered, with nothing.
        if (entry.answer.trim() === '') return REFUSAL.sideNoText(name)
        return entry.answer.length > ASK_REPLY_MAX ? entry.answer.slice(0, ASK_REPLY_MAX) + REFUSAL.cut : entry.answer
      case 'stopped':
        throw new AskRefusal(REFUSAL.sideStopped(name))
      case 'error':
        throw new AskRefusal(entry.error === SIDE_TIMEOUT_TEXT ? REFUSAL.sideTimeout(name) : REFUSAL.sideFailed(name))
      // askFrom resolves only once the entry has ended.
      default:
        throw new AskRefusal(REFUSAL.sideFailed(name))
    }
  }

  /**
   * Runs the turn a peer server's agent asked of one of this server's agents, in a chat of its own (one per peer, asker chat and
   * agent). The same checks as `ask`, with the peer's exposed list, its daily cap and its own parallel count. Never throws:
   * every end is a PeerFinal, and no thrown text (it may name a path) goes back. The signal stops B's turn, as `ask`'s does.
   */
  async runForPeer(
    peer: InboundPeer,
    body: PeerAskBody,
    signal: AbortSignal,
    onState: (s: { state: 'working' | 'waiting'; pending: number; chatId?: string }) => void
  ): Promise<PeerFinal> {
    const own = this.d.peerOwner
    if (this.closed) return { state: 'stopped' }
    if (!own) return { state: 'failed' }
    let release: (() => void) | null = null
    try {
      const all = await this.d.agents()
      const found = this.peerTarget(peer, all, body.agent)
      if ('refusal' in found) return found
      const target = found.target
      // Qualified like the incoming entries, so the same name on two servers is two agents and a loop still shows.
      const serverId = await own.serverId()
      if (body.chain.includes(`${target.name}@${serverId}`)) return { refusal: 'inChain' }
      // The chain holds the asker too (qualified), so it is one longer than a local owner's chain at the same depth.
      if (body.chain.length > ASK_MAX_HOPS) return { refusal: 'tooDeep' }
      if (body.auto === true && !peer.auto) return { refusal: 'unattended' }
      release = this.claimPeer(peer.id)
      if (!release) return { state: 'busy' }
      // After the cheap refusals and the parallel check, so only an ask that will run uses one of the day's.
      if (!(await own.countAsk(peer.id))) return { refusal: 'cap' }
      const by = word(body.from.agent)
      const chatId = await this.peerChatFor(peer, body, by, target.name, own)
      onState({ state: 'working', pending: 0, chatId })
      const outcome = await this.d.run(chatId, {
        from: by,
        message: body.message,
        chain: [...body.chain],
        signal,
        // A server that is not the user's own never gets an attended turn.
        ...(!peer.mine || body.auto === true ? { auto: true as const } : {}),
        peer: { id: peer.id, label: peer.label, mine: peer.mine },
        onPending: (n) => onState({ state: n > 0 ? 'waiting' : 'working', pending: n, chatId })
      })
      switch (outcome.kind) {
        case 'ok': {
          if (outcome.reply === null || outcome.reply === '')
            return await this.heldReply(peer, chatId, REFUSAL.noText(target.name), target.name, signal, onState)
          // The wire caps a reply at ASK_REPLY_MAX in all, so the note is inside that.
          const reply =
            outcome.reply.length > ASK_REPLY_MAX ? outcome.reply.slice(0, ASK_REPLY_MAX - REFUSAL.cut.length) + REFUSAL.cut : outcome.reply
          return await this.heldReply(peer, chatId, reply, target.name, signal, onState)
        }
        case 'busy':
          return { state: 'busy' }
        case 'stopped':
          return { state: 'stopped' }
        case 'limited':
          return { state: 'limited', resetsAt: outcome.resetsAt }
        default:
          return { state: 'failed' }
      }
    } catch {
      if (signal.aborted) return { state: 'stopped' }
      const now = await this.d.agents().catch(() => null)
      const gone = now && this.peerTarget(peer, now, body.agent)
      return gone && 'refusal' in gone && gone.refusal === 'broken' ? { refusal: 'broken' } : { state: 'failed' }
    } finally {
      release?.()
    }
  }

  /** A quick side question from a peer's agent to B, about the chat that peer's ask made: the answer, or the end it met. Never makes a chat. */
  async sideForPeer(
    peer: InboundPeer,
    body: PeerSideBody,
    signal: AbortSignal,
    // Called once the checks have passed and the question is about to run (the audit row is written here, not for a refusal).
    onAccepted?: (chatId: string) => void,
    // While the answer waits for the owner's OK: the asker's poll reads waiting.
    onState?: (s: { state: 'working' | 'waiting'; pending: number; chatId?: string }) => void
  ): Promise<PeerFinal> {
    if (this.closed) return { state: 'stopped' }
    let release: (() => void) | null = null
    try {
      const found = this.peerTarget(peer, await this.d.agents(), body.agent)
      if ('refusal' in found) return found
      const target = found.target
      const engine = engineOfAgent(target)
      if (!(this.d.caps ?? engineCaps)(engine).btw) return { state: 'failed' }
      const chat = (await this.d.chats.list()).find((c) => isPeerChat(c, peer.id, body.from.chatKey, target.name))
      if (!chat) return { refusal: 'noConversation' }
      if (signal.aborted) return { state: 'stopped' }
      release = this.claimPeer(peer.id)
      if (!release) return { state: 'busy' }
      onAccepted?.(chat.id)
      const entry = await this.d.side(chat.id, { question: body.question, from: word(body.from.agent), link: null, signal })
      switch (entry.state) {
        case 'done': {
          if (entry.answer.trim() === '')
            return await this.heldReply(peer, chat.id, REFUSAL.sideNoText(target.name), target.name, signal, onState)
          const reply =
            entry.answer.length > ASK_REPLY_MAX ? entry.answer.slice(0, ASK_REPLY_MAX - REFUSAL.cut.length) + REFUSAL.cut : entry.answer
          return await this.heldReply(peer, chat.id, reply, target.name, signal, onState)
        }
        case 'stopped':
          return { state: 'stopped' }
        default:
          return { state: 'failed' }
      }
    } catch (error) {
      if (signal.aborted) return { state: 'stopped' }
      // The open-question limit is the one thrown text that means busy; no other text goes back.
      return error instanceof Error && error.message === SIDE_LIMIT_TEXT ? { state: 'busy' } : { state: 'failed' }
    } finally {
      release?.()
    }
  }

  /**
   * A done reply for a peer: sent as it is when the owner let that peer send without the OK, else held on a card in the
   * asked chat until the owner sends it (as edited, maybe), declines it, or the ask is stopped.
   */
  private async heldReply(
    peer: InboundPeer,
    chatId: string,
    reply: string,
    agent: string,
    signal: AbortSignal,
    onState?: (s: { state: 'working' | 'waiting'; pending: number; chatId?: string }) => void
  ): Promise<PeerFinal> {
    if (chatSource(await this.d.chats.get(chatId)) === 'private') return { state: 'failed' }
    if (peer.sendWithoutOk) return { state: 'done', reply }
    // No hold wired: the reply must not leave without the OK, so it ends here.
    if (!this.d.holdReply) return { state: 'failed' }
    onState?.({ state: 'waiting', pending: 1, chatId })
    const a = await this.d.holdReply(chatId, { to: peer.label, text: reply, agent, signal })
    if ('send' in a) return { state: 'done', reply: a.send }
    return 'declined' in a ? { refusal: 'declined' } : { state: 'stopped' }
  }

  /** The target a peer may ask: on its exposed list, loadable, not Zumi Bot and not a remote agent. An unlisted name is not told apart from a missing one. */
  private peerTarget(
    peer: InboundPeer,
    all: AgentSummary[],
    handle: string
  ): { target: AgentSummary } | { refusal: 'notExposed' | 'unknown' | 'broken' } {
    const wanted = handle.trim().toLowerCase()
    if (wanted === ZUMI_BOT_NAME.toLowerCase()) return { refusal: 'notExposed' }
    // From the exposed set by exact name: two files may differ only in case, and the first case-insensitive match may be the unexposed one.
    const target = all.find((a) => a.name.toLowerCase() === wanted && peer.agents.includes(a.name))
    if (!target) return peer.agents.some((n) => n.toLowerCase() === wanted) ? { refusal: 'unknown' } : { refusal: 'notExposed' }
    // The message and the chat would leave this machine again, and the user never chose that agent for it.
    if (isUserOnlyAgent(target, this.d.caps)) return { refusal: 'notExposed' }
    if (target.error !== null) return { refusal: 'broken' }
    return { target }
  }

  /** One more running call of this peer, or null at ASK_PARALLEL. Counted before any await: calls that start together see each other. */
  private claimPeer(id: string): (() => void) | null {
    const n = this.peerRunning.get(id) ?? 0
    if (n >= ASK_PARALLEL) return null
    this.peerRunning.set(id, n + 1)
    return () => {
      const left = (this.peerRunning.get(id) ?? 1) - 1
      if (left <= 0) this.peerRunning.delete(id)
      else this.peerRunning.set(id, left)
    }
  }

  /** The chat of one peer's asker chat and B, made on its first ask. Concurrent asks share one `making` promise, as `chatFor`'s do. */
  private peerChatFor(
    peer: InboundPeer,
    body: PeerAskBody,
    by: string,
    name: string,
    own: NonNullable<AgentAsksDeps['peerOwner']>
  ): Promise<string> {
    const key = `peer\n${peer.id}\n${body.from.chatKey}\n${name}`
    const pending = this.making.get(key)
    if (pending) return pending
    const job = (async (): Promise<string> => {
      const existing = (await this.d.chats.list()).find((c) => isPeerChat(c, peer.id, body.from.chatKey, name))
      if (existing) return existing.id
      // A fresh scratch folder: the asker is a stranger to this machine's projects.
      const made = await this.d.chats.create(name, await own.freshFolder())
      const meta = await this.d.chats.update(made.id, {
        asked: {
          by,
          // Only a server of the user's own may link back to its chat; any other learns nothing of it.
          from: peer.mine ? (body.from.chatId ?? '') : '',
          fromTitle: peer.mine ? (body.from.chatTitle ?? '') : '',
          chain: [...body.chain],
          peer: { id: peer.id, label: peer.label, mine: peer.mine },
          chatKey: body.from.chatKey
        },
        title: peerAskedTitle(by, peer.label, { mine: peer.mine, chatTitle: body.from.chatTitle, message: body.message })
      })
      this.d.push({ chatId: meta.id, kind: 'meta', meta })
      return meta.id
    })()
    this.making.set(key, job)
    const clear = () => {
      if (this.making.get(key) === job) this.making.delete(key)
    }
    job.then(clear, clear)
    return job
  }

  /** The peer and its agent for `name@label`, from the last agent list; an unknown label or name is `unknown`, listing every handle. */
  private async peerOf(
    all: AgentSummary[],
    caller: string,
    name: string,
    label: string
  ): Promise<{ peer: OutboundPeer; agent: PeerAgent; who: PeerWho }> {
    const peers = this.d.peers
    const list = peers ? await peers.outbound().catch(() => []) : []
    const peer = list.find((p) => p.label === label)
    const wanted = name.trim().toLowerCase()
    const agent = peer?.agents.find((a) => a.name.toLowerCase() === wanted && a.name !== ZUMI_BOT_NAME)
    if (!peer || !agent) {
      const handles = list.flatMap((p) => p.agents.filter((a) => a.name !== ZUMI_BOT_NAME).map((a) => `${a.name}@${p.label}`))
      throw new AskRefusal(REFUSAL.unknown(this.handlesOf(all, caller, handles)))
    }
    return { peer, agent, who: { name: agent.name, label: peer.label } }
  }

  /** The id this server gives the asker's chat: stable per chat, and it shows the owner nothing else of this server. */
  private chatKeyOf(serverId: string, chatId: string): string {
    return createHash('sha256').update(`${serverId}:${chatId}`).digest('hex').slice(0, 32)
  }

  /** `ask` for `name@label`: the call goes to the paired server through the client and its end becomes the tool's answer. */
  private async askPeer(
    owner: AskOwner,
    call: AskCall,
    caller: string,
    all: AgentSummary[],
    name: string,
    label: string,
    signal: AbortSignal
  ): Promise<string> {
    if (chatSource(await this.d.chats.get(owner.chatId)) === 'private') throw new AskRefusal(PRIVATE_REFUSAL)
    const { peer, agent, who } = await this.peerOf(all, caller, name, label)
    const peers = this.d.peers!
    // The chain sent holds the asker too, so it is one longer than the owner's; the owner's cap is the same.
    if (owner.chain.length >= ASK_MAX_HOPS) throw new AskRefusal(REFUSAL.tooDeep)
    // A stale call must not spend one of the turn's asks.
    if (signal.aborted) throw new AskRefusal(REFUSAL.stopped(who))
    const count = this.claim(owner)
    // One key per call: the client makes the ask id itself, and a chat may have several calls waiting.
    const key = randomUUID()
    const handle = `${agent.name}@${peer.label}`
    let peerChatId: string | undefined
    const waiting = (n: number) => this.d.remotePending?.(owner.chatId, key, n, caller)
    const live = (state: PeerPoll['state'], pending: number) =>
      this.d.push({ chatId: owner.chatId, kind: 'peerAsk', key, agent: handle, state, pending, ...(peerChatId ? { peerChatId } : {}) })
    let end: PeerFinal | PeerCallEnd
    try {
      const serverId = await peers.serverId()
      const chatKey = this.chatKeyOf(serverId, owner.chatId)
      // A server that is not the user's own learns nothing of the chat.
      const from: PeerAskBody['from'] = { agent: caller, chatKey }
      if (peer.mine) {
        from.chatId = owner.chatId
        from.chatTitle = peerTitle((await this.d.chats.get(owner.chatId).catch(() => null))?.title ?? '')
      }
      // Entries from an earlier hop already name their server; ours get this one's.
      const chain = [...owner.chain, caller].map((e) => (e.includes('@') ? e : `${e}@${serverId}`))
      end = await peers.client.ask(
        peer.id,
        { agent: agent.name, message: call.message, from, chain, ...(owner.auto ? { auto: true as const } : {}) },
        signal,
        (p) => {
          if (p.chatId) peerChatId = p.chatId
          waiting(p.state === 'waiting' ? Math.max(p.pending, 1) : 0)
          live(p.state, p.pending)
        }
      )
    } catch {
      // The thrown text never reaches the agent: it may name a path.
      end = signal.aborted ? { state: 'stopped' } : { state: 'failed' }
    } finally {
      count.running--
      waiting(0)
    }
    live(endState(end), 0)
    return this.peerAnswer(end, who, false)
  }

  /** `sideAsk` for `name@label`: the same, with no chain and no live state (a side question has no cards). */
  private async sideAskPeer(
    owner: AskOwner,
    call: SideAskCall,
    caller: string,
    all: AgentSummary[],
    name: string,
    label: string,
    signal: AbortSignal
  ): Promise<string> {
    if (chatSource(await this.d.chats.get(owner.chatId)) === 'private') throw new AskRefusal(PRIVATE_REFUSAL)
    const { peer, agent, who } = await this.peerOf(all, caller, name, label)
    if (signal.aborted) throw new AskRefusal(REFUSAL.sideStopped(who))
    const count = this.claim(owner)
    let end: PeerFinal | PeerCallEnd
    try {
      const chatKey = this.chatKeyOf(await this.d.peers!.serverId(), owner.chatId)
      end = await this.d.peers!.client.side(
        peer.id,
        { agent: agent.name, question: call.question, from: { agent: caller, chatKey } },
        signal
      )
    } catch {
      end = signal.aborted ? { state: 'stopped' } : { state: 'failed' }
    } finally {
      count.running--
    }
    return this.peerAnswer(end, who, true)
  }

  /** A peer call's end as the tool's answer (the reply) or a refusal with a fixed sentence; the owner's own wording never passes. */
  private peerAnswer(end: PeerFinal | PeerCallEnd, who: PeerWho, side: boolean): string {
    const label = who.label
    if ('gone' in end) throw new AskRefusal(REFUSAL.peerGone(label))
    if ('revoked' in end) throw new AskRefusal(REFUSAL.peerRefused(label))
    if ('version' in end) throw new AskRefusal(REFUSAL.peerVersion(label))
    if ('refusal' in end) {
      switch (end.refusal) {
        case 'restarted':
          throw new AskRefusal(REFUSAL.peerRestarted(label))
        case 'declined':
          throw new AskRefusal(REFUSAL.peerDeclined(label))
        case 'cap':
          throw new AskRefusal(REFUSAL.peerCap(label))
        case 'unattended':
          throw new AskRefusal(REFUSAL.peerUnattended(label))
        case 'notExposed':
        case 'unknown':
          throw new AskRefusal(REFUSAL.peerRefused(label))
        case 'inChain':
          throw new AskRefusal(REFUSAL.inChain(who))
        case 'tooDeep':
          throw new AskRefusal(REFUSAL.tooDeep)
        case 'busy':
          throw new AskRefusal(side ? REFUSAL.sideLimit(who) : REFUSAL.busy(who))
        case 'noConversation':
          throw new AskRefusal(REFUSAL.noConversation(who))
        case 'broken':
          throw new AskRefusal(REFUSAL.broken(who))
      }
    }
    switch (end.state) {
      case 'done':
        if (end.reply === '') return side ? REFUSAL.sideNoText(who) : REFUSAL.noText(who)
        return end.reply.length > ASK_REPLY_MAX ? end.reply.slice(0, ASK_REPLY_MAX) + REFUSAL.cut : end.reply
      case 'busy':
        throw new AskRefusal(side ? REFUSAL.sideLimit(who) : REFUSAL.busy(who))
      case 'stopped':
        throw new AskRefusal(side ? REFUSAL.sideStopped(who) : REFUSAL.stopped(who))
      case 'limited':
        throw new AskRefusal(REFUSAL.limited(who, end.resetsAt))
      case 'failed':
        throw new AskRefusal(side ? REFUSAL.sideFailed(who) : REFUSAL.failed(who))
    }
  }

  /** The target of a call, shared by ask and sideAsk: unknown, Zumi Bot, the caller itself and a remote agent are refused alike. */
  private targetOf(all: AgentSummary[], caller: string, handle: string, peerHandles: string[] = []): AgentSummary {
    const target = findAskTarget(all, handle)
    if (!target) throw new AskRefusal(REFUSAL.unknown(this.handlesOf(all, caller, peerHandles)))
    if (target.name === ZUMI_BOT_NAME) throw new AskRefusal(REFUSAL.zumiBot)
    if (target.name === caller) throw new AskRefusal(REFUSAL.self)
    // The message and the chat would leave this machine, and the user never chose that agent for it.
    if (isLocalAgent(target)) throw new AskRefusal(LOCAL_REFUSALS.userOnly(target.name))
    if (isRemoteAgent(target, this.d.caps)) throw new AskRefusal(REFUSAL.remote(target.name))
    return target
  }

  /** What the caller may ask: the loadable agents here (a broken one is named as broken, and never offered) and each paired server's, sorted. */
  private handlesOf(all: AgentSummary[], caller: string, peerHandles: string[]): string[] {
    return all
      .filter((a) => a.error === null && a.name !== ZUMI_BOT_NAME && a.name !== caller && !isUserOnlyAgent(a, this.d.caps))
      .map((a) => a.name)
      .concat(peerHandles)
      .sort()
  }

  /** Every `name@label` of the paired servers' last agent lists; never fails (the list is only a hint in a refusal). */
  private async peerHandles(): Promise<string[]> {
    if (!this.d.peers) return []
    const list = await this.d.peers.outbound().catch(() => [])
    return list.flatMap((p) => p.agents.filter((a) => a.name !== ZUMI_BOT_NAME).map((a) => `${a.name}@${p.label}`))
  }

  private mustLoad(target: AgentSummary): void {
    if (target.error !== null) throw new AskRefusal(REFUSAL.broken(target.name))
  }

  /** Checks the turn's limits and counts one more running call; the caller releases `running`. */
  private claim(owner: AskOwner): TurnCount {
    const count = this.turns.get(owner.turn) ?? { asks: 0, running: 0 }
    if (count.asks >= ASK_PER_TURN) throw new AskRefusal(REFUSAL.perTurn)
    if (count.running >= ASK_PARALLEL) throw new AskRefusal(REFUSAL.parallel)
    if (this.closed) throw new AskRefusal(REFUSAL.stopping)
    // Counted before the first await: asks that start together must all see each other.
    count.asks++
    count.running++
    this.turns.set(owner.turn, count)
    return count
  }

  /** The turn is over: forget its counters. */
  endTurn(turn: string): void {
    this.turns.delete(turn)
  }

  close(): void {
    this.closed = true
  }

  /** The A to B chat for this source chat and agent, made on the first ask; refuses as stopped when the source chat is gone. */
  private chatFor(owner: AskOwner, by: string, name: string): Promise<string> {
    const key = `${owner.chatId}\n${name}`
    const pending = this.making.get(key)
    if (pending) return pending
    const job = (async (): Promise<string> => {
      try {
        return await this.findOrMake(owner, by, name)
      } catch (error) {
        // A store failure names a path; the agent only gets a fixed sentence.
        throw error instanceof AskRefusal ? error : new AskRefusal(REFUSAL.failed(name))
      }
    })()
    this.making.set(key, job)
    const clear = () => {
      if (this.making.get(key) === job) this.making.delete(key)
    }
    job.then(clear, clear)
    return job
  }

  private async findOrMake(owner: AskOwner, by: string, name: string): Promise<string> {
    const existing = (await this.d.chats.list()).find((c) => !c.asked?.peer && c.asked?.from === owner.chatId && c.agentName === name)
    if (existing) return existing.id
    const source = await this.d.chats.get(owner.chatId)
    if (!source) throw new AskRefusal(REFUSAL.stopped(name))
    const made = await this.d.chats.create(name, source.cwd)
    const meta = await this.d.chats.update(made.id, {
      asked: { by, from: owner.chatId, fromTitle: source.title, chain: [...owner.chain] },
      title: askedTitle(by, source.title),
      ...(source.worktree ? { worktree: source.worktree } : {})
    })
    this.d.push({ chatId: meta.id, kind: 'meta', meta })
    return meta.id
  }
}
