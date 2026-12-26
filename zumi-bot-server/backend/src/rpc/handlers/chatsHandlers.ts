import { chatSource } from '@zumibot/shared/privateChat'
import { isLocked, TELEPORT_TEXT } from '@zumibot/shared/teleport'
import type { ChatCheck } from '@zumibot/shared/chatCheck'
import { newScratchFolder } from '../../core/chat/scratchFolder'
import { agentFolder } from '../../core/agents/agentFolder'
import { switchOffForChat } from '../../core/routines/quietRun'
import { removeWatchWorkflowsOf } from '../../core/routines/watchService'
import type { ItemsLoader } from '../../core/git/agentTree'
import { laterNests, laterRest, parseLater, LATER_NESTED } from '@zumibot/shared/later'
import { isTimeZone } from '@zumibot/shared/schedule'
import { forkChat } from '../../core/chat/fork'
import { branchLine, buildBranchTree, familyOf, nextSwitch } from '../../core/chat/branchTree'
import type { BranchStep } from '@zumibot/shared/types'
import { cloneRoom } from '../../core/chat/roomClone'
import { continueChat } from '../../core/chat/chatContinue'
import { continueOn } from '../../core/chat/engineSwitch'
import { continueRefusal } from '@zumibot/shared/engineSwitch'
import { CLONE_TITLE_MAX, HANDOFF_MAX_CHARS } from '@zumibot/shared/roomClone'
import { ARCHIVE_RUNNING, archivePatch } from '@zumibot/shared/archive'
import { parseDecision } from '../../core/chat/controlProtocol'
import { groupRole, memberList, refuseCodexMembers, validateNewGroupMembers } from '../../core/groupMembers'
import { COMMIT_MESSAGE_MAX } from '@zumibot/shared/gitChanges'
import { COUNCIL_TEXT, councilRefusal, isCouncil } from '@zumibot/shared/council'
import { chatEngine, isUserOnlyAgent, isSwitchEngine, SWITCH_ENGINES, todoRefusal, type SwitchEngine } from '@zumibot/shared/engine'
import { matchAgent } from '@zumibot/shared/agentMatch'
import { voiceChatTitle } from '../../core/voice/voiceTitle'
import { OUTLINE_QUERY_MAX, outlineRows } from '@zumibot/shared/outline'
import { SEARCH_OFFSET_MAX, SEARCH_QUERY_MAX } from '@zumibot/shared/search'
import { isScratchRoot } from '@zumibot/shared/scratch'
import { ATTACH_MAX_FILES, stageErrors } from '@zumibot/shared/attachments'
import { parsePickRefs, type PickMark } from '@zumibot/shared/picks'
import type { CommandPick, SentCommand } from '@zumibot/shared/commands'
import { splitTodo } from '@zumibot/shared/todos'
import {
  COMPACT_NOTE_MAX,
  REACTIONS,
  type ChatMeta,
  type GitArea,
  type GitDiffScope,
  type GuestMark,
  type PeerReplyAnswer,
  type QuestionAnswers,
  type SendResult
} from '@zumibot/shared/types'
import { isChatMode, isEffort } from '@zumibot/shared/chatRun'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { bool, finite, isDir, messageId, str, strings, strMax } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ChatsHandlerDeps = Pick<
  HandlerDeps,
  | 'agents'
  | 'approvalsChanged'
  | 'attachments'
  | 'browserShots'
  | 'builtInCwd'
  | 'chatRemoved'
  | 'chatService'
  | 'chatTitles'
  | 'embedQueue'
  | 'human'
  | 'checks'
  | 'goals'
  | 'chats'
  | 'reminders'
  | 'commands'
  | 'conflictRadar'
  | 'feed'
  | 'gitChanges'
  | 'gitStaging'
  | 'commitMessages'
  | 'github'
  | 'groupService'
  | 'home'
  | 'later'
  | 'limits'
  | 'peerReplies'
  | 'picks'
  | 'processes'
  | 'push'
  | 'reads'
  | 'catchUps'
  | 'rewrites'
  | 'routineStore'
  | 'routinesChanged'
  | 'runner'
  | 'scheduler'
  | 'search'
  | 'settings'
  | 'side'
  | 'sidebar'
  | 'snapshots'
  | 'summaries'
  | 'tasks'
  | 'tmp'
  | 'tours'
  | 'turnTimes'
  | 'turnCosts'
  | 'workflowRunner'
  | 'workflowStore'
  | 'workflowEditing'
  | 'worktrees'
>

function cloneTitle(v: unknown): string {
  const t = str(v, 'title').trim()
  if (!t) throw new TypeError('title must not be empty')
  if (t.length > CLONE_TITLE_MAX) throw new TypeError(`title must be at most ${CLONE_TITLE_MAX} characters`)
  return t
}

function cloneHandoff(v: unknown): string | null {
  if (v === null) return null
  const t = str(v, 'handoff')
  if (!t.trim()) throw new TypeError('handoff must not be empty')
  if (t.length > HANDOFF_MAX_CHARS) throw new TypeError(`handoff must be at most ${HANDOFF_MAX_CHARS} characters`)
  return t
}

// null = Skip the question card. The per-answer checks live in ChatService (checkAnswers).
export function questionAnswers(v: unknown): QuestionAnswers | null {
  if (v === null) return null
  if (typeof v !== 'object' || Array.isArray(v)) throw new TypeError('answers must be an object or null')
  return v as QuestionAnswers
}

// Exactly the two shapes the Inbox and the chat card send; an edited text must hold something and fit the reply cap.
function peerReplyAnswer(v: unknown): PeerReplyAnswer {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('answer must be an object')
  const o = v as Record<string, unknown>
  const keys = Object.keys(o)
  if (o.decline === true && keys.length === 1) return { decline: true }
  if (o.send !== true || keys.some((k) => k !== 'send' && k !== 'text')) throw new TypeError('answer must be send or decline')
  if (o.text === undefined) return { send: true }
  const text = str(o.text, 'text')
  if (text.trim() === '') throw new TypeError('text must not be empty')
  if (text.length > ASK_REPLY_MAX) throw new TypeError(`text must be at most ${ASK_REPLY_MAX} characters`)
  return { send: true, text }
}

function attachmentIds(v: unknown): string[] {
  if (v === undefined || v === null) return [] // JSON turns an omitted argument into null
  const ids = strings(v, 'attachmentIds')
  if (ids.length > ATTACH_MAX_FILES) throw new Error(stageErrors.TOO_MANY)
  // commit() moves files one by one, so a repeated id would fail half way through.
  if (new Set(ids).size !== ids.length) throw new Error(stageErrors.GONE)
  return ids
}

/** The `/` menu's pick (composer or message editor); the server looks the prompt up itself, so only the two names and the engine marker are read. */
function commandPick(v: unknown): CommandPick | undefined {
  if (v === undefined || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof v !== 'object' || typeof o.agent !== 'string' || typeof o.name !== 'string') throw new TypeError('Invalid command')
  if (o.engine !== undefined && !(o.engine === 'claude' || o.engine === 'codex')) throw new TypeError('Invalid command')
  return o.engine === undefined ? { agent: o.agent, name: o.name } : { agent: o.agent, name: o.name, engine: o.engine }
}

/** A version position; the queue checks it against the message's versions. */
function versionIndex(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new TypeError('index must be a non-negative integer')
  return v
}

const BRANCH_DEPTH_MAX = 200

/** A branch path: version steps from a chat's start, each a message's first-version id and a version position. */
function branchPath(v: unknown): BranchStep[] {
  if (!Array.isArray(v) || v.length > BRANCH_DEPTH_MAX) throw new TypeError('path must be an array of branch steps')
  return v.map((s) => {
    const o = s as Record<string, unknown>
    if (typeof s !== 'object' || s === null) throw new TypeError('path must be an array of branch steps')
    return { root: str(o.root, 'root'), index: versionIndex(o.index) }
  })
}

function compactNote(v: unknown): string {
  const note = str(v, 'note')
  if (note.length > COMPACT_NOTE_MAX) throw new TypeError(`note must be at most ${COMPACT_NOTE_MAX} characters`)
  return note
}

function reaction(v: unknown): string {
  if (!(REACTIONS as readonly unknown[]).includes(v)) throw new TypeError('emoji must be one of the reactions')
  return v as string
}

// Which diff the Changes panel asks for; absent (null or undefined) is the uncommitted one, as before the base diff.
function gitScope(v: unknown): GitDiffScope {
  if (v === undefined || v === null) return 'uncommitted'
  if (v !== 'uncommitted' && v !== 'base') throw new TypeError("scope must be 'uncommitted' or 'base'")
  return v
}

function gitArea(v: unknown): GitArea | undefined {
  if (v === undefined || v === null) return undefined
  if (v !== 'index' && v !== 'work') throw new TypeError("area must be 'index' or 'work'")
  return v
}

function searchQuery(v: unknown): string {
  const q = str(v, 'query')
  if (q.length > SEARCH_QUERY_MAX) throw new TypeError(`query must be at most ${SEARCH_QUERY_MAX} characters`)
  return q
}

// absent (null or undefined) = the first page
function searchOffset(v: unknown): number {
  if (v === undefined || v === null) return 0
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > SEARCH_OFFSET_MAX)
    throw new TypeError(`offset must be an integer from 0 to ${SEARCH_OFFSET_MAX}`)
  return v
}

/** No folder, or the scratch root itself (a sidebar group's +): the chat gets a scratch folder. */
const wantsScratch = (cwd: unknown): boolean => cwd === null || cwd === undefined || (typeof cwd === 'string' && isScratchRoot(cwd))

function replyTo(v: unknown): string | undefined {
  return v === undefined || v === null ? undefined : str(v, 'replyTo')
}

// An A→B ask chat is B's answer to A, not a conversation: hiding its controls is not a guard, this is.
async function refuseReadOnly(chats: Pick<ChatsHandlerDeps['chats'], 'get'>, id: string): Promise<void> {
  const meta = await chats.get(id)
  if (meta && isLocked(meta)) throw new Error(TELEPORT_TEXT.locked)
  if (meta?.asked) throw new Error('This chat is read-only')
}

// A crop goes to the agent as an image only where every engine of the chat takes one (a room: each member); an ACP agent's
// image capability is not known at send time, so it gets the text block alone.
export async function takesPickImages(
  d: { chats: Pick<ChatsHandlerDeps['chats'], 'get'>; agents: Pick<ChatsHandlerDeps['agents'], 'list'> },
  id: string
): Promise<boolean> {
  const meta = await d.chats.get(id)
  if (!meta) throw new Error(`Chat not found: ${id}`)
  const list = await d.agents.list()
  const engines = meta.group ? meta.group.members.map((m) => chatEngine(meta, list, m)) : [chatEngine(meta, list)]
  return engines.every((e) => e === 'claude' || e === 'codex')
}

// Where a message ends up in the queue: chats:send's last step and a guest's whole send (sendGuestText), so the two cannot drift.
async function submitMessage(
  d: Pick<ChatsHandlerDeps, 'tasks' | 'picks'>,
  m: {
    id: string
    body: string
    files: string[]
    quoted: string | undefined
    picked: string | undefined
    command: SentCommand | undefined
    asksTodo: boolean
    steer: boolean
    marks: PickMark[]
    cropFiles: string[]
    guest?: GuestMark
  }
): Promise<SendResult | 'duplicate'> {
  const { tasks } = d
  const { id, body, files, quoted, picked, command, asksTodo, marks } = m
  // No trailing undefined: without picks or a to-do the queue sees the call as before.
  // Into the running reply where one takes it (docs/architecture/mid-turn-messages.md); submit queues a command or /todo itself.
  const into = m.steer && !asksTodo
  if (marks.length === 0) {
    if (into) return tasks.submit(id, body, files, quoted, picked, command, undefined, 'user', undefined, { steer: true })
    if (m.guest) return tasks.submit(id, body, files, quoted, picked, command, undefined, 'user', undefined, { guest: m.guest })
    return asksTodo ? tasks.submit(id, body, files, quoted, picked, command, true) : tasks.submit(id, body, files, quoted, picked, command)
  }
  // A send refused before its message is stored (queue full, shutting down, a file gone) frees the picks and drops the
  // crops, so the user can send again; once stored, the message owns them, whatever its turn then does.
  let stored = false
  try {
    return await tasks.submit(id, body, files, quoted, picked, command, asksTodo ? true : undefined, 'user', undefined, {
      ...(into ? { steer: true as const } : {}),
      picks: marks,
      committed: () => {
        stored = true
      }
    })
  } catch (error) {
    if (!stored)
      await d.picks
        .release(
          id,
          picked as string,
          marks.map((x) => x.id),
          m.cropFiles
        )
        .catch(() => {})
    throw error
  }
}

/**
 * A scoped-invite guest's message: plain text only, through the same queue step as chats:send. No attachments, picks, steer,
 * reply or command lookup, and no /todo split, so a guest's `/compact` or `/todo x` is only words (and the agent reads them
 * behind the guest prefix, see readAs). The stored item keeps the raw text and the guest.
 */
export async function sendGuestText(
  d: Pick<ChatsHandlerDeps, 'chats' | 'tasks' | 'picks'>,
  chatId: string,
  text: string,
  guest: GuestMark
): Promise<void> {
  const meta = await d.chats.get(chatId)
  if (!meta) throw new Error('Not found')
  await refuseReadOnly(d.chats, chatId)
  // A council round reads the question without the guest's name; a guest has no use for one.
  if (isCouncil({ group: meta.group })) throw new Error('Guests cannot write in a council room')
  await submitMessage(d, {
    id: chatId,
    body: text,
    files: [],
    quoted: undefined,
    picked: undefined,
    command: undefined,
    asksTodo: false,
    steer: false,
    marks: [],
    cropFiles: [],
    guest
  })
}

/** The chats:* RPC methods: single chats and group rooms, sending, versions, forks, archive and their worktrees. */
export function createChatsHandlers(
  d: ChatsHandlerDeps,
  ctx: Pick<HandlerContext, 'caps' | 'refuseWithout' | 'told' | 'isolate' | 'releaseInBackground' | 'endProcesses'>
): AreaHandlers {
  const { agents, chats, settings, sidebar, runner, workflowRunner, chatService, groupService, tasks, commands, attachments, feed } = d
  const { caps, refuseWithout, told, isolate, releaseInBackground, endProcesses } = ctx
  // Where the agent worked, for the git chip and Changes: the open chat's list is held by the feed, with the running
  // turn's calls; any other chat is read from disk.
  const itemsOf =
    (id: string): ItemsLoader =>
    async () =>
      feed.peek(id) ?? (await chats.loadItems(id))
  const gitWrite = async (
    chatId: unknown,
    act: (g: NonNullable<HandlerDeps['gitStaging']>, meta: ChatMeta, items: ItemsLoader) => Promise<void>
  ): Promise<void> => {
    const id = str(chatId, 'chatId')
    const meta = await chats.get(id)
    if (!meta) throw new Error(`Chat not found: ${id}`)
    if (!d.gitStaging) throw new Error('Not in a git repository')
    await act(d.gitStaging, meta, itemsOf(id))
    d.conflictRadar?.chatChanged(id)
  }
  const writable = (id: string): Promise<void> => refuseReadOnly(chats, id)
  // A to-do request tells the agent to use ZumiBot's to-do tools, which an agent without `bridges` does not have (and a
  // remote one would be sent ZumiBot's instruction). A room's request goes to every member that answers, so one lacking
  // member refuses it. Before the command is resolved or anything is queued.
  // Continue with…'s target: a loadable agent, so the new chat never starts with one that cannot run.
  const knownAgent = async (v: unknown): Promise<string> => {
    const name = str(v, 'agentName')
    const a = (await agents.list()).find((x) => x.name === name)
    if (!a || a.error) throw new Error(`No agent named ${name}`)
    return name
  }
  // Continue on…'s source: a single chat of a Claude agent, not on that engine already (continueRefusal).
  const refuseContinueOn = async (id: string, target: SwitchEngine) => {
    const meta = await chats.get(id)
    if (!meta) throw new Error(`Chat not found: ${id}`)
    const refusal = continueRefusal(meta, await agents.list(), target)
    if (refusal !== null) throw new Error(refusal)
    return meta
  }
  const refuseTodo = async (id: string): Promise<void> => {
    const meta = await chats.get(id)
    if (!meta) return
    const list = await agents.list()
    for (const name of meta.group ? meta.group.members : [meta.agentName]) {
      const engine = chatEngine(meta, list, meta.group ? name : undefined)
      // A Local agent gets the to-do tools only in a card's own chat.
      if (!caps(engine).bridges || (engine === 'local' && !meta.task)) throw new Error(todoRefusal(engine, name))
    }
  }
  return {
    'chats:list': () => chats.list(),
    'chats:create': async (agentName, cwd) => {
      const name = str(agentName, 'agentName')
      const fixed = d.builtInCwd(name)
      if (fixed) return chats.create(name, fixed)
      // Not remembered as the last folder: the next chat starts in a fresh one too, and a real pick stays the default.
      if (wantsScratch(cwd)) return chats.create(name, await newScratchFolder(d.home))
      const dir = str(cwd, 'cwd')
      const w = await isolate(dir, name)
      const chat = await chats.create(name, w?.cwd ?? dir, w ? { worktree: w.worktree } : undefined)
      // The folder the user picked, never the worktree: the next chat starts from the same pick.
      await settings.setLastFolder(name, dir)
      return chat
    },
    // A voice conversation's chat, in the folder the new-chat screen opens.
    'chats:createVoice': async (agentName) => {
      const named = str(agentName, 'agentName')
      // The server is the voice authority: a remote agent reads as unknown here, as `routeUtterance` reads it, so spoken words
      // never start a chat that sends them to a remote host.
      const all = (await agents.list()).filter((a) => !isUserOnlyAgent(a, caps))
      const m = matchAgent(named, all)
      if (!m.ok) throw new Error(m.reason === 'zumi-bot' ? 'Zumi Bot cannot be used in a voice chat' : `No agent named ${named}`)
      const own = await agentFolder(m.name, all, (await settings.get()).lastFolderByAgent[m.name], isDir)
      const cwd = d.builtInCwd(m.name) ?? own ?? d.home
      return chats.create(m.name, cwd, {
        title: voiceChatTitle(Date.now(), (await settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone),
        voice: true
      })
    },
    'chats:createGroup': async (members, cwd, role, modeArg) => {
      // An omitted argument arrives as null: JSON turns the client's trailing undefined into one.
      const mode = modeArg ?? undefined
      if (mode !== undefined && mode !== 'council') throw new Error('mode must be council')
      // Before the plain group checks: a council's count range and refusal text are its own.
      if (mode) {
        const refusal = councilRefusal(memberList(members), await agents.list(), caps)
        if (refusal) throw new Error(refusal)
      }
      const list = validateNewGroupMembers(members, await agents.list(), caps)
      const extra = mode ? { mode } : {}
      if (wantsScratch(cwd)) return chats.createGroup(list, await newScratchFolder(d.home), groupRole(role), extra)
      const dir = str(cwd, 'cwd')
      const w = await isolate(dir, 'room')
      const chat = await chats.createGroup(list, w?.cwd ?? dir, groupRole(role), { ...(w ? { worktree: w.worktree } : {}), ...extra })
      await settings.setLastGroupFolder(dir)
      return chat
    },
    'chats:setMembers': async (chatId, members) => {
      const id = str(chatId, 'chatId'),
        list = memberList(members)
      // A council keeps its 2 to 4 members and their engines after creation too.
      if (isCouncil({ group: (await chats.get(id))?.group })) {
        const refusal = councilRefusal(list, await agents.list(), caps)
        if (refusal) throw new Error(refusal)
      }
      refuseCodexMembers(list, await agents.list(), caps)
      return groupService.setMembers(id, list)
    },
    'chats:setRole': (chatId, role) => groupService.setRole(str(chatId, 'chatId'), groupRole(role)),
    // A page from the last push when there is one: a running turn's saves trail its pushes.
    'chats:turnEtas': () => d.turnTimes.list(),
    'chats:turnCosts': () => d.turnCosts.list(),
    'chats:items': (chatId, before, until) => {
      const id = str(chatId, 'chatId')
      const opt = (v: unknown, what: string): string | undefined => (v === undefined || v === null ? undefined : str(v, what))
      return feed.page(id, () => chats.loadItems(id), opt(before, 'before'), opt(until, 'until'))
    },
    // Read on every connect: counts live only in memory and are pushed only when they change.
    'chats:pending': () => chatService.pendingCounts(),
    // Every chat's messages, archived and asked ones too; only listed chats, so a chat removed a moment ago never shows.
    'chats:search': async (query, offset) => {
      const q = searchQuery(query)
      const from = searchOffset(offset)
      const listed = new Set((await chats.list()).map((c) => c.id))
      return d.search.search(q, from, (id) => listed.has(id))
    },
    // Deliberately not caught: a rejected send must reach the client so the user sees it.
    // TaskQueue decides: send now (single chat or group room), or queue while the chat runs.
    'chats:send': async (chatId, text, ids, reply, mid, cmd, steerArg, picksArg) => {
      const id = str(chatId, 'chatId')
      const body = str(text, 'text')
      const staged = attachmentIds(ids)
      const quoted = replyTo(reply)
      const picked = messageId(mid)
      const pick = commandPick(cmd)
      const pickRefs = parsePickRefs(picksArg)
      // The frozen blocks belong to one message, so the pick records must know which.
      if (pickRefs.length > 0 && picked === undefined) throw new Error('A message with picked elements needs a messageId')
      // The composer's Enter: true or absent (JSON turns an omitted one into null).
      const steer = steerArg === undefined || steerArg === null ? false : bool(steerArg, 'steer')
      await writable(id)
      // Resolved before queueing, so what a queued message will send is fixed now and a refusal reaches the client.
      // /todo is the handler's: the command, if any, is whatever follows it. A command with the flag asks for a list too.
      const { todo, rest } = splitTodo(body)
      if (todo) await refuseTodo(id)
      const command = await commands.forSend(id, rest, pick)
      if (command?.todos === true) await refuseTodo(id)
      // Frozen before queueing, so what a queued message will send is fixed now and a refusal reaches the client. The crops
      // join the files after the cap check on the user's own: they are not files the user attached.
      let marks: PickMark[] = []
      let frozen: { marks: PickMark[]; staged: string[] } = { marks: [], staged: [] }
      const files = [...staged]
      if (pickRefs.length > 0) {
        frozen = await d.picks.forSend(id, picked as string, body, pickRefs, await takesPickImages(d, id))
        marks = frozen.marks
        files.push(...frozen.staged)
      }
      return submitMessage(d, {
        id,
        body,
        files,
        quoted,
        picked,
        command,
        asksTodo: todo || command?.todos === true,
        steer,
        marks,
        cropFiles: frozen.staged
      })
    },
    // Edit, resend and version switches go through the queue, never the services: its lock keeps two runs from overlapping.
    // Like chats:send, not caught: a refusal must reach the client.
    'chats:edit': async (chatId, itemId, text, cmd) => {
      const id = str(chatId, 'chatId')
      const item = str(itemId, 'itemId')
      const body = str(text, 'text')
      const pick = commandPick(cmd)
      await writable(id)
      await refuseWithout(id, 'resend')
      if (splitTodo(body).todo) await refuseTodo(id)
      const command = await commands.forRerun(id, item, body, pick)
      if (command?.todos === true) await refuseTodo(id)
      // An edit's flag comes from the new text alone, so editing /todo away drops it. Resend (below) passes none:
      // the services keep the old message's flag.
      return splitTodo(body).todo || command?.todos === true
        ? tasks.rerun(id, item, body, command, true)
        : tasks.rerun(id, item, body, command)
    },
    'chats:resend': async (chatId, itemId) => {
      const id = str(chatId, 'chatId')
      const item = str(itemId, 'itemId')
      await writable(id)
      await refuseWithout(id, 'resend')
      return tasks.rerun(id, item, null, await commands.forRerun(id, item, null))
    },
    'chats:switchVersion': async (chatId, itemId, index) => {
      const id = str(chatId, 'chatId'),
        item = str(itemId, 'itemId'),
        at = versionIndex(index)
      await writable(id)
      await refuseWithout(id, 'resend')
      return tasks.switchVersion(id, item, at)
    },
    'chats:fork': async (chatId, itemId) => {
      const id = str(chatId, 'chatId'),
        item = str(itemId, 'itemId')
      await writable(id)
      // A council round has no session point to fork at: every round starts fresh.
      if (isCouncil({ group: (await chats.get(id))?.group })) throw new Error(COUNCIL_TEXT.resend)
      await refuseWithout(id, 'fork')
      const result = await forkChat({ store: chats, files: attachments, snapshots: d.snapshots, now: Date.now }, id, item)
      // The caller opens it; every other tab lists it.
      d.push({ chatId: result.chat.id, kind: 'meta', meta: result.chat })
      return result
    },
    // Built from the feed's list, which is the branch on screen: a read, so a read-only chat has its outline too.
    'chats:outline': async (chatId, query) => {
      const id = str(chatId, 'chatId')
      const q = query === undefined || query === null ? '' : query
      if (typeof q !== 'string' || q.length > OUTLINE_QUERY_MAX) throw new TypeError('query must be a short string')
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      const { items } = await feed.snapshot(id, () => chats.loadItems(id))
      return outlineRows(items, meta, { query: q })
    },
    // The branch map (branch-map.md): reads only, so a read-only chat shows its map too.
    'chats:branchTree': async (chatId) => {
      const id = str(chatId, 'chatId')
      const family = familyOf(id, await chats.list())
      if (family.length === 0) throw new Error(`Chat not found: ${id}`)
      const loaded = await Promise.all(
        family.map(async (meta) => ({ meta, items: await chats.loadItems(meta.id), versions: await chats.loadVersions(meta.id) }))
      )
      return buildBranchTree(loaded, id)
    },
    'chats:branchItems': async (chatId, path) => {
      const id = str(chatId, 'chatId'),
        steps = branchPath(path)
      if (!(await chats.get(id))) throw new Error(`Chat not found: ${id}`)
      return branchLine(await chats.loadItems(id), await chats.loadVersions(id), steps)
    },
    'chats:showBranch': async (chatId, path) => {
      const id = str(chatId, 'chatId'),
        steps = branchPath(path)
      await writable(id)
      if (steps.length === 0) return
      await refuseWithout(id, 'resend')
      // One switch per step, top down: a nested message only shows once the step above it does.
      for (let n = 0; n <= steps.length; n++) {
        const next = nextSwitch(await chats.loadItems(id), steps)
        if (!next) return
        await tasks.switchVersion(id, next.itemId, next.index)
      }
      throw new Error('Branch not found')
    },
    'chats:summarizeRoom': async (chatId) =>
      d.summaries.summarize(str(chatId, 'chatId'), chatSource(await chats.get(str(chatId, 'chatId')))),
    'chats:cancelSummary': async (chatId) => {
      d.summaries.cancel(str(chatId, 'chatId'))
    },
    'chats:cloneRoom': async (chatId, title, handoff) => {
      const id = str(chatId, 'chatId')
      const name = cloneTitle(title)
      const text = cloneHandoff(handoff)
      // A member may have moved to Codex since the room was made; the clone is made anew, so while Codex rooms are off it is
      // refused like a new room.
      const src = await chats.get(id)
      if (src?.group) refuseCodexMembers(src.group.members, await agents.list(), caps)
      const meta = await cloneRoom({ store: chats, allowed: chatService, now: Date.now }, id, name, text, { keepWorktree: true })
      // The caller opens it; every other tab lists it.
      d.push({ chatId: meta.id, kind: 'meta', meta })
      return meta
    },
    'chats:summarizeChat': async (chatId, agentName) =>
      d.summaries.summarize(str(chatId, 'chatId'), chatSource(await chats.get(str(chatId, 'chatId'))), await knownAgent(agentName)),
    'chats:continueChat': async (chatId, agentName, title, handoff) => {
      const id = str(chatId, 'chatId')
      const agent = await knownAgent(agentName)
      const name = cloneTitle(title)
      const text = cloneHandoff(handoff)
      const meta = await continueChat({ store: chats, builtInCwd: d.builtInCwd, now: Date.now }, id, agent, name, text)
      // The caller opens it; every other tab lists it.
      d.push({ chatId: meta.id, kind: 'meta', meta })
      return meta
    },
    // The same chat moves onto a native engine (usage-limit-waits.md). A waiting limit continues at once, there.
    'chats:continueOn': async (chatId, engine) => {
      const id = str(chatId, 'chatId')
      if (!isSwitchEngine(engine)) throw new TypeError(`engine must be one of ${SWITCH_ENGINES.join(', ')}`)
      const src = await refuseContinueOn(id, engine)
      return continueOn(
        {
          store: chats,
          push: d.push,
          isRunning: (chatId) => chatService.isRunning(chatId),
          continueNow: (chatId) => d.limits.continueNow(chatId),
          now: () => Date.now()
        },
        src,
        engine
      )
    },
    // Through the queue like an edit: its lock keeps a compaction and a send from overlapping, and sends meanwhile queue.
    'chats:compact': async (chatId, note, agent) => {
      const id = str(chatId, 'chatId'),
        text = compactNote(note),
        member = agent === undefined || agent === null ? undefined : str(agent, 'agent')
      await writable(id)
      await refuseWithout(id, 'compact', member)
      return tasks.compact(id, text, member)
    },
    'chats:setModel': async (chatId, model) => {
      const id = str(chatId, 'chatId')
      if (model !== null && typeof model !== 'string') throw new TypeError('model must be a string or null')
      await writable(id)
      // The service checks the name against the chat's engine.
      return chatService.setModel(id, model)
    },
    'chats:setPermissionMode': async (chatId, mode) => {
      const id = str(chatId, 'chatId')
      // Only the chat modes (never auto, bypassPermissions or dontAsk); the service checks the mode against the chat's engine.
      if (mode !== null && !isChatMode(mode)) throw new TypeError('mode must be a chat mode or null')
      await writable(id)
      return chatService.setPermissionMode(id, mode)
    },
    'chats:allowBlocked': async (chatId, toolUseId, prefixes, scope, folders) => {
      const id = str(chatId, 'chatId')
      const toolId = str(toolUseId, 'toolUseId')
      const list = strings(prefixes, 'prefixes')
      if (scope !== 'chat' && scope !== 'agent') throw new TypeError("scope must be 'chat' or 'agent'")
      // Absent from a page loaded before folder grants.
      const dirs = folders === undefined ? [] : strings(folders, 'folders')
      await writable(id)
      const { agent, ...out } = await chatService.allowBlocked(id, toolId, list, scope, dirs)
      if (scope === 'agent') d.approvalsChanged(agent)
      return out
    },
    'chats:setEffort': async (chatId, effort) => {
      const id = str(chatId, 'chatId')
      if (effort !== null && !isEffort(effort)) throw new TypeError('effort must be an effort level or null')
      await writable(id)
      return chatService.setEffort(id, effort)
    },
    'chats:setCheck': async (chatId, check) => {
      const id = str(chatId, 'chatId')
      let next: ChatCheck | null = null
      if (check !== null) {
        if (typeof check !== 'object' || check === undefined) throw new TypeError('check must be an object or null')
        const c = check as { command?: unknown; rounds?: unknown }
        if (typeof c.rounds !== 'number') throw new TypeError('rounds must be a number')
        next = { command: str(c.command, 'command'), rounds: c.rounds }
      }
      await writable(id)
      if (!d.checks) throw new Error('Checks unavailable')
      return d.checks.set(id, next)
    },
    'chats:stopGoal': async (chatId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      if (!d.goals) throw new Error('Goals unavailable')
      return d.goals.stop(id)
    },
    'chats:cancelResume': (chatId) => d.limits.dontContinue(str(chatId, 'chatId')),
    'chats:continueNow': async (chatId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      return d.limits.continueNow(id)
    },
    // `text`: the composer's `/later <when> <message>` (the bare rest works too), read in the browser's zone. The message is
    // checked now as a send would be (a /todo the agent cannot take, a command that no longer resolves), and resolved again
    // when it goes, as typed then.
    'chats:later': async (chatId, text, timeZone) => {
      const id = str(chatId, 'chatId')
      const body = str(text, 'text')
      const zone = str(timeZone, 'timeZone')
      if (!isTimeZone(zone)) throw new TypeError('timeZone must be a time zone')
      await writable(id)
      const parsed = parseLater(laterRest(body) ?? body.trim(), Date.now(), zone)
      if ('error' in parsed) throw new Error(parsed.error)
      if (laterNests(parsed.text)) throw new Error(LATER_NESTED)
      const { todo, rest } = splitTodo(parsed.text)
      if (todo) await refuseTodo(id)
      const command = await commands.forSend(id, rest)
      if (command?.todos === true) await refuseTodo(id)
      return d.later.add(id, parsed.at, parsed.text)
    },
    'chats:laterCancel': async (chatId, laterId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      return d.later.cancel(id, str(laterId, 'id'))
    },
    'chats:laterNow': async (chatId, laterId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      return d.later.sendNow(id, str(laterId, 'id'))
    },
    'chats:sendTask': (chatId, taskId) => tasks.sendTask(str(chatId, 'chatId'), str(taskId, 'taskId')),
    'chats:dropTask': async (chatId, taskId) => {
      const id = str(chatId, 'chatId')
      const task = str(taskId, 'taskId')
      // Only a task that was still queued: one already sent belongs to a run that will end by itself.
      if (await tasks.drop(id, task)) {
        runner.taskDropped(id, task)
        workflowRunner.taskDropped(id, task)
      }
    },
    // Deliberately not caught: a bad decision rejects the call and never reaches ChatService.answer.
    'chats:answer': (chatId, requestId, decision, agent) =>
      chatService.answer(
        str(chatId, 'chatId'),
        str(requestId, 'requestId'),
        parseDecision(decision),
        agent === undefined || agent === null ? undefined : str(agent, 'agent')
      ),
    // Deliberately not caught: ChatService.checkAnswers rejects a bad answer before anything is sent.
    'chats:answerQuestions': (chatId, requestId, answers, agent) =>
      chatService.answerQuestions(
        str(chatId, 'chatId'),
        str(requestId, 'requestId'),
        questionAnswers(answers),
        agent === undefined || agent === null ? undefined : str(agent, 'agent')
      ),
    // Deliberately not caught: ChatService.checkFeedback rejects over-long feedback before anything is sent.
    'chats:answerPlan': (chatId, requestId, approve, feedback, agent) =>
      chatService.answerPlan(
        str(chatId, 'chatId'),
        str(requestId, 'requestId'),
        bool(approve, 'approve'),
        feedback === undefined || feedback === null ? undefined : str(feedback, 'feedback'),
        agent === undefined || agent === null ? undefined : str(agent, 'agent')
      ),
    // Allowed on a read-only A→B chat: the held reply is the owner's to answer. Not caught: a reply no longer waiting says so.
    'chats:answerPeerReply': (chatId, itemId, answer) =>
      d.peerReplies.answer(str(chatId, 'chatId'), str(itemId, 'itemId'), peerReplyAnswer(answer)),
    // A website chat's queued visitor messages are kept as lines but start no turn (they are taken first, so the stopped turn's end finds none).
    'chats:stop': async (chatId) => {
      const id = str(chatId, 'chatId')
      const kept = d.embedQueue.dropQueued(id, true)
      chatService.stop(id)
      await kept
    },
    // The owner gives a website chat back to its agent; refused for any other chat.
    'chats:handBack': (chatId) => d.human.handBack(str(chatId, 'chatId')),
    // Through the queue, like an edit: its lock keeps a pause or Resume from crossing a send. Not caught: a refusal
    // (not running, compacting, not paused, busy) must reach the client.
    'chats:pause': async (chatId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      await refuseWithout(id, 'pause')
      return tasks.pause(id)
    },
    'chats:resume': async (chatId) => {
      const id = str(chatId, 'chatId')
      await writable(id)
      return tasks.resumePaused(id)
    },
    // A title the user wrote is never replaced by the automatic one (chatTitleService.ts).
    'chats:rename': (chatId, title) => chats.update(str(chatId, 'chatId'), { title: str(title, 'title'), titlePending: undefined }),
    'chats:renameWithAi': async (chatId) => {
      const id = str(chatId, 'chatId')
      if (!d.chatTitles) throw new Error('Rename with AI is not available')
      return d.chatTitles.rename(id)
    },
    'chats:react': (chatId, itemId, emoji) => chats.toggleReaction(str(chatId, 'chatId'), str(itemId, 'itemId'), reaction(emoji)),
    'chats:markUnread': async (chatId, itemId) => {
      const id = str(chatId, 'chatId')
      const want = str(itemId, 'itemId')
      await writable(id)
      const item = (await chats.loadItems(id)).find((i) => i.id === want)
      // Only an agent's message: the New line never sits on the user's own.
      if (item?.type !== 'assistant') throw new Error('Message not found')
      return d.reads.markUnread(id, item.ts - 1)
    },
    // Read-only and on demand: the open itself never waits on it, and a short unread part costs no call.
    'chats:catchUp': (chatId, since) => d.catchUps.get(str(chatId, 'chatId'), finite(since, 'since')),
    'chats:rewrite': (chatId, draft) => d.rewrites.rewrite(str(chatId, 'chatId'), str(draft, 'draft')),
    'chats:archive': async (chatId, on) => {
      const id = str(chatId, 'chatId')
      const want = bool(on, 'on')
      // Checked in the store's queued step, so a turn starting meanwhile can't slip in between the check and the write.
      const meta = await chats.patchInPlace(id, (cur) => {
        if (want && cur.inFlight) throw new Error(ARCHIVE_RUNNING)
        return archivePatch(cur, want, Date.now())
      })
      if (!meta) throw new Error(`Chat not found: ${id}`)
      d.push({ chatId: id, kind: 'meta', meta })
      // An archived website chat is not woken by a message that was still waiting: it stays a line in the chat.
      if (want) await d.embedQueue.dropQueued(id, true)
      if (want) await endProcesses(id)
      if (want && meta.worktree) releaseInBackground(meta, false)
      // Archived: nothing of it is polled any more. Unarchived: the next read arms it again.
      if (want) d.github?.watcher.stop(id)
      else d.github?.watcher.watch(meta)
      d.conflictRadar?.chatChanged(id)
      return meta
    },
    'chats:setMuted': async (chatId, on) => {
      const id = str(chatId, 'chatId')
      const want = bool(on, 'on')
      // Unmuted drops the key (undefined is not written), so an old reader never sees `muted: false`.
      const meta = await chats.patchInPlace(id, () => ({ muted: want ? true : undefined }))
      if (!meta) throw new Error(`Chat not found: ${id}`)
      d.push({ chatId: id, kind: 'meta', meta })
      return meta
    },
    'chats:gitStatus': async (chatId) => {
      const id = str(chatId, 'chatId')
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      return d.worktrees ? d.worktrees.status(meta, itemsOf(id)) : null
    },
    'chats:gitChanges': async (chatId, scope) => {
      const id = str(chatId, 'chatId')
      const want = gitScope(scope)
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      return d.gitChanges ? d.gitChanges.list(meta, want, itemsOf(id)) : null
    },
    'chats:gitDiff': async (chatId, path, scope, area) => {
      const id = str(chatId, 'chatId')
      const p = str(path, 'path')
      const want = gitScope(scope)
      const part = gitArea(area)
      const meta = await chats.get(id)
      if (!meta) throw new Error(`Chat not found: ${id}`)
      // The service reads only a path the scope lists as changed, so a made-up path never reaches the disk.
      if (!d.gitChanges) throw new Error('Not in a git repository')
      return part === undefined
        ? d.gitChanges.diff(meta, p, want, itemsOf(id))
        : d.gitChanges.diff(meta, p, 'uncommitted', itemsOf(id), part)
    },
    'chats:gitStage': (chatId, top, paths) => {
      const [at, some] = [str(top, 'top'), paths === null ? null : strings(paths, 'paths')]
      return gitWrite(chatId, (g, meta, items) => g.stage(meta, items, at, some))
    },
    'chats:gitUnstage': (chatId, top, paths) => {
      const [at, some] = [str(top, 'top'), paths === null ? null : strings(paths, 'paths')]
      return gitWrite(chatId, (g, meta, items) => g.unstage(meta, items, at, some))
    },
    'chats:gitDiscard': (chatId, top, paths) => {
      const [at, some] = [str(top, 'top'), strings(paths, 'paths')]
      return gitWrite(chatId, (g, meta, items) => g.discard(meta, items, at, some))
    },
    'chats:gitCommit': (chatId, top, message, stageAll) => {
      const [at, text, all] = [str(top, 'top'), strMax(message, 'message', COMMIT_MESSAGE_MAX), bool(stageAll, 'stageAll')]
      return gitWrite(chatId, (g, meta, items) => g.commit(meta, items, at, text, all))
    },
    'chats:gitCommitMessage': async (chatId) => {
      const id = str(chatId, 'chatId')
      if (!d.commitMessages) throw new Error('Not in a git repository')
      return d.commitMessages.write(id)
    },
    'chats:tour': (chatId, scope) => d.tours.get(str(chatId, 'chatId'), gitScope(scope)),
    'chats:tourStart': (chatId, scope) => d.tours.start(str(chatId, 'chatId'), gitScope(scope)),
    'chats:tourCancel': (chatId) => d.tours.cancel(str(chatId, 'chatId')),
    // Current cross-worktree file overlaps across live chats; empty when the radar is absent (unit tests).
    'chats:conflicts': () => (d.conflictRadar ? d.conflictRadar.get() : Promise.resolve({})),
    'chats:remove': async (chatId) => {
      const id = str(chatId, 'chatId')
      // Read first: once removed, the meta (and so its worktree) is gone.
      const gone = await chats.get(id)
      d.github?.watcher.stop(id)
      d.side.stopChat(id)
      void d.embedQueue.dropQueued(id, false) // a website chat's waiting messages: nothing may start a turn on a chat that is going
      chatService.stop(id) // not awaited: ChatService finishes quietly once its chat is gone
      chatService.forget(id) // drop this chat's "Allow for this chat" memory
      // Before the release below; its records and logs go too. The store's removal listener repeats it for other paths.
      try {
        await d.processes?.removeChat(id)
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code
        console.error('ending deleted chat processes failed:', typeof code === 'string' ? code : 'error')
      }
      await chats.remove(id)
      // After the removal, so release no longer counts this chat among the folder's users.
      if (gone?.worktree) releaseInBackground(gone, true)
      d.conflictRadar?.chatChanged(id)
      d.tours.forget(id)
      runner.chatRemoved(id)
      workflowRunner.chatRemoved(id)
      try {
        d.chatRemoved?.(id)
      } catch {
        /* a notification hook must not fail the delete */
      }
      // Fire and forget, caught: a reminder that cannot close must not fail the delete. The log names the chat only.
      void (async () => {
        try {
          await d.reminders.closeTarget({ kind: 'chat', chatId: id })
        } catch {
          console.error('closing reminders of a deleted chat failed:', id)
        }
      })()
      // A watch has nothing left to watch: its routines go off. Caught: the log names the chat only.
      try {
        if ((await switchOffForChat(d.routineStore, id)) > 0) {
          d.routinesChanged()
          await d.scheduler.rearm()
        }
      } catch {
        console.error('switching off routines of a deleted chat failed:', id)
      }
      // Its watch workflows are deleted (their follow-up steps would run for a chat that is gone).
      const workflowEditing = d.workflowEditing
      if (workflowEditing) {
        try {
          await removeWatchWorkflowsOf(d.workflowStore, (wid) => workflowEditing.remove(wid), id)
        } catch {
          console.error('removing watch workflows of a deleted chat failed:', id)
        }
      }
      feed.forget(id)
      told(await sidebar.forgetChat(id))
      try {
        await attachments.removeChat(id)
      } catch (err) {
        console.error('removing attachments failed:', err) // best effort: the chat itself is already gone
      }
      try {
        await d.snapshots.removeChat(id)
      } catch (err) {
        console.error('removing file copies failed:', err)
      }
      try {
        await d.browserShots.removeChat(id)
      } catch (err) {
        console.error('removing browser screenshots failed:', err)
      }
      try {
        await d.tmp.remove(id) // after the stop above: the CLI may still hold files in it
      } catch (err) {
        console.error('removing chat temp folder failed:', err)
      }
    }
  }
}
