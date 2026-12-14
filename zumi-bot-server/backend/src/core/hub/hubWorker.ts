import { hubItemToLocal } from '@zumibot/shared/hub'
import { givableAgents } from '@zumibot/shared/givable'
import { statusOf, type TodoItem } from '@zumibot/shared/todos'
import type { HubTaskReport } from '@zumibot/shared/hub'
import type { AgentSummary, ChatMeta, ChatPush, ChatWorktree } from '@zumibot/shared/types'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { ChatStore } from '../store/chatStore'
import { continueMessage, taskMessage } from '../todos/taskPrompt'
import { titleOf } from '../todos/taskCards'
import type { HubClient } from './hubClient'

// The laptop's half of a card given to one of its agents on the hub (docs/architecture/hub.md). The hub cannot call a
// Local server, so this side pulls: it holds a long-poll on the hub's changes and, on each, reads the cards given to its
// agents (`name@<you>`) and the messages waiting for their chats. A card in To do with no chat here starts one; one with
// an idle chat is told to go on; one moved back to New or Done stops its chat. The chat's turns are reported back, so the
// hub moves the card as it does for a chat of its own. A server that was off catches up on its next pull.

export interface HubWorkerDeps {
  client: Pick<HubClient, 'boardOn' | 'youAre' | 'tasks' | 'report' | 'ack' | 'changes' | 'hook' | 'file' | 'agent' | 'call'>
  chats: Pick<ChatStore, 'get' | 'create'>
  agents(): Promise<AgentSummary[]>
  /** The folder a new chat of the agent starts in here, when the card's folder is not one. */
  folderOf(agent: string): Promise<string | null>
  isFolder(path: string): Promise<boolean>
  /** Late: the handler context places a card's chat (a built-in's folder, a worktree when the folder isolates). */
  place(agent: string, dir: string): Promise<{ cwd: string; worktree?: ChatWorktree }>
  submit(chatId: string, text: string, staged: string[]): Promise<unknown>
  running(chatId: string): boolean
  stop(chatId: string): void
  push(p: ChatPush): void
  files: Pick<AttachmentStore, 'stageBytes'>
  /** The hub's board changed: every tab here refetches. */
  changed(): void
  /** The other modules on the hub (routines): whether any is on, a refetch and a pull of their own at each change. */
  others?: { on(): boolean; changed(): void; pull(): Promise<void> }
  now(): number
  sleep?(ms: number, signal: AbortSignal): Promise<void>
}

const RETRY_START_MS = 1_000
const RETRY_MAX_MS = 30_000
const IDLE_MS = 30_000
// At most one pull a second, however often the hub says it changed.
const PULL_GAP_MS = 1_000

const sleepDefault = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done() {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })

export class HubWorker {
  private readonly stopAll = new AbortController()
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  // Chats here that work on a hub card, by chat id: their turns are reported.
  private readonly hubChats = new Map<string, string>()
  // A card being started, so two pulls never make two chats.
  private readonly starting = new Set<string>()
  // Chats sent a message whose turn has not ended yet: a second pull does not send them another.
  private readonly sent = new Set<string>()
  private reports: Promise<void> = Promise.resolve()
  /** Chats whose turn ended and that have not read idle since. */
  private readonly ended = new Set<string>()
  // A card that could not start here, at this version: not tried again until it changes.
  private readonly failed = new Map<string, number>()
  private pulling: Promise<void> | null = null
  private again = false
  private running = false
  private idle = new AbortController()

  constructor(private readonly d: HubWorkerDeps) {
    this.sleep = d.sleep ?? sleepDefault
  }

  /** Starts the loop; it idles while no hub holds the board. */
  start(): void {
    if (this.running) return
    this.running = true
    void this.loop().catch(() => undefined)
  }

  close(): void {
    this.stopAll.abort()
    this.idle.abort()
  }

  /** The hub switch moved: stop idling and look now. */
  wake(): void {
    this.idle.abort()
    this.idle = new AbortController()
  }

  /** A chat's meta push here: a hub task chat's turn starting is reported. */
  chatPush(p: ChatPush): void {
    if (p.kind !== 'meta') return
    // onTurnEnd comes before the turn's last meta pushes: until the chat reads idle, a push still in flight is that turn's.
    if (this.ended.has(p.meta.id)) {
      if (!p.meta.inFlight) this.ended.delete(p.meta.id)
      return
    }
    if (!p.meta.inFlight) return
    const todoId = this.hubChats.get(p.meta.id)
    if (todoId) void this.send({ event: 'running', todoId, chatId: p.meta.id }).catch(() => undefined)
  }

  /** Reports go one at a time, in order: a late "running" must never land after the "ended" it came before. */
  private send(r: Omit<HubTaskReport, 'v'>): Promise<void> {
    const sent = this.reports.then(() => this.d.client.report(r))
    this.reports = sent.catch(() => undefined)
    return sent
  }

  /** A turn ended here: a hub task chat's end is reported (the hub moves the card). */
  turnEnded(e: { chatId: string; outcome: 'ok' | 'error' | 'stopped' }): void {
    this.sent.delete(e.chatId)
    this.ended.add(e.chatId)
    const todoId = this.hubChats.get(e.chatId)
    if (todoId) void this.send({ event: 'ended', todoId, chatId: e.chatId, outcome: e.outcome }).catch(() => undefined)
  }

  private async loop(): Promise<void> {
    const signal = this.stopAll.signal
    let since = -1
    let boot: string | null = null
    let retry = RETRY_START_MS
    while (!signal.aborted) {
      if (!this.d.client.boardOn() && !this.d.others?.on()) {
        since = -1
        boot = null
        await this.sleep(IDLE_MS, AbortSignal.any([signal, this.idle.signal]))
        continue
      }
      try {
        const r = await this.d.client.changes(since, signal)
        retry = RETRY_START_MS
        if (signal.aborted) return
        const fresh = r.bootId !== boot
        if (fresh || r.tick !== since) {
          boot = r.bootId
          since = r.tick
          if (this.d.client.boardOn()) this.d.changed()
          if (this.d.others?.on()) this.d.others.changed()
          // A hub that restarted forgot what this server offers.
          if (fresh) await this.offer().catch(() => undefined)
          if (this.d.client.boardOn()) await this.pull()
          if (this.d.others?.on()) await this.d.others.pull().catch(() => undefined)
          await this.sleep(PULL_GAP_MS, signal)
        }
      } catch {
        if (signal.aborted) return
        await this.sleep(retry, signal)
        retry = Math.min(retry * 2, RETRY_MAX_MS)
      }
    }
  }

  /** Tells the hub which agents here can take a card, with the folder each would start in. */
  async offer(): Promise<void> {
    const list = []
    for (const a of givableAgents(await this.d.agents()).filter((x) => !x.remoteHost && /^[A-Za-z0-9_.-]{1,60}$/.test(x.name)))
      list.push({ name: a.name, color: a.color, icon: a.icon, folder: await this.d.folderOf(a.name).catch(() => null) })
    await this.d.client.hook({ op: 'agents', chatId: 'none', agent: 'user', turn: '', link: {}, args: { agents: list } })
  }

  /** One pull, never two at once: a pull asked for while one runs runs once more after it. */
  pull(): Promise<void> {
    if (this.pulling) {
      this.again = true
      return this.pulling
    }
    this.pulling = (async () => {
      do {
        this.again = false
        await this.pullOnce().catch(() => undefined)
      } while (this.again)
    })().finally(() => {
      this.pulling = null
    })
    return this.pulling
  }

  private async pullOnce(): Promise<void> {
    const { label, you } = await this.d.client.youAre()
    const { cards, outbox } = await this.d.client.tasks()
    const suffix = `@${you}`
    const live = new Set<string>()
    for (const card of cards) {
      if (!card.assignee?.endsWith(suffix)) continue
      const agent = card.assignee.slice(0, -suffix.length)
      const chat = card.task ? await this.taskChat(card.task.chatId, card.id) : null
      if (chat) {
        live.add(chat.id)
        this.hubChats.set(chat.id, card.id)
      }
      const s = card.done !== null ? 'done' : statusOf(card)
      if (s === 'new' || s === 'done' || s === 'review' || s === 'blocked') {
        // Back to New or Done on the hub: what its agent was doing here stops (the chat stays).
        if ((s === 'new' || s === 'done') && chat && this.d.running(chat.id)) this.d.stop(chat.id)
        continue
      }
      if (!chat) {
        if (s === 'todo') {
          const started = await this.begin(hubItemToLocal(card, label, you), agent)
          if (started) live.add(started)
        }
        continue
      }
      // To do with an idle chat: go on, once until that turn ends.
      if (s === 'todo' && !this.d.running(chat.id) && !this.sent.has(chat.id)) {
        this.sent.add(chat.id)
        const local = hubItemToLocal(card, label, you)
        this.ended.delete(chat.id)
        void this.d.submit(chat.id, continueMessage(local, agent, chat.replyAt ?? card.task!.at), []).catch(() => undefined)
      }
    }
    // Chats whose card left this server (given to someone else, removed): no more reports.
    for (const id of [...this.hubChats.keys()]) if (!live.has(id)) this.hubChats.delete(id)
    for (const id of [...this.ended]) if (!this.hubChats.has(id)) this.ended.delete(id)
    // Answers and messages written on the card on the hub, into the chat here; taken even when the chat is gone.
    const taken: string[] = []
    for (const m of outbox) {
      taken.push(m.id)
      if (await this.d.chats.get(m.chatId)) {
        this.ended.delete(m.chatId)
        void this.d.submit(m.chatId, m.text, []).catch(() => undefined)
      }
    }
    await this.d.client.ack(taken)
  }

  /** The chat here working on the card, or null when it is gone or is not that card's. */
  private async taskChat(chatId: string, todoId: string): Promise<ChatMeta | null> {
    const meta = await this.d.chats.get(chatId)
    return meta && meta.task?.todoId === todoId && !meta.archivedAt ? meta : null
  }

  /** Starts the card's chat here, as a card's chat starts on its own server, and tells the hub which chat it is. */
  private async begin(card: TodoItem, agent: string): Promise<string | null> {
    if (this.starting.has(card.id) || this.failed.get(card.id) === card.updatedAt) return null
    this.starting.add(card.id)
    try {
      const known = givableAgents(await this.d.agents()).find((a) => a.name === agent)
      const folder = card.folder && (await this.d.isFolder(card.folder)) ? card.folder : await this.d.folderOf(agent)
      if (!known || !folder) {
        this.failed.set(card.id, card.updatedAt)
        const why = !known ? `${agent} can't take a card on this server any more` : `no folder to start ${agent} in was found here`
        await this.d.client
          .agent({
            op: 'tool',
            chatId: 'none',
            agent: known ? agent : 'zumibot',
            turn: '',
            link: {},
            args: { call: { op: 'comment', id: card.id, text: `Couldn't start this card: ${why}. Assign it again.` }, label: '' }
          })
          .catch(() => undefined)
        await this.d.client.call('move', [card.id, 'new']).catch(() => undefined)
        return null
      }
      const place = await this.d.place(agent, folder)
      const meta = await this.d.chats.create(agent, place.cwd, {
        title: titleOf(card.text),
        task: { todoId: card.id },
        ...(place.worktree ? { worktree: place.worktree } : {})
      })
      this.d.push({ chatId: meta.id, kind: 'meta', meta })
      this.hubChats.set(meta.id, card.id)
      await this.send({ event: 'started', todoId: card.id, chatId: meta.id })
      // Copies of the card's files, fetched from the hub; one that does not come is skipped.
      const staged: string[] = []
      for (const f of card.files ?? []) {
        const got = await this.d.client.file(f.id).catch(() => null)
        if (!got) continue
        const r = await this.d.files.stageBytes(f.name, got.bytes)
        if (r.ok) staged.push(r.attachment.id)
      }
      this.sent.add(meta.id)
      void this.d.submit(meta.id, taskMessage(card), staged).catch(() => undefined)
      return meta.id
    } catch {
      this.failed.set(card.id, card.updatedAt)
      return null
    } finally {
      this.starting.delete(card.id)
    }
  }
}
