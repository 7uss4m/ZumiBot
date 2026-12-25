import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { engineCaps, type Engine, type EngineCaps } from '@zumibot/shared/engine'

import type { TurnEnd } from '@zumibot/shared/notify'
import { PROOF, PROOF_TEXT_MAX, momentText, pictureStep, type ProofReason, type ProofStep, type TodoProof } from '@zumibot/shared/proof'
import { isLocked, TELEPORT_TEXT } from '@zumibot/shared/teleport'
import { statusOf, unanswered, type TodoItem, type TodoStatus } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPush, SendResult, StageResult } from '@zumibot/shared/types'
import type { ProofClip, ProofHooks } from '../browser/types'
import { proofMessage } from './proofPrompt'
import type { ProofStore } from './proofStore'

export type CheckEnd = 'passed' | 'gaveUp' | 'stopped' | 'notRun'

export interface ProofDeps {
  store: Pick<ProofStore, 'host' | 'begin' | 'keep' | 'drop' | 'file' | 'sweep'>
  todos: {
    card(id: string): Promise<TodoItem>
    setProof(id: string, proof: TodoProof | null): Promise<TodoItem>
    userSetRecordProof(id: string, on: boolean): Promise<TodoItem>
    userStatus(id: string, status: TodoStatus): Promise<unknown>
    withProof(): Promise<TodoItem[]>
  }
  chat(id: string): Promise<ChatMeta | null>
  engineOf(agent: string): Promise<Engine>
  caps?(engine: Engine): EngineCaps
  /** The hidden message; its queue id is the proof's own, so a proof that lost its turn can be taken back out. */
  submit(chatId: string, text: string, proofId: string): Promise<SendResult | 'duplicate'>
  unqueue(chatId: string, proofId: string): Promise<boolean>
  running(chatId: string): boolean
  stop(chatId: string): void
  /** Approval cards waiting in the chat. */
  waiting(chatId: string): number
  /** Ports that this chat's own running processes listen on, read now. */
  ports(chatId: string): Promise<number[]>
  treeMark(cwd: string): Promise<string | null>
  isDir(path: string): Promise<boolean>
  archived(meta: ChatMeta): boolean
  checks: { follows(e: TurnEnd): Promise<boolean>; rerun(chatId: string): Promise<boolean> }
  ffmpeg(): Promise<string | null>
  cutFrame(ffmpeg: string, clip: string, atMs: number, out: string): Promise<boolean>
  stage(path: string): Promise<StageResult>
  now(): number
}

interface Run {
  proof: TodoProof
  todoId: string
  previous: TodoProof | null
  dir: string
  ffmpeg: string | null
  before: string | null
  begun: boolean // its turn has started
  browser: boolean // the turn was given a browser
  titles: string[]
  marks: Map<number, { state: 'done' | 'failed'; note?: string }>
  clip: ProofClip | null
  said?: string
  refused?: string
  cause?: ProofReason
  timer: ReturnType<typeof setTimeout>
  ending?: Promise<void>
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]'])
const UNDO_MS = 60_000
// A stopped turn normally ends within its kill grace; after this the card is settled without it.
const STOP_MS = 30_000
const FRAME_MS = 1000 / PROOF.fps

const codeOf = (e: unknown): string => {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}

/** Decides when an agent films its finished card, and keeps what came of it on the card (docs/architecture/proof-reel.md). */
export class ProofService {
  private readonly runs = new Map<string, Run>() // by chat
  private readonly afterCheck = new Set<string>() // chats whose proof waits for the check
  private readonly working = new Set<string>()
  private readonly starting = new Set<string>() // cards
  private readonly removals = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly dropped = new Set<string>()
  private down = false

  constructor(private readonly d: ProofDeps) {}

  /** The machine this server's clips are on: another machine's card shows no player. */
  host(): Promise<string> {
    return this.d.store.host()
  }

  // ---- when ----

  /** A work turn ended. Called before the check starts, so a quick check cannot end unseen. */
  async workEnded(e: TurnEnd, goalGoesOn: boolean): Promise<void> {
    this.afterCheck.delete(e.chatId)
    if (e.outcome !== 'ok' || goalGoesOn || this.down) return
    if (!(await this.automatic(e.chatId))) return
    if (await this.d.checks.follows(e)) {
      this.afterCheck.add(e.chatId)
      return
    }
    await this.startAutomatic(e.chatId)
  }

  /** `rerun`: the check a proof's own file changes caused. Its end starts no proof, or the two would go on for ever. */
  async checkEnded(chatId: string, _how: CheckEnd, rerun: boolean): Promise<void> {
    if (!this.afterCheck.delete(chatId) || rerun || this.down) return
    await this.startAutomatic(chatId)
  }

  private async automatic(chatId: string): Promise<TodoItem | null> {
    const meta = await this.d.chat(chatId)
    // Attempts and Autopilot cards are judged elsewhere first; the button works on them once they are done.
    if (!meta?.task || meta.attempt || meta.autopilot || isLocked(meta)) return null
    const item = await this.d.todos.card(meta.task.todoId).catch(() => null)
    if (!item?.recordProof || item.task?.chatId !== chatId || unanswered(item).length > 0) return null
    return item
  }

  private async startAutomatic(chatId: string): Promise<void> {
    const item = await this.automatic(chatId)
    if (item) await this.begin(item, chatId)
  }

  /** Work started in a card's chat: its clip shows an older state, and a proof not begun yet would film the wrong one. */
  async workStarted(chatId: string): Promise<void> {
    this.afterCheck.delete(chatId)
    const run = this.runs.get(chatId)
    if (run && !run.begun) {
      if (!(await this.d.unqueue(chatId, run.proof.id))) return
      this.forget(chatId, run)
      await this.d.store.drop(run.todoId, run.proof.id).catch(() => {})
      await this.save(run.todoId, run.previous && { ...run.previous, stale: true })
      return
    }
    if (run) return
    const meta = await this.d.chat(chatId)
    if (!meta?.task) return
    const item = await this.d.todos.card(meta.task.todoId).catch(() => null)
    const proof = item?.proof
    if (!proof || proof.chatId !== chatId || proof.stale || proof.state === 'recording') return
    await this.save(item.id, { ...proof, stale: true })
  }

  /** The chat's meta pushes tell when a turn starts, and whether it is the proof's own. */
  chatPush(p: ChatPush): void {
    if (p.kind !== 'meta' || !p.meta.task) return
    const { id, inFlight, proofTurn } = p.meta
    if (proofTurn) {
      const run = this.runs.get(id)
      if (run) run.begun = true
    }
    if (!inFlight || proofTurn) {
      this.working.delete(id)
      return
    }
    if (this.working.has(id)) return
    this.working.add(id)
    void this.workStarted(id).catch((e: unknown) => console.error('marking a proof as old failed:', codeOf(e)))
  }

  // ---- asked for by the user ----

  async setRecord(todoId: string, on: boolean): Promise<void> {
    await this.d.todos.userSetRecordProof(todoId, on)
  }

  async canRecord(item: TodoItem): Promise<boolean> {
    return (await this.refusal(item)) === null
  }

  private async refusal(item: TodoItem): Promise<string | null> {
    const status = statusOf(item)
    if (status !== 'review' && status !== 'done') return 'Only a card in review or done can be filmed.'
    if (!item.task) return 'No agent has worked on this to-do yet.'
    const meta = await this.d.chat(item.task.chatId)
    if (!meta) return "The task's chat was deleted."
    // Its queue would refuse the turn, and the failed try would replace the clip the card has.
    if (isLocked(meta)) return TELEPORT_TEXT.locked
    if (this.d.archived(meta)) return "The task's chat is archived."
    // Looked at, never rebuilt: a removed worktree has none of the card's work in it.
    if (!meta.worktree || !(await this.d.isDir(meta.cwd))) return "The task's worktree is gone."
    if (!(await this.canFilm(meta))) return 'This agent’s engine cannot record.'
    return null
  }

  async record(todoId: string): Promise<void> {
    const item = await this.d.todos.card(todoId)
    const no = await this.refusal(item)
    if (no) throw new Error(no)
    const chatId = item.task!.chatId
    if (this.runs.has(chatId) || this.starting.has(todoId)) return
    if (this.d.running(chatId)) throw new Error('The agent is working. Record the proof when it has finished.')
    await this.begin(item, chatId)
  }

  /** The card message for a paused moment, with its frame cut here: the page never supplies the picture. */
  async sendBack(
    todoId: string,
    proofId: string,
    atMs: number,
    text: string,
    reply: (todoId: string, text: string, stagedIds: string[]) => Promise<void>
  ): Promise<void> {
    const body = text.trim()
    if (body === '') throw new Error('Message is empty')
    if (body.length > PROOF_TEXT_MAX) throw new Error(`A message from the card is at most ${PROOF_TEXT_MAX} characters`)
    const item = await this.d.todos.card(todoId)
    const proof = item.proof
    if (!proof || proof.id !== proofId || !proof.kind || proof.state === 'recording')
      throw new Error('This proof was replaced. Look at the new one.')
    if (proof.host !== (await this.host())) throw new Error('This proof is on another machine.')
    const at = Math.max(0, Math.min(atMs, proof.durationMs - FRAME_MS))
    const staged = await this.stageFrame(proof, todoId, at)
    // A done card would stay done while its agent works on it.
    if (item.done !== null) await this.d.todos.userStatus(todoId, 'review')
    await reply(todoId, `At ${momentText(proof.steps, at)}: ${body}`, [staged])
  }

  private async stageFrame(proof: TodoProof, todoId: string, at: number): Promise<string> {
    const failed = new Error('The picture of this moment could not be read.')
    let picture: string | null = null
    let cut: string | null = null
    try {
      if (proof.kind === 'pictures') {
        picture = await this.d.store.file(todoId, proof.id, `step-${pictureStep(proof.steps, at) + 1}.jpg`)
      } else {
        const clip = await this.d.store.file(todoId, proof.id, 'clip.mp4')
        const ffmpeg = await this.d.ffmpeg()
        if (!clip || !ffmpeg) throw failed
        cut = join(dirname(clip), `moment-${randomUUID()}.jpg`)
        if (await this.d.cutFrame(ffmpeg, clip, at, cut)) picture = cut
      }
      const staged = picture ? await this.d.stage(picture) : null
      if (!staged?.ok) throw failed
      return staged.attachment.id
    } finally {
      if (cut) await rm(cut, { force: true })
    }
  }

  // ---- one recording ----

  private async canFilm(meta: ChatMeta): Promise<boolean> {
    const caps = (this.d.caps ?? engineCaps)(await this.d.engineOf(meta.agentName))
    return caps.bridges && caps.processes
  }

  private async begin(item: TodoItem, chatId: string): Promise<void> {
    if (this.runs.has(chatId) || this.starting.has(item.id) || this.down) return
    this.starting.add(item.id)
    try {
      const meta = await this.d.chat(chatId)
      if (!meta) return
      const proof: TodoProof = {
        id: randomUUID(),
        at: this.d.now(),
        chatId,
        host: await this.host(),
        state: 'recording',
        kind: null,
        durationMs: 0,
        steps: []
      }
      if (!(await this.canFilm(meta))) {
        await this.save(item.id, { ...proof, state: 'none', reason: 'noTools' })
        return
      }
      const run: Run = {
        proof,
        todoId: item.id,
        previous: item.proof ?? null,
        dir: await this.d.store.begin(item.id, proof.id),
        ffmpeg: await this.d.ffmpeg(),
        before: await this.d.treeMark(meta.cwd).catch(() => null),
        begun: false,
        browser: false,
        titles: [],
        marks: new Map(),
        clip: null,
        timer: setTimeout(() => this.timeUp(chatId, run), PROOF.turnMs)
      }
      run.timer.unref?.()
      this.runs.set(chatId, run)
      try {
        await this.save(item.id, proof)
      } catch (e) {
        this.forget(chatId, run)
        await this.d.store.drop(item.id, proof.id).catch(() => {})
        throw e
      }
      void this.d.submit(chatId, proofMessage({ title: item.text, description: item.description }), proof.id).then(
        // 'queued' starts later. Otherwise the turn is over: one that never began raised no end of its own.
        (sent) => (sent === 'queued' ? undefined : this.settle(chatId, run, 'stopped')),
        (e: unknown) => {
          console.error('starting a proof failed:', codeOf(e))
          return this.settle(chatId, run, 'stopped')
        }
      )
    } finally {
      this.starting.delete(item.id)
    }
  }

  private timeUp(chatId: string, run: Run): void {
    if (this.runs.get(chatId) !== run) return
    run.cause = this.d.waiting(chatId) > 0 ? 'approval' : 'timeLimit'
    if (run.begun) {
      this.d.stop(chatId)
      run.timer = setTimeout(() => void this.settle(chatId, run, 'stopped'), STOP_MS)
      run.timer.unref?.()
    } else void this.d.unqueue(chatId, run.proof.id).finally(() => this.settle(chatId, run, 'stopped'))
  }

  /** What a proof turn's browser reports to; null when this turn is not the chat's current proof. */
  hooks(chatId: string, proofId: string): ProofHooks | null {
    const run = this.runs.get(chatId)
    if (!run || run.proof.id !== proofId) return null
    run.browser = true
    return {
      dir: run.dir,
      ffmpeg: run.ffmpeg,
      allow: (url) => this.allow(chatId, url),
      started: (titles) => {
        run.titles = titles
        run.refused = undefined
      },
      step: (n, state, note) => {
        if (state !== 'start') run.marks.set(n, { state, ...(note ? { note } : {}) })
      },
      finished: async (clip) => {
        run.clip = clip
      },
      none: (reason) => {
        run.said = reason
      },
      refused: (code) => {
        run.refused = code
      }
    }
  }

  /** Only an app that this chat itself started: another checkout's app would prove the wrong code. */
  private async allow(chatId: string, address: string): Promise<string | null> {
    let url: URL
    try {
      url = new URL(address)
    } catch {
      return 'Give the full address of the app, such as http://localhost:3000.'
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOCAL.has(url.hostname) || url.username || url.password)
      return 'The app must run on this computer, at http or https on localhost, 127.0.0.1 or [::1].'
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
    if ((await this.d.ports(chatId)).includes(port)) return null
    return `No process of this chat listens on port ${port}. Start the app with the process tool in this chat, wait until it listens, then try again.`
  }

  /** The proof turn ended, whichever way; its browser has already closed and handed over the clip. */
  turnEnded(e: TurnEnd): Promise<void> {
    const run = this.runs.get(e.chatId)
    if (!run) return Promise.resolve()
    return this.settle(e.chatId, run, e.outcome)
  }

  private settle(chatId: string, run: Run, outcome: TurnEnd['outcome']): Promise<void> {
    if (!run.ending && this.runs.get(chatId) !== run) return Promise.resolve()
    return (run.ending ??= this.end(chatId, run, outcome).catch(async (e: unknown) => {
      console.error('keeping a proof failed:', codeOf(e))
      this.forget(chatId, run)
      await this.d.store.drop(run.todoId, run.proof.id).catch(() => {})
      await this.save(run.todoId, { ...run.proof, state: 'none', reason: 'other', said: 'The clip could not be saved.' }).catch(() => {})
    }))
  }

  private async end(chatId: string, run: Run, outcome: TurnEnd['outcome']): Promise<void> {
    clearTimeout(run.timer)
    const meta = await this.d.chat(chatId)
    const after = meta ? await this.d.treeMark(meta.cwd).catch(() => null) : null
    const filesChanged = run.before !== null && after !== null && run.before !== after
    const steps: ProofStep[] = run.titles.map((title, i) => {
      const mark = run.marks.get(i + 1)
      const filmed = run.clip?.steps[i]
      return {
        title,
        state: mark?.state ?? 'notReached',
        ...(mark?.note ? { note: mark.note } : {}),
        atMs: filmed?.atMs ?? null,
        ...(filmed?.skip ? { skip: filmed.skip } : {})
      }
    })
    const base: TodoProof = { ...run.proof, steps, ...(filesChanged ? { filesChanged: true as const } : {}) }
    if (run.clip?.kind && run.said === undefined) {
      const { kind, manifest } = run.clip
      await this.d.store.keep(run.todoId, base.id, manifest)
      const failed = steps.some((s) => s.state === 'failed')
      await this.save(run.todoId, { ...base, state: failed ? 'failed' : 'ready', kind, durationMs: manifest.durationMs })
    } else {
      await this.d.store.drop(run.todoId, base.id).catch(() => {})
      await this.save(run.todoId, { ...base, state: 'none', ...this.why(run, steps, outcome) })
    }
    this.forget(chatId, run)
    if (filesChanged) await this.d.checks.rerun(chatId)
  }

  private why(run: Run, steps: ProofStep[], outcome: TurnEnd['outcome']): Pick<TodoProof, 'reason' | 'said'> {
    if (this.down) return { reason: 'restarted' }
    if (run.cause) return { reason: run.cause }
    if (run.refused === 'browser_busy') return { reason: 'browserBusy' }
    if (run.refused === 'vault_unreadable') return { reason: 'vault' }
    if (run.said) return { reason: 'other', said: run.said }
    if (outcome === 'stopped') return { reason: 'stopped' }
    if (run.begun && !run.browser) return { reason: 'noBrowser' }
    const failed = steps.findIndex((s) => s.state === 'failed')
    if (failed >= 0) {
      const { title, note } = steps[failed]!
      return { reason: 'other', said: `Nothing was filmed. Step ${failed + 1} (${title}) failed${note ? `: ${note}` : '.'}` }
    }
    if (run.titles.length > 0) return { reason: 'other', said: 'Nothing was filmed.' }
    return { reason: 'other', ...(outcome === 'error' ? { said: 'The recording turn failed. Its chat says why.' } : {}) }
  }

  private forget(chatId: string, run: Run): void {
    clearTimeout(run.timer)
    if (this.runs.get(chatId) === run) this.runs.delete(chatId)
  }

  /** The card may have been removed meanwhile: its proof goes with it. */
  private async save(todoId: string, proof: TodoProof | null): Promise<void> {
    try {
      await this.d.todos.setProof(todoId, proof)
    } catch (e) {
      if (await this.d.todos.card(todoId).catch(() => null)) throw e
    }
  }

  // ---- the files' life ----

  /** After any board change: a removed card's clip goes after a minute, so Undo still finds it. */
  async cardsChanged(): Promise<void> {
    const host = await this.host()
    for (const item of await this.d.todos.withProof()) {
      const { id, proof } = item
      if (proof!.host !== host) continue
      if (item.removed !== null) {
        if (!this.removals.has(id) && !this.dropped.has(id) && !this.down) {
          const timer = setTimeout(() => void this.dropRemoved(id), UNDO_MS)
          timer.unref?.()
          this.removals.set(id, timer)
        }
        continue
      }
      clearTimeout(this.removals.get(id))
      this.removals.delete(id)
      if (this.dropped.delete(id)) await this.save(id, null)
      // A recording that ended while the card was away had no card to write to.
      else if (proof!.state === 'recording' && !this.runs.has(proof!.chatId) && !this.starting.has(id))
        await this.save(id, { ...proof!, state: 'none', reason: 'stopped' })
    }
  }

  private async dropRemoved(id: string): Promise<void> {
    this.removals.delete(id)
    if (await this.d.todos.card(id).catch(() => null)) return
    this.dropped.add(id)
    await this.d.store.drop(id).catch((e: unknown) => console.error('removing a proof failed:', codeOf(e)))
  }

  /** Start-up: what this machine was filming is over, and files without a card go. Another machine's proofs stay as they are. */
  async start(): Promise<void> {
    const host = await this.host()
    const keep = new Map<string, string>()
    for (const item of await this.d.todos.withProof()) {
      const proof = item.proof!
      if (proof.host !== host) continue
      // Its files go in the sweep below, so a later Undo must not bring back a player with nothing in it.
      if (item.removed !== null) {
        this.dropped.add(item.id)
        continue
      }
      // Its hidden message may still be queued: sent now, it would film for nobody.
      if (proof.state === 'recording') await this.d.unqueue(proof.chatId, proof.id).catch(() => false)
      if (proof.state === 'recording') await this.save(item.id, { ...proof, state: 'none', reason: 'restarted' })
      else if (proof.kind) keep.set(item.id, proof.id)
    }
    await this.d.store.sweep(keep)
  }

  /** Before the runs stop: no new recording, and the ones that end now say the server restarted. */
  stop(): void {
    this.down = true
    this.afterCheck.clear()
    for (const timer of this.removals.values()) clearTimeout(timer)
    this.removals.clear()
  }

  /** After the runs stopped: every card has its result before the data folder is let go. */
  async shutdown(): Promise<void> {
    this.stop()
    await Promise.all([...this.runs].map(([chatId, run]) => this.settle(chatId, run, 'stopped')))
  }
}
