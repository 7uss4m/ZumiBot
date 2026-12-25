import { isLocked, TELEPORT_TEXT } from '@zumibot/shared/teleport'
import type { SentCommand } from '@zumibot/shared/commands'
import { RESUME_TEXT } from '@zumibot/shared/pause'
import type { CapPause } from '@zumibot/shared/spendCaps'
import type { PickMark } from '@zumibot/shared/picks'
import { holdsVisibleTask, RUN_ITEM_FIXED, type RunMark } from '@zumibot/shared/runBlocks'
import type { CardAsk } from '@zumibot/shared/todos'
import {
  isGroup,
  type Attachment,
  type ChatItem,
  type ChatMeta,
  type ChatPush,
  type GroupInfo,
  type GuestMark,
  type QueuedTask,
  type SendResult,
  type WorkflowSent
} from '@zumibot/shared/types'
import type { AttachmentStore } from '../attachments/attachmentStore'
import type { ChatStore } from '../store/chatStore'
import type { ChatService } from './chatService'
import type { GroupService } from './groupService'

export const TASKS_MAX = 50

// A message sent into a running reply sits inside that turn: the session has no cut point before it alone.
export const STEERED_ITEM_FIXED = 'A message sent into a running reply cannot be edited or sent again'

// A build without the hook could only wait for the reply's own end, which would look like a Pause that does nothing.
export const PAUSE_UNAVAILABLE = 'Pause is unavailable: the pause hook is missing from this build'

/**
 * Who sends a message: the user's own goes into a paused chat and ends the pause; a routine's (and a usage limit wait's
 * own `continue`) waits there for Resume.
 */
// 'process': a background process's wake-up (core/processes/processWakes.ts). Like a routine's, never the user's own message;
// unlike one, it never ends a usage limit wait, and queues behind it.
// 'run': the result of a Run button's command, sent to the agent that wrote it. The user's own message in effect (not auto),
// but it waits out a pause and a usage limit wait like a routine's, and ends neither. The user never sees its task, so it is
// never held (`held`): nothing they can press would let it go.
// 'shift': a Night Shift start, retry or attempt. Unattended like a routine's: auto, and held in a paused chat.
// 'later': the user's own /later message, going in at its time (agent-commands.md, /later). Their words (not auto), but they are not there to
// see it go: like 'run' it waits out a pause and a usage limit wait and ends neither; unlike 'run' its task is visible.
// 'autopilot': an Autopilot card's message (its goal, review findings, the commit nudge). Unattended: auto, held in a paused chat.
export type SendFrom = 'user' | 'routine' | 'process' | 'run' | 'shift' | 'later' | 'autopilot'

/** Whether the message counts as unattended: a routine's, a process's and a shift's do. */
export const autoFor = (from: SendFrom): true | undefined =>
  from === 'routine' || from === 'process' || from === 'shift' || from === 'autopilot' ? true : undefined

export interface TaskQueueDeps {
  store: Pick<ChatStore, 'get' | 'list' | 'loadItems' | 'addTask' | 'takeTask' | 'dropTask' | 'holdTasks' | 'patchInPlace' | 'saveItems'>
  chats: Pick<
    ChatService,
    | 'isRunning'
    | 'send'
    | 'rerun'
    | 'stop'
    | 'whenIdle'
    | 'switchVersion'
    | 'compact'
    | 'canPause'
    | 'setPauseFlag'
    | 'finishPause'
    | 'steer'
  >
  groups: Pick<GroupService, 'send' | 'rerun' | 'compact' | 'requestPause' | 'resume'>
  files: Pick<AttachmentStore, 'commit' | 'removeFiles'>
  push(p: ChatPush): void
  now(): number
  newId(): string
  // A message goes in, or the visible history changes (an edit, a version switch): a usage limit wait ends. Never a
  // compact, which adds no message. Awaited under the lock before the run starts; a failure only logs.
  onNewTurn?(chatId: string): Promise<void>
  // Resume is about to send its Continue under messageId: a routine run the pause stopped follows that turn. Called
  // before the send starts, so the run is moved on before any event of the new turn; a throw only logs.
  onResume?(chatId: string, messageId: string): void
  // A spend cap's pause ended by the user (Resume, or taking over the chat): the cap allows one more cap's worth. Awaited under
  // the lock before the turn starts, so the new turn is measured against the raised limit; a throw only logs.
  capOverride?(chatId: string, cap: CapPause): Promise<void>
  // Resolves once the usage limit wait has looked at the chat's last turn (the check its idle started): a wait it stores
  // holds the queued tasks. The pump awaits it under the lock, before it reads the chat; it never rejects.
  limitChecked?(chatId: string): Promise<void>
  // True when a live invite covering this chat has spent its cap: a queued guest message is then dropped, not run.
  guestCapped?(chat: ChatMeta): boolean
  // The other refusals guest:send checks at send time (Turbo, a cap the agent's engine cannot count), read again when the pump
  // starts a queued guest message: the owner may have switched modes meanwhile. The refusal text, or null.
  guestRefusal?(chat: ChatMeta): Promise<string | null>
}

export const GUEST_CAP_TEXT = 'This invite reached its spend cap'
const GUEST_FAILED_TEXT = 'Something went wrong.'

// The optional tail of a service call: no trailing undefined, so a send without them reaches the services as before.
// A to-do message without a command still passes the command slot (undefined) to reach its place.
type Tail = [command?: SentCommand, todo?: true]
const withTail = (call: (...tail: Tail) => Promise<void>, command?: SentCommand, todo?: true): Promise<void> =>
  todo ? call(command, true) : command ? call(command) : call()
// A room's post takes the workflow Chat step's sender in the slot after the to-do flag, then `auto` (a routine's or workflow's
// message, not typed by the user: the room stays unattended until the user types into it).
const withSent = (
  call: (
    ...tail: [
      command?: SentCommand,
      todo?: true,
      sent?: WorkflowSent,
      auto?: true,
      run?: RunMark,
      later?: number,
      picks?: PickMark[],
      guest?: GuestMark
    ]
  ) => Promise<void>,
  command?: SentCommand,
  todo?: true,
  sent?: WorkflowSent,
  auto?: true,
  run?: RunMark,
  later?: number,
  picks?: PickMark[],
  guest?: GuestMark
): Promise<void> =>
  guest
    ? call(command, todo, sent, auto, run, later, picks, guest)
    : picks
      ? call(command, todo, sent, auto, run, later, picks)
      : later !== undefined
        ? call(command, todo, sent, auto, run, later)
        : run
          ? call(command, todo, sent, auto, run)
          : auto
            ? call(command, todo, sent, true)
            : sent
              ? call(command, todo, sent)
              : withTail(call, command, todo)
// A single chat's send takes `auto` in the slot after the to-do flag, the sender after it, then a card comment's context
// (only set when there is one, so every other call keeps its exact arguments), then a Run result's mark likewise, then a /later's,
// then the picked elements.
const withAuto = (
  call: (
    ...tail: [
      command?: SentCommand,
      todo?: true,
      auto?: true,
      sent?: WorkflowSent,
      cardAsk?: CardAsk,
      run?: RunMark,
      later?: number,
      picks?: PickMark[],
      guest?: GuestMark
    ]
  ) => Promise<void>,
  command?: SentCommand,
  todo?: true,
  auto?: true,
  sent?: WorkflowSent,
  cardAsk?: CardAsk,
  run?: RunMark,
  later?: number,
  picks?: PickMark[],
  guest?: GuestMark
): Promise<void> =>
  guest
    ? call(command, todo, auto, sent, cardAsk, run, later, picks, guest)
    : picks
      ? call(command, todo, auto, sent, cardAsk, run, later, picks)
      : later !== undefined
        ? call(command, todo, auto, sent, cardAsk, run, later)
        : run
          ? call(command, todo, auto, sent, cardAsk, run)
          : cardAsk
            ? call(command, todo, auto, sent, cardAsk)
            : sent
              ? call(command, todo, auto, sent)
              : auto
                ? call(command, todo, true)
                : withTail(call, command, todo)

/** A run started under the lock. Wrapped so the lock's promise does not wait for it. */
interface Started {
  run: Promise<void>
}

// A chat deleted while its tasks wait is not an error.
const chatGone = (e: unknown) => e instanceof Error && e.message.startsWith('Chat not found')

const failed = (e: unknown) => {
  if (!chatGone(e)) console.error('sending a queued message failed:', e)
}

// Only the code: an fs error names the data folder.
const logCode = (what: string, e: unknown) => {
  const code = (e as { code?: unknown } | null)?.code
  console.error(what, typeof code === 'string' ? code : 'error')
}

const unpaused = ({ paused: _gone, ...g }: GroupInfo): GroupInfo => g

/**
 * The user took over a paused chat (a message of their own, Send now, an edit, a version switch): the pause is over, and
 * so are the turns a paused room saved for Resume. Queued tasks stay held, as in any held tray; a tray with none the user
 * can see is not left held, or what the user sends during the new reply would wait too (and a Run result would wait
 * forever). Null (no write) when the chat is not paused.
 */
const takeOverPatch = (cur: ChatMeta): Partial<Omit<ChatMeta, 'id' | 'updatedAt'>> | null =>
  cur.pause === undefined
    ? null
    : {
        pause: undefined,
        pauseCap: undefined,
        held: holdsVisibleTask(cur.tasks) ? true : undefined,
        ...(cur.group?.paused ? { group: unpaused(cur.group) } : {})
      }

/**
 * Messages sent while a chat runs wait here as tasks (in the chat's meta) and go in one per run, oldest first.
 * Every run of a chat starts through this queue, under its per-chat lock.
 */
/** once: drop a message whose id the chat already holds (a redelivered channel update). committed: called once the message is
 * stored, queued or dropped, before its turn ends (submit itself settles only when a started turn ends). */
export interface SubmitOptions {
  once?: true
  // A card comment's @mention: the card's context, which the agent reads with the comment (single chats only).
  cardAsk?: CardAsk
  // The mark of a Run result (from 'run'): travels with the message onto the user item.
  run?: RunMark
  // A /later message's time (from 'later'): travels with the message onto the user item, for the bubble's note.
  later?: number
  // Picked page elements, frozen by the handler: they travel with the message (task, steer and user item).
  picks?: PickMark[]
  // A scoped-invite guest's message (rpc/handlers/guestHandlers.ts): travels with it onto the user item and the agent's prompt.
  guest?: GuestMark
  // The composer's Enter: into the chat's running reply where one takes it (docs/architecture/mid-turn-messages.md), else as without.
  steer?: true
  committed?: (r: SendResult | 'duplicate') => void
}

export class TaskQueue {
  private locks = new Map<string, Promise<unknown>>()
  // Chats whose run is started but may not have claimed yet: GroupService.post claims only after a few awaits.
  private dispatching = new Set<string>()
  // The run of each chat's latest launch, so a rerun can wait for a room's post still on its way.
  private launches = new Map<string, Promise<void>>()
  // Chats whose compaction this queue started: Pause refuses them before the service has stored `compacting`.
  private compacts = new Set<string>()
  private down = false

  constructor(private d: TaskQueueDeps) {}

  exclusive<T>(chatId: string, fn: (meta: ChatMeta) => Promise<T>): Promise<T> {
    return this.serial(
      chatId,
      async () => {
        const meta = await this.d.store.get(chatId)
        if (!meta) throw new Error(`Chat not found: ${chatId}`)
        if (this.busy(chatId) || meta.inFlight || meta.compacting) throw new Error('Chat is busy')
        return fn(meta)
      },
      false
    )
  }

  /**
   * Queues while the chat runs or older tasks wait (a paused group's held tasks don't count), else sends as today.
   * A paused (or pausing) chat starts nothing by itself: a routine's message waits there, held, for Resume, while the
   * user's own goes straight into the idle chat and ends the pause. 'sent' resolves when a single chat's turn ends / a
   * group message is posted.
   */
  async submit(
    chatId: string,
    text: string,
    stagedIds: string[],
    replyTo?: string,
    messageId?: string,
    command?: SentCommand,
    todo?: true,
    from: SendFrom = 'user',
    workflowSent?: WorkflowSent,
    opts?: SubmitOptions
  ): Promise<SendResult | 'duplicate'> {
    const { store, files, push, now, newId } = this.d
    if (text.trim() === '' && stagedIds.length === 0 && !opts?.picks?.length) throw new Error('Message is empty')
    // Late triggers (a webhook, a scheduler tick) must not start a run after stopAll has finished.
    if (this.down) throw new Error('Server is shutting down')
    const out = await this.serial(chatId, async (): Promise<Started | { idle: boolean } | { duplicate: true } | { steered: true }> => {
      const meta = await store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`) // before any commit: no orphan attachment folder
      // Under the lock, so a redelivered channel update racing its first delivery is still seen.
      if (opts?.once && messageId !== undefined && (await this.holds(meta, messageId))) return { duplicate: true }
      const paused = meta.pause !== undefined
      // Older tasks go first (a send racing a run's end lands here), except while they are held (an Edit or Resend
      // stopped the reply), wait out a usage limit, in a paused chat, or in a group the hop cap paused: there the new
      // message goes straight in and the tasks stay where they are. A Run result or a process's wake-up waits out a usage
      // limit itself: the wait's continue goes first, and it follows that turn.
      const waiting =
        ((from === 'run' || from === 'process' || from === 'later') && meta.resume !== undefined) ||
        (!paused &&
          (meta.tasks?.length ?? 0) > 0 &&
          !meta.held &&
          meta.resume === undefined &&
          !(isGroup(meta) && (await this.paused(chatId))))
      const idle = !this.busy(chatId)
      if (this.down) throw new Error('Server is shutting down') // closed while this waited for the lock or the store
      // A new message, sent or queued, ends a usage limit wait; a Run result or a process's wake-up is not one the user
      // wrote, and a /later was written before the wait began, so none of them does.
      if (from !== 'run' && from !== 'process' && from !== 'later') await this.newTurn(chatId)
      if (idle && !waiting && (!paused || from === 'user')) {
        const attachments = await files.commit(chatId, stagedIds)
        if (paused) {
          const over = await this.takeOver(chatId)
          if (over) this.pushMeta(over)
        }
        if (opts?.once && messageId !== undefined) this.recent.add(messageId)
        return this.launch(
          meta,
          text,
          attachments,
          replyTo,
          messageId,
          command,
          todo,
          autoFor(from),
          workflowSent,
          opts?.cardAsk,
          opts?.run,
          opts?.later,
          opts?.picks,
          opts?.guest
        )
      }
      // Before commit, so a send that is bound to fail moves no files. Unread steers wait too, so they count.
      if ((meta.tasks?.length ?? 0) + (meta.steering?.length ?? 0) >= TASKS_MAX)
        throw new Error(`A chat can hold at most ${TASKS_MAX} queued messages`)
      // Committed now: staged files are cleared on server start, so they can't wait in staging.
      const attachments = await files.commit(chatId, stagedIds)
      const task: QueuedTask = {
        id: messageId ?? newId(),
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(replyTo !== undefined ? { replyTo } : {}),
        ...(command ? { command } : {}),
        ...(todo ? { todo } : {}),
        ...(autoFor(from) ? { auto: true as const } : {}),
        ...(workflowSent ? { workflowSent } : {}),
        ...(opts?.cardAsk ? { cardAsk: opts.cardAsk } : {}),
        ...(opts?.run ? { run: opts.run } : {}),
        ...(opts?.later !== undefined ? { later: opts.later } : {}),
        ...(opts?.picks?.length ? { picks: opts.picks } : {}),
        ...(opts?.guest ? { guest: opts.guest } : {}),
        ts: now()
      }
      // Only the user's own plain message goes into a running reply: a command or /todo is read only at a turn's start (a typed
      // `/name` the menu did not resolve, a skill or a built-in, too: mid-turn the CLI would read it as plain text), and a
      // routine's, a card's or a Run result's message is not one they typed. The service says no where its turn takes none.
      const steers =
        opts?.steer === true &&
        from === 'user' &&
        !text.trimStart().startsWith('/') &&
        !idle &&
        !paused &&
        !isGroup(meta) &&
        !meta.compacting &&
        !meta.proofTurn &&
        meta.resume === undefined &&
        !command &&
        !todo &&
        !opts.once &&
        !opts.cardAsk &&
        !opts.run
      if (steers && (await this.d.chats.steer(chatId, task))) return { steered: true as const }
      // A paused chat's tray is held in the same write, also after the user emptied it (the last task out clears held); a
      // Run result's never is.
      push({ chatId, kind: 'meta', meta: await store.addTask(chatId, task, paused) })
      return { idle }
    })
    if ('duplicate' in out) {
      opts?.committed?.('duplicate')
      return 'duplicate'
    }
    if ('steered' in out) {
      opts?.committed?.('steered')
      return 'steered'
    }
    if (!('run' in out)) {
      opts?.committed?.('queued')
      // Queued on an idle chat: no run's end will pump it, so pump now. After the lock, since pump takes it too.
      if (out.idle) void this.pump(chatId)
      return 'queued'
    }
    opts?.committed?.('sent')
    // Outside the lock: a single chat's turn lasts until it ends, and sends meanwhile must still queue.
    await out.run
    return 'sent'
  }

  // Ids of once-only messages launched by this process: a turn writes its user item a moment after launch, and a
  // redelivery in that moment must still be seen. Bounded; the items cover anything older.
  private recent = new Set<string>()

  /** The chat already holds this message: stored, queued, or just launched. */
  private async holds(meta: ChatMeta, messageId: string): Promise<boolean> {
    if (this.recent.has(messageId) || meta.tasks?.some((t) => t.id === messageId)) return true
    if (this.recent.size > 1000) this.recent.delete(this.recent.values().next().value as string)
    return (await this.d.store.loadItems(meta.id)).some((i) => i.id === messageId)
  }

  /** Sends one chosen task now (the task's Enter button); the UI offers it only while the chat is idle. */
  async sendTask(chatId: string, taskId: string): Promise<SendResult> {
    const started = await this.serial(chatId, async (): Promise<Started> => {
      if (this.busy(chatId)) throw new Error('Chat is busy')
      const before = await this.d.store.get(chatId)
      if (!before) throw new Error(`Chat not found: ${chatId}`)
      // Send now is the user's own message: it ends a usage limit wait, and in a paused chat the pause, as one they type
      // does. Before the task is taken, so a crash in between loses no task.
      if (before.tasks?.some((t) => t.id === taskId)) {
        await this.newTurn(chatId)
        if (before.pause !== undefined) await this.takeOver(chatId)
      }
      const { task, meta } = await this.d.store.dropTask(chatId, taskId)
      if (!task) throw new Error('Queued message not found')
      // Its files stay: they go with the sent message. Launched before the push, so a failed push can't lose it.
      const started = this.launchTask(meta, task)
      this.pushMeta(meta)
      return started
    })
    await started.run
    return 'sent'
  }

  /**
   * Runs a message again as a new version (Edit's text, or null for Resend). A running reply is stopped first and the
   * queued tasks are held, so neither the stop nor the new version's end starts one. Resolves when a single chat's turn
   * ends / a room's message is posted.
   */
  async rerun(chatId: string, userId: string, text: string | null, command?: SentCommand, todo?: true): Promise<void> {
    const { store, chats, groups } = this.d
    if (this.down) throw new Error('Server is shutting down')
    const started = await this.serial(chatId, async (): Promise<Started> => {
      if (this.down) throw new Error('Server is shutting down')
      const meta = await store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      // Checked before the stop, so a stale id (another tab switched versions) or an empty edit can't cost the user the
      // reply that is running. The services check again once they have the chat.
      const old = (await store.loadItems(chatId)).find((i) => i.type === 'user' && i.id === userId)
      if (old?.type !== 'user') throw new Error('Message not found')
      if (old.run) throw new Error(RUN_ITEM_FIXED)
      if (old.steered) throw new Error(STEERED_ITEM_FIXED)
      if ((text ?? old.text).trim() === '' && !old.attachments?.length && !old.picks?.length) throw new Error('Message is empty')
      await this.newTurn(chatId)
      // Only an edit that stops a reply holds the tray; on an idle chat the tasks are left as they are. Held BEFORE the
      // stop is sent, so even a stop that can't finish (or a shutdown) never lets its idle start the oldest task.
      if (this.busy(chatId)) {
        const held = await store.holdTasks(chatId)
        if (held.held && !meta.held) this.pushMeta(held)
        await this.stopAndWait(chatId)
        if (this.down) throw new Error('Server is shutting down') // closed while the stop settled
      }
      // An edit is the user taking over: a pause is over, also one the stop above just landed. Held tasks stay held.
      const over = await this.takeOver(chatId)
      if (over) this.pushMeta(over)
      return this.begin(chatId, () =>
        withTail(
          (...tail) => (isGroup(meta) ? groups.rerun(chatId, userId, text, ...tail) : chats.rerun(chatId, userId, text, ...tail)),
          command,
          todo
        )
      )
    })
    await started.run
  }

  /**
   * Shows another version of a message. Refused while the chat runs. Nothing the user can see is woken afterwards, on
   * purpose: the lock keeps every send out until the switch is over, so none queues behind it, and tasks that wait on an
   * idle chat are held or belong to a paused room, which the switch must not start (it holds them, see below). A Run
   * result the switch freed (it ended a pause or a usage limit wait) is never held, so the queue is woken for it.
   */
  async switchVersion(chatId: string, userId: string, index: number): Promise<void> {
    const left = await this.serial(chatId, async () => {
      if (this.busy(chatId)) throw new Error('Chat is busy')
      await this.newTurn(chatId)
      await this.d.chats.switchVersion(chatId, userId, index)
      const meta = await this.d.store.get(chatId)
      // The user moved the history the pause stopped in, so it is over, as after an edit (its tasks stay held).
      if (meta?.pause !== undefined) {
        const over = await this.takeOver(chatId)
        if (over) this.pushMeta(over)
        return over ?? meta
      }
      // The switch can move a paused room's `paused` notice into a hidden version, which would leave its tasks neither
      // paused nor held on an idle chat. Held, they wait for the user (a restart's resume() skips them too).
      if (meta?.tasks?.length && !meta.held) this.pushMeta(await this.d.store.holdTasks(chatId))
      return meta
    })
    // After the lock, since pump takes it too.
    if (left?.tasks?.some((t) => t.run !== undefined)) void this.pump(chatId)
  }

  /**
   * Pause (chats:pause): the agent's new tool calls are blocked while its running ones (subagents included) finish, the
   * reply wraps up, and nothing starts until Resume or a message of the user's own. ChatService, or the room, lands it
   * when the run ends, however it ends.
   */
  pause(chatId: string, cap?: CapPause): Promise<void> {
    const { store, chats, groups } = this.d
    return this.serial(
      chatId,
      async () => {
        if (!(await chats.canPause(chatId))) throw new Error(PAUSE_UNAVAILABLE)
        if (!this.busy(chatId)) throw new Error('Chat is not running')
        const meta = await store.get(chatId)
        if (!meta) throw new Error(`Chat not found: ${chatId}`)
        // A compaction has no pause hook and lands no pause.
        if (this.compacts.has(chatId) || meta.compacting || meta.group?.active.some((a) => a.compacting))
          throw new Error('Chat is compacting')
        if (meta.pause !== undefined) throw new Error('Chat is already paused')
        // Stored before the flag: before a spawn ChatService drops a flag the stored state does not back. Held at once,
        // even with an empty tray, so a restart mid-pause keeps the tray held and what is sent meanwhile waits too.
        // A spend cap's pause keeps why, for the notice it lands with and for the limit Resume raises.
        const set = await store.patchInPlace(chatId, (cur) =>
          cur.pause === undefined ? { pause: 'pausing', held: true, ...(cap ? { pauseCap: cap } : {}) } : null
        )
        if (!set) throw new Error(`Chat not found: ${chatId}`)
        // Snapshot active members before cancellation can finish their turns.
        if (isGroup(meta)) groups.requestPause(chatId)
        try {
          // A cap's flag holds its word for the hook; the user's own Pause calls it as it always did.
          await (cap ? chats.setPauseFlag(chatId, true, true) : chats.setPauseFlag(chatId, true))
        } catch (e) {
          // The stored state still lands the pause when the reply ends; only the wrap-up isn't hurried.
          logCode('writing the pause flag failed:', e)
        }
        // Read again: the run may have ended and pushed `paused` meanwhile, which a stale `pausing` must not cover up.
        const fresh = await store.get(chatId)
        if (fresh) this.pushMeta(fresh)
      },
      false
    )
  }

  /**
   * Resume (chats:resume) of a paused chat: the pause and the held tray end in one write, then Continue goes in (a room's
   * GroupService addresses the members the pause stopped and queues its saved turns again). Resolves when a single chat's
   * turn ends / a room's message is posted, like sendTask; the queued tasks go on after it.
   */
  async resumePaused(chatId: string): Promise<void> {
    const { store, chats, groups } = this.d
    if (this.down) throw new Error('Server is shutting down')
    const started = await this.serial(chatId, async (): Promise<Started> => {
      if (this.down) throw new Error('Server is shutting down')
      if (this.busy(chatId)) throw new Error('Chat is busy')
      const meta = await store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      if (meta.pause !== 'paused') throw new Error('Chat is not paused')
      // A guest's turn goes on as a guest's, with no ZumiBot bridges (a room keeps that itself: GroupService.resume reads what the
      // pause saved). Checked again as the pump does: Turbo or the cap may have changed while it was paused. Refused: it stays paused.
      const guest = await this.guestOfTurn(meta)
      if (guest) {
        const stop = await this.guestStopped(meta)
        if (stop !== null) {
          await this.dropGuest(meta, stop)
          throw new Error(stop)
        }
      }
      // Continue is a new message: a usage limit wait stored as the pause landed ends with it.
      await this.newTurn(chatId)
      // A room's saved turns stay: GroupService.resume reads them.
      const cleared = await store.patchInPlace(chatId, (cur) =>
        cur.pause === 'paused' ? { pause: undefined, pauseCap: undefined, held: undefined } : null
      )
      if (!cleared) throw new Error('Chat is not paused')
      this.pushMeta(cleared)
      if (meta.pauseCap) await this.overrideCap(chatId, meta.pauseCap)
      const messageId = this.d.newId()
      try {
        this.d.onResume?.(chatId, messageId)
      } catch (e) {
        console.error('telling the routines about a Resume failed:', e instanceof Error ? e.message : e)
      }
      // Under the lock, right after the write: no pump starts a task first (a room's post of one drops the saved turns).
      return this.begin(chatId, () =>
        isGroup(meta)
          ? groups.resume(chatId, messageId)
          : withAuto(
              (...tail) => chats.send(chatId, RESUME_TEXT, [], undefined, messageId, ...tail),
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              guest
            )
      )
    })
    await started.run
  }

  /**
   * A usage limit wait's continue (at the reset, or the user's Continue now): goes in at once, ahead of the queued tasks,
   * which follow its turn. Only while the wait on `after`'s turn still stands in an idle chat that is not paused: 'gone'
   * when the wait ended meanwhile (a send got the lock first), 'busy' while a compaction runs (its end arms the wait
   * again). Resolves once the run is started, not when it ends.
   */
  async continueLimit(
    chatId: string,
    text: string,
    messageId: string,
    after: string,
    from: SendFrom
  ): Promise<'started' | 'gone' | 'busy'> {
    if (this.down) throw new Error('Server is shutting down')
    const out = await this.serial(chatId, async (): Promise<Started | 'gone' | 'busy'> => {
      if (this.down) throw new Error('Server is shutting down')
      const meta = await this.d.store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      if (meta.resume?.after !== after || meta.pause !== undefined) return 'gone'
      if (this.busy(chatId)) return 'busy'
      // The turn the wait stopped may be a guest's: its continue runs as a guest's too, never with the owner's bridges.
      const guest = await this.guestOfTurn(meta, after)
      // Checked again as the pump does (Turbo or the cap may have changed meanwhile): refused, the wait ends, nothing runs, the guest
      // is told, and the tasks the wait held go on.
      const stop = guest ? await this.guestStopped(meta) : null
      if (stop !== null) {
        await this.newTurn(chatId)
        const now = await this.d.store.get(chatId)
        if (now) await this.dropGuest(now, stop)
        this.idle(chatId)
        return 'gone'
      }
      // The continue is a new message: the wait ends with it, so its own turn's end lets the tasks go.
      await this.newTurn(chatId)
      return this.launch(
        meta,
        text,
        [],
        undefined,
        messageId,
        undefined,
        undefined,
        autoFor(from),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        guest
      )
    })
    if (typeof out === 'string') return out
    void out.run.catch(failed)
    return 'started'
  }

  /**
   * Compacts a single chat's agent, or one member of a room (`agent`), while the chat is idle. Messages sent meanwhile
   * queue as tasks, and go in once it ends. Resolves when the compaction ends.
   */
  async compact(chatId: string, note: string, agent?: string): Promise<void> {
    if (this.down) throw new Error('Server is shutting down')
    const started = await this.serial(chatId, async (): Promise<Started> => {
      if (this.down) throw new Error('Server is shutting down')
      if (this.busy(chatId)) throw new Error('Chat is busy')
      const meta = await this.d.store.get(chatId)
      if (!meta) throw new Error(`Chat not found: ${chatId}`)
      if (isGroup(meta) && agent === undefined) throw new Error('Pick the member to compact')
      this.compacts.add(chatId)
      return this.begin(chatId, async () => {
        try {
          await (isGroup(meta) ? this.d.groups.compact(chatId, agent!, note) : this.d.chats.compact(chatId, note))
        } finally {
          this.compacts.delete(chatId)
        }
      })
    })
    await started.run
  }

  /** Removes a queued task and its files; one already sent (the × raced its dispatch) is left alone. True when it removed one. */
  async drop(chatId: string, taskId: string): Promise<boolean> {
    const { task, meta } = await this.d.store.dropTask(chatId, taskId)
    if (!task) return false
    this.pushMeta(meta)
    const ids = (task.attachments ?? []).map((a) => a.id)
    // The task is gone either way: leftover files only cost disk, so the drop still succeeds.
    if (ids.length > 0)
      await this.d.files.removeFiles(chatId, ids).catch((e: unknown) => console.error("removing a queued message's files failed:", e))
    return true
  }

  /** Server closing: runs stopped from here on must not start the next task. Tasks stay saved; resume() sends them next start. */
  shutdown(): void {
    this.down = true
  }

  /** Wired to ChatServiceDeps.onIdle. Deferred and never throws: release calls it from a .finally of the user's send. */
  idle(chatId: string): void {
    queueMicrotask(() => void this.pump(chatId))
  }

  /**
   * Startup, after interrupted chats are recovered: sends the oldest task of every chat that holds tasks, except held or
   * paused ones, a paused group's and one waiting out a usage limit (its continue goes first). A held tray's Run results
   * still go, oldest first.
   */
  async resume(): Promise<void> {
    const chats = await this.d.store.list()
    await Promise.all(chats.filter((c) => (c.tasks?.length ?? 0) > 0).map((c) => this.pump(c.id)))
  }

  private async newTurn(chatId: string): Promise<void> {
    try {
      await this.d.onNewTurn?.(chatId)
    } catch (e) {
      console.error('ending a usage limit wait failed:', e instanceof Error ? e.message : e)
    }
  }

  // The guest behind a turn a continue or a Resume goes on with: the guest mark of the user item `after` names, else of the newest
  // one (a missing item must not fail open). A room whose stored flag says a guest's chain ran (`GroupInfo.guest`, or the flag its
  // pause saved) stays a guest's although an owner message joined it: the newest guest mark of its items, or a bare one.
  private async guestOfTurn(meta: ChatMeta, after?: string): Promise<GuestMark | undefined> {
    const items = await this.d.store.loadItems(meta.id)
    const users = items.filter((i): i is Extract<ChatItem, { type: 'user' }> => i.type === 'user')
    const turn = (after === undefined ? undefined : users.find((u) => u.id === after)) ?? users[users.length - 1]
    // Stored items always carry the invite (only a guest's own view drops it); an absent one still marks a guest turn.
    const markOf = (u: { guest?: { name: string; invite?: string } } | undefined): GuestMark | undefined =>
      u?.guest ? { name: u.guest.name, invite: u.guest.invite ?? '' } : undefined
    const own = markOf(turn)
    if (own || !isGroup(meta) || (meta.group.guest !== true && meta.group.paused?.guest !== true)) return own
    return markOf([...users].reverse().find((u) => u.guest)) ?? { name: 'Guest', invite: '' }
  }

  // Why a guest's message may not start now, or null: its invite is over its cap, or what guest:send refuses (Turbo, a cap the
  // engine cannot count) changed while it waited. A check that fails fails closed; the log names the error, never a message.
  private async guestStopped(meta: ChatMeta): Promise<string | null> {
    if (this.d.guestCapped?.(meta) === true) return GUEST_CAP_TEXT
    if (!this.d.guestRefusal) return null
    try {
      return await this.d.guestRefusal(meta)
    } catch (e) {
      console.error('re-checking a guest message failed:', e instanceof Error ? e.message : 'error')
      return GUEST_FAILED_TEXT
    }
  }

  private busy(chatId: string): boolean {
    return this.d.chats.isRunning(chatId) || this.dispatching.has(chatId)
  }

  /** Sends the oldest task when the chat is idle. Resolves once the run is started, not when it ends. Never rejects. */
  private async pump(chatId: string): Promise<void> {
    if (this.down) return
    let again = false
    try {
      const started = await this.serial(
        chatId,
        async (): Promise<Started | null> => {
          if (this.down) return null // closed while this waited for the lock
          if (this.busy(chatId)) return null // its run's idle, or the dispatch's own pump, comes later
          // The idle that woke this pump also started the usage limit check: a wait it stores must stop the next task.
          await this.d.limitChecked?.(chatId)
          if (this.down || this.busy(chatId)) return null
          const meta = await this.d.store.get(chatId)
          if (!meta || isLocked(meta)) return null
          // A Pause pressed as the reply ended, after the end looked for one: it lands here, on the idle chat.
          if (meta.pause === 'pausing') {
            await this.land(chatId)
            return null
          }
          if (meta.pause) return null // paused: nothing starts by itself, held or not, until Resume or the user's own message
          if (!meta.tasks?.length) return null
          // Held: the tasks wait for the user (Send now, or a message of their own; also after a restart). A Run result's
          // task is never held, since the user cannot see it to let it go: the oldest of those goes on.
          const oldestRun = () => meta.tasks?.find((t) => t.run !== undefined)?.id
          let runId = meta.held ? oldestRun() : undefined
          if (meta.held && runId === undefined) return null
          // A usage limit wait: its continue goes first, at the reset (or on Continue now), and the tasks follow its turn.
          if (meta.resume) return null
          // The hop cap paused the room for the user: its tasks wait for a message, as held ones do. A Run result is let in,
          // as submit lets one into the idle room.
          if (runId === undefined && isGroup(meta) && (await this.paused(chatId))) {
            runId = oldestRun()
            if (runId === undefined) return null
          }
          const { task, meta: rest } =
            runId !== undefined ? await this.d.store.dropTask(chatId, runId) : await this.d.store.takeTask(chatId)
          if (!task) return null // dropped meanwhile
          // A guest's message that waited while the cap ran out, or that Turbo or a cap the engine cannot count now refuses: its turn
          // never starts. The guest sees why; the rest of the tray goes on.
          if (task.guest) {
            const stop = await this.guestStopped(rest)
            if (stop !== null) {
              await this.dropGuest(rest, stop)
              again = true
              return null
            }
          }
          // Launched before the push, so a failed push can't lose the task it already took.
          const started = this.launchTask(rest, task)
          this.pushMeta(rest)
          return started
        },
        false
      )
      void started?.run.catch(failed)
      if (again) void this.pump(chatId)
    } catch (e) {
      failed(e)
    }
  }

  // Idle chat, under the lock: stores the notice and tells the tabs. The dropped message leaves no user item, so no later
  // turn of the owner reads it as unanswered.
  private async dropGuest(meta: ChatMeta, text: string): Promise<void> {
    const items = [
      ...(await this.d.store.loadItems(meta.id)),
      { type: 'notice' as const, id: this.d.newId(), kind: 'stopped' as const, text, ts: this.d.now() }
    ]
    await this.d.store.saveItems(meta.id, items)
    this.pushMeta(meta)
    this.d.push({ chatId: meta.id, kind: 'items', items, clearStreaming: false })
  }

  private async land(chatId: string): Promise<void> {
    try {
      await this.d.chats.finishPause(chatId)
    } catch (e) {
      if (!chatGone(e)) logCode('pause not landed:', e)
    }
  }

  // Ends a paused chat's pause for the user (takeOverPatch). Null, with no write, when it was not paused. A spend cap's pause
  // ended so is the user going on past it, as Resume is.
  private async takeOver(chatId: string): Promise<ChatMeta | null> {
    const cap = (await this.d.store.get(chatId))?.pauseCap
    const over = await this.d.store.patchInPlace(chatId, takeOverPatch)
    if (over && cap) await this.overrideCap(chatId, cap)
    return over
  }

  private async overrideCap(chatId: string, cap: CapPause): Promise<void> {
    try {
      await this.d.capOverride?.(chatId, cap)
    } catch (e) {
      console.error('raising a spend cap failed:', e instanceof Error ? e.message : e)
    }
  }

  // The hop cap paused the room for the user: its tasks wait for a new message or a task's Enter. Stop does not hold them.
  private async paused(chatId: string): Promise<boolean> {
    const items = await this.d.store.loadItems(chatId)
    const last = items[items.length - 1]
    return last?.type === 'notice' && last.kind === 'paused'
  }

  // The services push their own meta only after an await, so this one still reaches the tabs first.
  private pushMeta(meta: ChatMeta): void {
    try {
      this.d.push({ chatId: meta.id, kind: 'meta', meta })
    } catch (e) {
      console.error('pushing the queued messages failed:', e)
    }
  }

  private launchTask(meta: ChatMeta, task: QueuedTask): Started {
    return this.launch(
      meta,
      task.text,
      task.attachments ?? [],
      task.replyTo,
      task.id,
      task.command,
      task.todo,
      task.auto,
      task.workflowSent,
      task.cardAsk,
      task.run,
      task.later,
      task.picks,
      task.guest
    )
  }

  private launch(
    meta: ChatMeta,
    text: string,
    attachments: Attachment[],
    replyTo: string | undefined,
    messageId: string | undefined,
    command?: SentCommand,
    todo?: true,
    auto?: true,
    workflowSent?: WorkflowSent,
    cardAsk?: CardAsk,
    run?: RunMark,
    later?: number,
    picks?: PickMark[],
    guest?: GuestMark
  ): Started {
    const chatId = meta.id
    return this.begin(chatId, () =>
      isGroup(meta)
        ? withSent(
            (...tail) => this.d.groups.send(chatId, text, attachments, replyTo, messageId, ...tail),
            command,
            todo,
            workflowSent,
            auto,
            run,
            later,
            picks,
            guest
          )
        : withAuto(
            (...tail) => this.d.chats.send(chatId, text, attachments, replyTo, messageId, ...tail),
            command,
            todo,
            auto,
            workflowSent,
            cardAsk,
            run,
            later,
            picks,
            guest
          )
    )
  }

  /** Starts a run through the chat's service. Call it under the lock, so the flag is set before the next caller looks. */
  private begin(chatId: string, start: () => Promise<void>): Started {
    this.dispatching.add(chatId)
    // Called in this tick: ChatService.send claims at once. A throw becomes a rejection, so the flag is always cleared.
    const sent = (async () => start())()
    // A room can end before its send resolves; its idle found the flag set and left the next task to this pump.
    const run: Promise<void> = sent.finally(() => {
      this.dispatching.delete(chatId)
      if (this.launches.get(chatId) === run) this.launches.delete(chatId)
      void this.pump(chatId)
    })
    this.launches.set(chatId, run)
    return { run }
  }

  // Stops what runs and waits until the chat is free. A room claims only after its post lands, so after the launch in
  // flight settles the stop is sent again. Bounded: a claim nothing can end must not spin the lock forever.
  private async stopAndWait(chatId: string): Promise<void> {
    for (let i = 0; i < 3 && this.busy(chatId); i++) {
      this.d.chats.stop(chatId)
      await this.launches.get(chatId)?.catch(() => {})
      this.d.chats.stop(chatId)
      await this.d.chats.whenIdle(chatId)
    }
    if (this.busy(chatId)) throw new Error('Chat is busy')
  }

  // Busy checks and run starts of one chat go one at a time, so two sends can't both see it idle.
  private serial<T>(chatId: string, fn: () => Promise<T>, gate = true): Promise<T> {
    const run = (this.locks.get(chatId) ?? Promise.resolve()).then(async () => {
      const meta = gate ? await this.d.store.get(chatId) : null
      if (meta && isLocked(meta)) throw new Error(TELEPORT_TEXT.locked)
      return fn()
    })
    const tail = run.catch(() => {})
    this.locks.set(chatId, tail)
    void tail.then(() => {
      if (this.locks.get(chatId) === tail) this.locks.delete(chatId)
    })
    return run
  }
}
