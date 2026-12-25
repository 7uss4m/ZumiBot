import { chatSource, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { COUNCIL_TEXT, type CouncilPhase } from '@zumibot/shared/council'
import { engineCaps, roomRefusal, type Engine, type EngineCaps } from '@zumibot/shared/engine'
import type { RunMark } from '@zumibot/shared/runBlocks'
import {
  NOTICE_TEXT,
  type AgentRename,
  type AgentSummary,
  type Attachment,
  type ChatItem,
  type ChatMeta,
  type ChatPush,
  type GroupInfo,
  type NoticeKind,
  type WorkflowSent
} from '@zumibot/shared/types'
import type { ChatFiles } from '../attachments/attachmentStore'
import { addDirArgs, imageBlocks, refsOf, withImages, withNote } from '../attachments/content'
import type { ChatStore } from '../store/chatStore'
import { pausedText, type ChatService, type ItemsRef, type Running, type TurnResult, type TurnSpec } from './chatService'
import { answerMessage, councilBriefing, critiqueMessage, type SynthesisEntry } from './councilPrompts'
import { renameAuthors, savedSession } from './groupService'
import type { RoomTurnEnd } from './readMarks'
import { makeTitle } from './seedPrompt'

export interface CouncilServiceDeps {
  store: ChatStore
  chats: ChatService
  files: ChatFiles
  agents(): Promise<AgentSummary[]>
  // Each member's engine, as GroupService reads it; absent: every member is Claude's.
  engineOf?(agent: string): Promise<Engine>
  caps?(e: Engine): EngineCaps
  // The final answer's text, or null when the call failed or was cancelled.
  synthesize(question: string, entries: SynthesisEntry[], cwd: string, signal: AbortSignal, chatId: string): Promise<string | null>
  push(p: ChatPush): void
  now(): number
  newId(): string
  disallowedToolsFor(agent: string): string[]
  // Once per member turn (answer or critique), after its items are saved. A throw never reaches the round.
  onTurnEnd?(e: RoomTurnEnd): void
  // Once per round that ends with an answer or an error (never a Stop or Pause): `reply` is the final answer's text. The
  // final answer has no author, so a caller that needs one names it itself.
  onRoundEnd?(e: { chatId: string; outcome: 'ok' | 'error'; reply: string }): void
}

/** What a message may carry that makes it no one's typing: a council answers typed questions only. */
export interface CouncilOrigin {
  auto?: true
  workflowSent?: WorkflowSent
  run?: RunMark
}

/** A round in progress. */
interface Round {
  r: Running
  items: ChatItem[]
  id: string // the user message that started it
  phase: CouncilPhase // the phase in progress, for what the round adds at its end
  pausing: boolean // after the phase in progress nothing more starts
  settled: boolean // the end has read whether a pause lands: a Pause from here on is too late
  cancel: (() => void) | null // aborts the final call
  since: number // length of the rename log when it started: names resolve through the renames after that
}

interface Member {
  name: string
  engine: Engine
}

/** What a member's turn left, for the next phase. */
interface Outcome {
  member: Member
  text: string
  good: boolean // it replied: not failed, not stopped, not empty
  session: string | null
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
// A chat deleted mid-round is not an error.
const chatGone = (e: unknown) => e instanceof Error && (e.message.startsWith('Chat not found') || e.message.startsWith('Not a group chat'))

async function finishStep(errors: unknown[], fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
  } catch (e) {
    if (!chatGone(e)) errors.push(e)
  }
}

const unstamp = (i: ChatItem): ChatItem => {
  if (!('turn' in i)) return i
  const { turn: _turn, ...plain } = i
  return plain as ChatItem
}

/**
 * Runs the rounds of a council room: every member answers alone, each then critiques the others' anonymous answers, and
 * a tool-less call writes the final answer. Claims the chat like GroupService's room does, and runs member turns through
 * the same ChatService.agentTurn, but with a fixed flow instead of a moderator.
 */
export class CouncilService {
  private rounds = new Map<string, Round>()
  // Every agent rename so far, oldest first: a round that read a name before one follows it to the new name.
  private renames: AgentRename[] = []

  constructor(private d: CouncilServiceDeps) {}

  /**
   * Moves the running rounds to an agent's new name: item authors, and every later read of a member's name. Call it before
   * ChatStore.renameAgent rewrites the stored chats, so no round saves the old names back.
   */
  renameAgent(from: string, to: string): void {
    if (from === to) return
    this.renames.push({ from, to })
    for (const round of this.rounds.values()) round.items = renameAuthors(round.items, [{ from, to }])
  }

  /** A name as it is now, following the renames made since the round started. */
  private nameIn(round: Round, name: string): string {
    return this.renames.slice(round.since).reduce((n, r) => (n === r.from ? r.to : n), name)
  }

  private caps(e: Engine): EngineCaps {
    return (this.d.caps ?? engineCaps)(e)
  }

  /**
   * Starts a round for the message, claiming the chat; resolves once the message is stored, while the round runs on, so
   * TaskQueue queues later sends until it ends. A message no one typed is refused with a notice and no round.
   */
  async send(chatId: string, text: string, attachments: Attachment[] = [], messageId?: string, origin?: CouncilOrigin): Promise<void> {
    const { store, push, now, newId } = this.d
    if (text.trim() === '' && attachments.length === 0) throw new Error('Message is empty')
    if (origin && (origin.auto || origin.workflowSent || origin.run)) return this.refuse(chatId, 'unavailable', COUNCIL_TEXT.autoRefused)
    const r = this.d.chats.claim(chatId)
    let round: Round | null = null
    try {
      // Before the first read: a rename after it reaches this round, one before it is already in what the store holds.
      const since = this.renames.length
      const meta = await this.groupMeta(chatId)
      const items = [...(await store.loadItems(chatId))]
      push({ chatId, kind: 'meta', meta: await store.update(chatId, { inFlight: true }) })
      const agents = await this.d.agents()
      const members = await this.membersOf(meta.group, agents)
      const user: ChatItem = {
        type: 'user',
        id: messageId === undefined || items.some((i) => i.id === messageId) ? newId() : messageId,
        text,
        ts: now(),
        ...(attachments.length > 0 ? { attachments } : {})
      }
      round = { r, items: [...items, user], id: user.id, phase: 'answer', pausing: false, settled: false, cancel: null, since }
      this.rounds.set(chatId, round)
      const started = round
      r.onStop = () => started.cancel?.()
      // Saved and pushed in the tick the item is added, so the store never writes an older list after a newer one.
      const saved = store.saveItems(chatId, [...round.items])
      push({ chatId, kind: 'items', items: [...round.items], clearStreaming: false })
      await saved
      if (meta.title === '') {
        const title = makeTitle(text || attachments[0]?.name || '')
        if (title !== '') push({ chatId, kind: 'meta', meta: await store.update(chatId, { title, titlePending: true }) })
      }
      r.done = this.run(chatId, started, meta, members, text, attachments)
    } catch (e) {
      // Not started: the chat goes idle again. A started round does this itself.
      if (!round || this.rounds.get(chatId) === round) this.rounds.delete(chatId)
      try {
        push({ chatId, kind: 'meta', meta: await store.update(chatId, { inFlight: false }) })
      } catch {
        /* chat gone */
      }
      this.d.chats.release(chatId, r)
      throw e
    }
  }

  /** Pause: after the phase in progress nothing more starts. False when no round runs (one still opening reads the stored state). */
  requestPause(chatId: string): boolean {
    const round = this.rounds.get(chatId)
    if (!round || round.settled) return false
    round.pausing = true
    return true
  }

  /**
   * Resume of a paused council room (TaskQueue has cleared the pause): a round cannot continue, so the room says so and
   * drops the state a pause would have saved. Starts nothing.
   */
  async refuseResume(chatId: string): Promise<void> {
    await this.refuse(chatId, 'unavailable', COUNCIL_TEXT.resumeRefused)
    const meta = await this.d.store.updateGroup(chatId, ({ paused: _gone, ...g }) => g)
    this.d.push({ chatId, kind: 'meta', meta })
  }

  /** A notice into the stored (or running) thread, with nothing run. */
  private async refuse(chatId: string, kind: NoticeKind, text: string): Promise<void> {
    const round = this.rounds.get(chatId)
    const items = [...(round ? round.items : await this.d.store.loadItems(chatId)), this.notice(kind, text)]
    if (round) round.items = items
    const saved = this.d.store.saveItems(chatId, [...items])
    this.d.push({ chatId, kind: 'items', items: [...items], clearStreaming: false })
    await saved
  }

  private async membersOf(g: GroupInfo, agents: readonly AgentSummary[]): Promise<Member[]> {
    const out: Member[] = []
    // A broken duplicate of the name does not count: only a loadable agent takes part.
    for (const name of g.members) {
      if (!agents.some((a) => a.name === name && a.error === null)) continue
      out.push({ name, engine: this.d.engineOf ? await this.d.engineOf(name) : 'claude' })
    }
    return out
  }

  /** Runs the round to the end, then always leaves the chat idle, saved and released. Never rejects. */
  private async run(
    chatId: string,
    round: Round,
    meta: ChatMeta & { group: GroupInfo },
    members: Member[],
    question: string,
    attachments: Attachment[]
  ): Promise<void> {
    const { store, push, newId, now } = this.d
    const { r } = round
    let ended: { outcome: 'ok' | 'error'; reply: string } | null = null
    try {
      // A Pause pressed while the round was opening found no round to tell; it is stored before it asks for one.
      if ((await store.get(chatId))?.pause === 'pausing') round.pausing = true
      ended = await this.phases(chatId, round, meta, members, question, attachments)
    } catch (e) {
      if (!chatGone(e)) this.add(round, { type: 'error', id: newId(), text: errorText(e), ts: now() })
    }
    const errors: unknown[] = []
    try {
      round.settled = true
      // One notice for the whole round: the members' own stopped notices are dropped as their turns end (see turn).
      if (r.reason) this.add(round, this.notice(r.reason))
      // However the round ended (finished, Stop, a failure), a Pause lands here, before release, whose idle would start a
      // held task. The stored state decides: a Pause is stored before the round hears of it.
      let landed = null as ChatMeta | null
      await finishStep(errors, async () => {
        landed = await this.d.chats.landPause(chatId)
      })
      if (landed) this.add(round, this.notice('userPaused', pausedText(landed)))
      let latest = landed
      await finishStep(errors, async () => {
        latest = await store.updateGroup(chatId, (g) => ({ ...g, active: [], queue: [] }))
      })
      await finishStep(errors, async () => {
        latest = await store.update(chatId, { inFlight: false })
      })
      await finishStep(errors, () => store.saveItems(chatId, [...round.items]))
      push({ chatId, kind: 'items', items: [...round.items], clearStreaming: true })
      if (latest) push({ chatId, kind: 'meta', meta: latest })
      if (landed) await finishStep(errors, () => this.d.chats.setPauseFlag(chatId, false))
      // Before release, whose idle may start the next round; a throw never reaches the round.
      if (ended && !r.reason) {
        try {
          this.d.onRoundEnd?.({ chatId, ...ended })
        } catch {
          /* a signal for workflows must not change the round */
        }
      }
    } catch (e) {
      errors.push(e)
    } finally {
      this.d.chats.release(chatId, r)
      if (this.rounds.get(chatId) === round) this.rounds.delete(chatId)
    }
    for (const e of errors) console.error('finishing a council round failed:', e)
  }

  /** Whether the round goes on: not stopped, and no Pause waiting for the phase that just ended. */
  private going(round: Round): boolean {
    return round.r.reason === null && !round.pausing
  }

  private async phases(
    chatId: string,
    round: Round,
    meta: ChatMeta & { group: GroupInfo },
    members: Member[],
    question: string,
    attachments: Attachment[]
  ): Promise<{ outcome: 'ok' | 'error'; reply: string } | null> {
    const pathOf = (a: Attachment) => this.d.files.pathOf(chatId, a)
    const noted = withNote(question, refsOf(attachments, pathOf))
    const blocks = await imageBlocks(refsOf(attachments, pathOf))
    // The last final answer before this question: the only thing a member carries over from earlier rounds.
    const earlier = round.items.slice(
      0,
      round.items.findIndex((i) => i.id === round.id)
    )
    const previous = [...earlier].reverse().find((i) => i.type === 'assistant' && i.council?.phase === 'final')
    const previousFinal = previous?.type === 'assistant' ? previous.text : null
    const ctx = { chatId, round, meta, extraArgs: addDirArgs(round.items, this.d.files.dirOf(chatId)) }

    round.phase = 'answer'
    const answerPrompt = withImages(answerMessage(noted, previousFinal), blocks)
    const answers = await Promise.all(members.map((m) => this.memberTurn(ctx, m, members, 'answer', null, answerPrompt)))
    const good = answers.filter((a) => a.good)

    // Critique needs something to weigh against: with fewer than two answers it is skipped.
    let critiques: Outcome[] = []
    if (good.length >= 2 && this.going(round)) {
      round.phase = 'critique'
      critiques = await Promise.all(
        answers.map((a) => {
          const others = good.filter((o) => o.member.name !== a.member.name).map((o) => o.text)
          // A member that failed its answer has no session to resume: it critiques fresh.
          return this.memberTurn(ctx, a.member, members, 'critique', a.good ? a.session : null, critiqueMessage(noted, others))
        })
      )
    }
    if (!this.going(round)) return null

    round.phase = 'final'
    if (good.length === 0) {
      this.add(round, { type: 'error', id: this.d.newId(), text: COUNCIL_TEXT.noAnswers, ts: this.d.now(), council: this.stamp(round) })
      return { outcome: 'error', reply: '' }
    }
    const entries: SynthesisEntry[] = answers.map((a) => {
      const c = critiques.find((x) => x.member.name === a.member.name)
      return {
        name: this.nameIn(round, a.member.name),
        engine: a.member.engine,
        answer: a.good ? a.text : null,
        critique: c?.good ? c.text : null
      }
    })
    const final = await this.synthesize(round, question, entries, meta.cwd, chatId)
    // A stopped round has its own notice; a failed call is the error.
    if (round.r.reason !== null) return null
    this.add(
      round,
      final === null
        ? { type: 'error', id: this.d.newId(), text: COUNCIL_TEXT.finalFailed, ts: this.d.now(), council: this.stamp(round) }
        : { type: 'assistant', id: this.d.newId(), text: final, ts: this.d.now(), council: this.stamp(round) }
    )
    await this.saveAndPush(chatId, round, false)
    return final === null ? { outcome: 'error', reply: '' } : { outcome: 'ok', reply: final }
  }

  /** The final call's text, or null when it failed or Stop cancelled it (the cancel wins even if the call ignores its signal). */
  private async synthesize(round: Round, question: string, entries: SynthesisEntry[], cwd: string, chatId: string): Promise<string | null> {
    if (round.r.reason) return null
    const ctrl = new AbortController()
    const cancelled = new Promise<null>((resolve) => ctrl.signal.addEventListener('abort', () => resolve(null), { once: true }))
    round.cancel = () => ctrl.abort()
    try {
      const call = (async () => this.d.synthesize(question, entries, cwd, ctrl.signal, chatId))().catch(() => null)
      return await Promise.race([call, cancelled])
    } finally {
      round.cancel = null
    }
  }

  /** One member's turn of a phase: runs it and leaves its items in the thread, stamped with the round and phase. */
  private async memberTurn(
    ctx: { chatId: string; round: Round; meta: ChatMeta & { group: GroupInfo }; extraArgs: string[] },
    member: Member,
    members: readonly Member[],
    phase: 'answer' | 'critique',
    sessionId: string | null,
    prompt: TurnSpec['prompt']
  ): Promise<Outcome> {
    const { chatId, round, meta } = ctx
    const { engine } = member
    // The member's name now: its agent may be renamed while the round runs (read again wherever it is written).
    const me = () => this.nameIn(round, member.name)
    const m = me()
    const g = meta.group
    const turnId = this.d.newId()
    const since = Date.now()
    let session: string | null = null
    let res: TurnResult = { text: '', ok: false, stopped: true, end: null }
    const ref: ItemsRef = {
      get: () => round.items,
      // Every item of this turn, whatever it is (a tool row, an approval card), carries the round and phase. An error is
      // not stamped with an author by the turn, but the thread must tie it to its member once the turn's id is gone.
      set: (next) => {
        round.items = next.map((i) =>
          'turn' in i && i.turn === turnId && !('council' in i && i.council)
            ? ({ ...i, council: { round: round.id, phase }, ...(i.type === 'error' ? { agent: me() } : {}) } as ChatItem)
            : i
        )
      }
    }
    await this.setActive(chatId, (a) => [...a, { agent: me(), turn: turnId, since }])
    try {
      if (!round.r.reason) {
        if (!this.caps(engine).rooms) throw new Error(roomRefusal(engine, m))
        const spec: TurnSpec = {
          agentName: m,
          sessionId,
          prompt,
          seedPrompt: () => prompt,
          systemPrompt: councilBriefing(g.role),
          extraArgs: ctx.extraArgs,
          disallowedTools: [
            ...this.d.disallowedToolsFor(m),
            ...members.filter((o) => o.name !== member.name).map((o) => `Agent(${this.nameIn(round, o.name)})`)
          ],
          get author() {
            return me()
          },
          turnId,
          council: true,
          allowScope: `${chatId}:${m}`,
          saveSession: async (id) => {
            session = id
            const updated = await this.d.store.updateGroup(chatId, (x) => savedSession(x, me(), id, engine))
            this.d.push({ chatId, kind: 'meta', meta: updated })
          },
          ...(engine === 'claude' ? {} : { engine }),
          // Keyed as the round's snapshot of the group has it (the name at round start).
          window: g.context?.[member.name]?.window ?? null,
          saveContext: async (c) => {
            const updated = await this.d.store.updateGroup(chatId, (x) => ({ ...x, context: { ...x.context, [me()]: c } }))
            this.d.push({ chatId, kind: 'meta', meta: updated })
          }
        }
        res = await this.d.chats.agentTurn(chatId, round.r, spec, ref)
      }
    } catch (e) {
      res = { text: '', ok: false, stopped: false, end: null }
      if (!chatGone(e)) this.add(round, { type: 'error', id: this.d.newId(), text: errorText(e), ts: this.d.now(), turn: turnId }, ref)
    }
    await this.endTurn(chatId, round, ref, turnId, me(), res)
    return { member, text: res.text, good: res.ok && !res.stopped && res.text.trim() !== '', session }
  }

  /** Leaves the ended turn's items in the thread in one piece, without their live `turn` stamp, then saves and pushes. */
  private async endTurn(chatId: string, round: Round, ref: ItemsRef, turnId: string, member: string, res: TurnResult): Promise<void> {
    const ofTurn = (i: ChatItem) => 'turn' in i && i.turn === turnId
    const all = ref.get()
    // A Stop is told once by the round, so a member's own stopped notice goes.
    let own = all
      .filter(ofTurn)
      .filter((i) => !(round.r.reason && i.type === 'notice' && (i.kind === 'stopped' || i.kind === 'interrupted')))
      .map(unstamp)
    // The last item records where the session ended, as a room's turn does: a Codex critique resumes from it.
    if (res.end && own.length > 0) {
      own = [
        ...own.slice(0, -1),
        { ...own[own.length - 1], end: { ...res.end, agent: member, seen: null }, ...(res.sent ? { sent: res.sent } : {}) }
      ]
    }
    ref.set([...all.filter((i) => !ofTurn(i)), ...own])
    try {
      await Promise.all([this.setActive(chatId, (a) => a.filter((x) => x.turn !== turnId)), this.saveAndPush(chatId, round, true, member)])
    } catch (e) {
      if (!chatGone(e)) this.add(round, { type: 'error', id: this.d.newId(), text: errorText(e), ts: this.d.now() })
    } finally {
      try {
        const errored = !res.ok && !res.stopped
        this.d.onTurnEnd?.({
          chatId,
          agent: member,
          outcome: errored ? 'error' : res.ok && !res.stopped && !round.r.reason ? 'ok' : 'stopped',
          passed: false,
          reply: res.text
        })
      } catch {
        /* a mark must never reach the round */
      }
    }
  }

  private async setActive(chatId: string, fn: (a: GroupInfo['active']) => GroupInfo['active']): Promise<void> {
    const meta = await this.d.store.updateGroup(chatId, (g) => ({ ...g, active: fn(g.active) }))
    this.d.push({ chatId, kind: 'meta', meta })
  }

  // Reads the items and queues the save in one tick, so the store never writes an older list after a newer one.
  // With an agent, clearStreaming clears only that agent's live text.
  private async saveAndPush(chatId: string, round: Round, clearStreaming: boolean, agent?: string): Promise<void> {
    const saved = this.d.store.saveItems(chatId, [...round.items])
    this.d.push({ chatId, kind: 'items', items: [...round.items], clearStreaming, ...(agent === undefined ? {} : { agent }) })
    await saved
  }

  private stamp(round: Round): { round: string; phase: CouncilPhase } {
    return { round: round.id, phase: round.phase }
  }

  // Through `ref` when a turn adds it, so the turn's own stamp (and its round stamp) land on it.
  private add(round: Round, item: ChatItem, ref?: ItemsRef): void {
    // A notice or error of the round itself reads as part of the phase in progress.
    const stamped = 'turn' in item && item.turn !== undefined ? item : ({ ...item, council: this.stamp(round) } as ChatItem)
    if (ref) ref.set([...ref.get(), stamped])
    else round.items = [...round.items, stamped]
  }

  private notice(kind: NoticeKind, text: string = NOTICE_TEXT[kind]): ChatItem {
    return { type: 'notice', id: this.d.newId(), kind, text, ts: this.d.now() }
  }

  private async groupMeta(chatId: string): Promise<ChatMeta & { group: GroupInfo }> {
    const meta = await this.d.store.get(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (chatSource(meta) === 'private') throw new Error(PRIVATE_REFUSAL)
    if (!meta.group) throw new Error(`Not a group chat: ${chatId}`)
    return meta as ChatMeta & { group: GroupInfo }
  }
}
