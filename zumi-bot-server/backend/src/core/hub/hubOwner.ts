import { EventEmitter } from 'node:events'
import {
  HUB_CAPS,
  HUB_SERVED,
  HUB_V,
  type HubAgentAnswer,
  type HubAgentBody,
  type HubAssignee,
  type HubCallBody,
  type HubInfo,
  type HubTaskReport,
  type HubTasksAnswer
} from '@zumibot/shared/hub'
import { givableAgents } from '@zumibot/shared/givable'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { InboundPeer } from '../peers/peerStore'
import type { TodoService } from '../todos/todoService'
import { parseTodoWire } from '../todos/todoTools'

// The hub's side of the board for paired servers marked mine (docs/architecture/hub.md). Every call names the inbound
// peer the bearer token belongs to: its agents are `name@<label>` here, its chats keep their own ids (UUIDs, which never
// meet a chat of this server), and it can only report on and take messages for the cards its own chats work on.

export interface HubOwnerDeps {
  todos: Pick<
    TodoService,
    | 'agentList'
    | 'agentAdd'
    | 'agentCheck'
    | 'agentRemove'
    | 'agentEdit'
    | 'agentAskUser'
    | 'agentReview'
    | 'agentComment'
    | 'card'
    | 'note'
    | 'markSeen'
    | 'settle'
    | 'endTurn'
    | 'touch'
    | 'peerTasks'
    | 'peerTaskStarted'
    | 'peerTaskRunning'
    | 'peerTaskEnded'
    | 'peerAck'
  >
  /** One of this server's own `todos:*` RPC methods, with its own validators (late: the handlers are built after this). */
  call(method: string, args: unknown[]): Promise<unknown>
  agents(): Promise<AgentSummary[]>
  /** Where a new chat of the agent would start here. */
  folderOf(agent: string): Promise<string | null>
  links: PeerChatLinks
}

/** A message the caller may show: the hub's own plain sentences only (a store error can name a path). */
const SAFE = /^[A-Za-z0-9 .,:;'"(){}?!@_-]{1,300}$/
export const hubErrorText = (e: unknown): string =>
  e instanceof Error && SAFE.test(e.message) && !/^[A-Z]+:/.test(e.message) ? e.message : 'The hub could not do that.'

/**
 * The cards a paired server's chats work on or comment for, by that chat's id: the hub has no meta for a chat on another
 * server, and the board's rules read the card from it (`TodoService.cardOf`, the task note). Kept small and in memory;
 * every call carries the link again, so a restart loses nothing.
 */
export class PeerChatLinks {
  private readonly map = new Map<string, { task?: string; comments?: string }>()
  constructor(private readonly max = 2000) {}

  set(chatId: string, link: { task?: string; comments?: string }): void {
    this.map.delete(chatId)
    this.map.set(chatId, { ...link })
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!)
  }

  /** A meta just good enough for the board's rules; null for a chat no paired server named. */
  meta(chatId: string): ChatMeta | null {
    const l = this.map.get(chatId)
    if (!l) return null
    return {
      id: chatId,
      ...(l.task ? { task: { todoId: l.task } } : {}),
      ...(l.comments ? { cardComments: { todoId: l.comments } } : {})
    } as ChatMeta
  }
}

export class HubOwner {
  private readonly wake = new EventEmitter()
  // Bumped on every board change (also at an unchanged rev), so a long-poll wakes for a task's own change too.
  private tick = 0
  // What each paired server offers to take cards, as it last reported it (memory: it reports again at its start).
  private readonly offered = new Map<string, HubAssignee[]>()
  // Each paired server's long-polls held now, and when its last one ended: whether it is there to take a relayed call.
  private readonly polls = new Map<string, { held: number; endedAt: number }>()

  constructor(
    private readonly d: HubOwnerDeps,
    readonly bootId: string
  ) {
    this.wake.setMaxListeners(0)
  }

  /** The board changed here: every held long-poll answers. */
  changed(): void {
    this.tick++
    this.wake.emit('tick')
  }

  info(peer: InboundPeer): HubInfo {
    return { v: HUB_V, modules: [...HUB_SERVED], you: peer.label }
  }

  async call(body: HubCallBody): Promise<{ v: number; result?: unknown; error?: string }> {
    // A chat the caller names (its panel's add, its list) is its own: the board's chat check must find it.
    const chatArg = body.method === 'add' || body.method === 'list' ? body.args[body.method === 'add' ? 1 : 0] : null
    if (typeof chatArg === 'string') this.d.links.set(chatArg, {})
    if (body.method === 'create') {
      const input = body.args[0] as { chatId?: unknown } | null
      if (input && typeof input.chatId === 'string') this.d.links.set(input.chatId, {})
    }
    try {
      const result = await this.d.call(`todos:${body.method}`, body.args)
      return { v: HUB_V, ...(result === undefined ? {} : { result }) }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  async agent(peer: InboundPeer, body: HubAgentBody): Promise<HubAgentAnswer & { error?: string }> {
    const agent = `${body.agent}@${peer.label}`
    // Turn keys of two servers never meet: each is the peer's own id plus its turn.
    const turn = `${peer.id}:${body.turn}`
    this.d.links.set(body.chatId, body.link)
    const t = this.d.todos
    try {
      switch (body.op) {
        case 'tool': {
          const call = parseTodoWire(body.args.call)
          const label = typeof body.args.label === 'string' ? body.args.label.slice(0, 200) : ''
          const text = await (async (): Promise<string> => {
            switch (call.op) {
              case 'list':
                return t.agentList(body.chatId, agent)
              case 'add':
                return t.agentAdd(body.chatId, agent, turn, label, call.items)
              case 'check':
                return t.agentCheck(body.chatId, agent, turn, call.ids, call.done)
              case 'remove':
                return t.agentRemove(body.chatId, agent, turn, call.ids)
              case 'edit':
                return t.agentEdit(body.chatId, agent, turn, call.items)
              case 'ask_user':
                return t.agentAskUser(
                  body.chatId,
                  agent,
                  turn,
                  call.questions.map((q) => ({ text: q.question, options: q.options })),
                  call.id
                )
              case 'ready_for_review':
                return t.agentReview(body.chatId, agent, turn, call.summary, call.id)
              case 'comment':
                return t.agentComment(body.chatId, agent, turn, call.id, call.text)
              default:
                // get_files and the watch tools run on the caller's own server.
                throw new Error('Not available on the hub')
            }
          })()
          return { v: HUB_V, text, touch: t.touch(turn) }
        }
        case 'card':
          return { v: HUB_V, item: await t.card(String(body.args.id ?? '')) }
        case 'note': {
          const r = await t.note(body.chatId, agent, { force: body.args.force === true, asked: body.args.asked === true })
          return { v: HUB_V, text: r.text, rev: r.rev }
        }
        case 'markSeen':
          if (typeof body.args.rev === 'number' && Number.isInteger(body.args.rev)) await t.markSeen(body.chatId, agent, body.args.rev)
          return { v: HUB_V }
        case 'settle':
          await t.settle(body.chatId, turn, typeof body.args.itemId === 'string' ? body.args.itemId : null)
          return { v: HUB_V }
        case 'endTurn':
          t.endTurn(turn)
          return { v: HUB_V }
        case 'agents':
          this.offered.set(peer.id, offeredOf(body.args.agents))
          return { v: HUB_V }
      }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  async tasks(peer: InboundPeer): Promise<HubTasksAnswer> {
    const { rev, cards } = await this.d.todos.peerTasks(peer.label)
    const outbox = cards.flatMap((c) =>
      c.task?.peer === peer.id ? (c.outbox ?? []).map((m) => ({ id: m.id, chatId: c.task!.chatId, text: m.text, at: m.at })) : []
    )
    return { v: HUB_V, rev, cards, outbox }
  }

  async report(peer: InboundPeer, r: HubTaskReport): Promise<void> {
    if (r.event === 'started') {
      const card = await this.d.todos.card(r.todoId).catch(() => null)
      // Only a card given to one of the caller's own agents.
      if (!card?.assignee?.endsWith(`@${peer.label}`)) return
      return this.d.todos.peerTaskStarted(peer.id, r.todoId, card.assignee, r.chatId)
    }
    if (r.event === 'running') return this.d.todos.peerTaskRunning(peer.id, r.chatId)
    return this.d.todos.peerTaskEnded(peer.id, r.chatId, r.outcome ?? 'error')
  }

  ack(peer: InboundPeer, ids: string[]): Promise<void> {
    return this.d.todos.peerAck(peer.id, ids)
  }

  /** Answers when the board changed since `since`, at once if it already has, else after a change or `wait` seconds. */
  async changes(since: number, wait: number, signal?: AbortSignal, label?: string): Promise<{ v: number; tick: number; bootId: string }> {
    const poll = label ? (this.polls.get(label) ?? { held: 0, endedAt: 0 }) : null
    if (label && poll) this.polls.set(label, poll)
    const answer = () => {
      if (poll) poll.endedAt = Date.now()
      return { v: HUB_V, tick: this.tick, bootId: this.bootId }
    }
    if (since !== this.tick) return answer()
    const ms = Math.max(0, Math.min(HUB_CAPS.waitS, Number.isFinite(wait) ? wait : 0)) * 1000
    if (ms === 0) return answer()
    if (poll) poll.held++
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.wake.off('tick', done)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      this.wake.on('tick', done)
      signal?.addEventListener('abort', done, { once: true })
    })
    if (poll) poll.held--
    return answer()
  }

  /** Whether the paired server `label` polls for changes now (one held, or one ended in the last `graceMs`). */
  online(label: string, graceMs = 30_000): boolean {
    const p = this.polls.get(label)
    return !!p && (p.held > 0 || Date.now() - p.endedAt < graceMs)
  }

  /** The hub agents a paired server may give a card to: the ones exposed to it, that can take a card. */
  async assignees(peer: InboundPeer): Promise<HubAssignee[]> {
    const exposed = new Set(peer.agents)
    const out: HubAssignee[] = []
    for (const a of givableAgents(await this.d.agents()).filter((x) => exposed.has(x.name) && !x.remoteHost)) {
      out.push({ name: a.name, color: a.color, icon: a.icon, folder: await this.d.folderOf(a.name).catch(() => null) })
    }
    return out
  }

  /** What a paired server offered, by its label (`name@label`, as this server's board names them). */
  offeredBy(peers: readonly InboundPeer[]): HubAssignee[] {
    return peers.flatMap((p) => (p.mine ? (this.offered.get(p.id) ?? []).map((a) => ({ ...a, name: `${a.name}@${p.label}` })) : []))
  }

  /** `name@label` is an agent that server offered. */
  peerAgent(peers: readonly InboundPeer[], assignee: string): { label: string } | { error: string } | null {
    const at = assignee.lastIndexOf('@')
    if (at <= 0) return null
    const label = assignee.slice(at + 1)
    const peer = peers.find((p) => p.label === label)
    if (!peer) return null
    if (!peer.mine) return { error: `${label} is not marked as your own server, so it can't take cards.` }
    const name = assignee.slice(0, at)
    const offered = this.offered.get(peer.id)
    if (!offered) return { error: `${label} has not said which agents it offers yet. Open ZumiBot there, then try again.` }
    if (!offered.some((a) => a.name === name)) return { error: `${label} has no agent named ${name} that can take a card.` }
    return { label }
  }
}

function offeredOf(v: unknown): HubAssignee[] {
  if (!Array.isArray(v)) return []
  const name = /^[A-Za-z0-9_.-]{1,60}$/
  const short = (x: unknown): string | null => (typeof x === 'string' && x.length <= 100 && !/[\u0000-\u001f]/.test(x) ? x : null)
  return v
    .slice(0, HUB_CAPS.agentsMax)
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object' && typeof (a as { name?: unknown }).name === 'string')
    .filter((a) => name.test(a.name as string))
    .map((a) => ({
      name: a.name as string,
      color: short(a.color),
      icon: short(a.icon),
      folder: typeof a.folder === 'string' && a.folder.length <= 4096 && !/[\u0000-\u001f]/.test(a.folder) ? a.folder : null
    }))
}
