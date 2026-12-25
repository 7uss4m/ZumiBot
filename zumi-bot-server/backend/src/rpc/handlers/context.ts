import {
  capRefusal,
  chatEngine,
  engineCaps,
  engineOfAgent,
  ENGINES,
  type Engine,
  type EngineCaps,
  type RefusedCap
} from '@zumibot/shared/engine'
import type { SidebarLayout } from '@zumibot/shared/sidebarLayout'
import { givableAgents } from '@zumibot/shared/givable'
import { peerAssignee } from '@zumibot/shared/hub'
import { capEngines, type CapEngines } from '../../core/caps/capEngines'
import { randomBytes, randomUUID } from 'node:crypto'
import { ARCHIVE_RUNNING, archivePatch } from '@zumibot/shared/archive'
import type { ChatMeta, ChatWorktree } from '@zumibot/shared/types'
import type { SentCommand } from '@zumibot/shared/commands'
import { AttemptSets } from '../../core/attempts/attemptSets'
import { CommentAsks } from '../../core/todos/commentAsks'
import type { RouteInput } from '../../core/todos/commentRouting'
import { NOT_A_REPO, TaskCards, type SubmitVia } from '../../core/todos/taskCards'
import { isDir } from '../args'
import type { HandlerDeps } from './deps'

export type HandlerContextDeps = Pick<
  HandlerDeps,
  | 'caps'
  | 'chats'
  | 'agents'
  | 'sidebarChanged'
  | 'settings'
  | 'tasks'
  | 'chatService'
  | 'attachments'
  | 'todos'
  | 'worktrees'
  | 'builtInCwd'
  | 'push'
  | 'home'
  | 'routeComment'
  | 'processes'
  | 'terminals'
  | 'boardWork'
  | 'peerAgent'
  | 'hubAssignees'
  | 'commands'
>

// Routines and workflows both make webhook secrets and refuse a version that is gone.
export const newSecret = (): string => randomBytes(32).toString('base64url')

export const VERSION_NOT_FOUND = 'That version is no longer kept'

/**
 * Guards and services more than one area's handlers use. `createHandlers` builds this once and hands each area the
 * parts it names, so a stateful piece is never built twice.
 */
export interface HandlerContext {
  caps(engine: Engine): EngineCaps
  refuseWithout(id: string, cap: RefusedCap, member?: string): Promise<void>
  /** Tells every tab the sidebar layout changed, when a change returned one. */
  told(l: SidebarLayout | null): void
  capEngineCheck: CapEngines
  /** The worktree a new chat or room gets, or null. */
  isolate(dir: string, slugBase: string): Promise<{ cwd: string; worktree: ChatWorktree } | null>
  releaseInBackground(meta: ChatMeta, deleted: boolean): void
  endProcesses(id: string): Promise<void>
  /** The board's work services: built once here, since Night Shift (through `boardWork`) and the handlers share them. */
  taskCards: TaskCards
  commentAsks: CommentAsks
  attemptSets: AttemptSets
}

export function createHandlerContext(d: HandlerContextDeps): HandlerContext {
  const { agents, chats, settings, tasks, chatService, attachments } = d
  const told = (l: SidebarLayout | null): void => {
    if (l) d.sidebarChanged(l)
  }
  // Closures, so a test that swaps a dep after building the handlers is still read at call time.
  // A spend cap that can't hold for an agent's engine is refused at save (the same check the run makes where it starts).
  const capEngineCheck = capEngines({ agents: () => agents.list(), chats, caps: d.caps })
  // What the chat's engine cannot do (Pause, side questions, Compact, Edit, Resend, versions and Fork where its engine lacks the cap): the
  // UI hides it, this is the guard. A chat that does not exist is left to the call that follows, which says so. Only the
  // agent's engine counts: a Claude agent that once ran on Codex works.
  // A room is judged per member: the one named (Compact), else every member (one Pause stops them all). A room's side
  // question picks its member later, so SideQuestions judges that member's engine itself.
  const caps = d.caps ?? engineCaps
  const refuseWithout = async (id: string, cap: RefusedCap, member?: string): Promise<void> => {
    // Nothing to look up while both engines have it: the agents scan would only slow every side question down.
    if (ENGINES.every((e) => caps(e)[cap])) return
    const meta = await chats.get(id)
    if (!meta) return
    const list = await agents.list()
    const engines = !meta.group
      ? [chatEngine(meta, list)]
      : member !== undefined
        ? [chatEngine(meta, list, member)]
        : cap === 'btw'
          ? []
          : meta.group.members.map((m) => chatEngine(meta, list, m))
    const lacking = engines.find((e) => !caps(e)[cap])
    if (lacking !== undefined) throw new Error(capRefusal(lacking, cap))
  }

  // The worktree a new chat or room gets: only for a picked folder in a git repo whose toggle is on (never the built-in agent).
  const isolate = async (dir: string, slugBase: string) => {
    // No toggle on anywhere: nothing to isolate, so git is never asked (a machine without git still chats).
    if (!d.worktrees || (await settings.get()).worktreeFolders.length === 0) return null
    const top = await d.worktrees.topOf(dir)
    if (!top || !(await settings.worktreeOn(top))) return null
    return d.worktrees.create(dir, slugBase)
  }
  // An agent starting on a card gets its chat as chats:create does: a built-in's own folder, else the picked one,
  // isolated in a worktree when that folder's toggle is on.
  // `isolate: true` (a Night Shift start) skips the folder's toggle: any git repo gets a worktree, any other folder is refused.
  const placeAgent = async (
    agent: string,
    dir: string,
    o: { isolate?: boolean } = {}
  ): Promise<{ cwd: string; worktree?: ChatWorktree }> => {
    const fixed = d.builtInCwd(agent)
    if (fixed) return { cwd: fixed }
    if (!(await isDir(dir))) throw new Error('Folder not found')
    if (o.isolate) {
      if (!d.worktrees || !(await d.worktrees.topOf(dir))) throw new Error(NOT_A_REPO)
      const made = await d.worktrees.create(dir, agent)
      return { cwd: made.cwd, worktree: made.worktree }
    }
    const w = await isolate(dir, agent)
    return w ? { cwd: w.cwd, worktree: w.worktree } : { cwd: dir }
  }
  // A Night Shift message goes in as the shift's: unattended, under the id the shift keeps.
  const submitVia = (chatId: string, text: string, staged: string[], via?: SubmitVia, command?: SentCommand) => {
    const todo = command?.todos ? (true as const) : undefined
    if (via) return tasks.submit(chatId, text, staged, undefined, via.messageId, command, todo, 'shift')
    return command ? tasks.submit(chatId, text, staged, undefined, undefined, command, todo) : tasks.submit(chatId, text, staged)
  }
  // The repo top of a folder whose "Isolate in worktree" toggle is on, else null.
  const isolatedTop = async (dir: string): Promise<string | null> => {
    if (!d.worktrees) return null
    const top = await d.worktrees.topOf(dir)
    return top && (await settings.worktreeOn(top)) ? top : null
  }
  const taskCards = new TaskCards({
    store: chats,
    todos: d.todos,
    files: attachments,
    submit: submitVia,
    // No built-in: a card's text is not the user typing into the chat.
    commandOf: (chatId, text, within) => d.commands.forSend(chatId, text, undefined, { builtins: false, within }),
    running: (chatId) => chatService.isRunning(chatId),
    stop: (chatId) => chatService.stop(chatId),
    agents: () => agents.list(),
    isFolder: isDir,
    isolatedTop,
    place: placeAgent,
    rememberFolder: (agent, dir) => (d.builtInCwd(agent) ? Promise.resolve() : settings.setLastFolder(agent, dir)),
    push: (p) => d.push(p),
    now: Date.now,
    // Read per call, so a test that swaps `d.caps` after building the handlers is still honoured.
    caps: (e) => (d.caps ?? engineCaps)(e),
    ...(d.peerAgent ? { peerAgent: (a: string) => d.peerAgent!(a) } : {})
  })
  // The agents' add and edit assign and move cards through the same calls as the board's UI (docs/architecture/todos.md).
  // Optional chain: handler tests build the context without a board.
  d.todos?.setAgentCards?.({
    assign: (id, assignee, folder) => taskCards.assign(id, assignee, folder),
    move: (id, status) => taskCards.move(id, status),
    folderOf: async (assignee) => {
      if (peerAssignee(assignee)) return (await d.hubAssignees?.())?.find((a) => a.name === assignee)?.folder ?? null
      return d.builtInCwd(assignee) ?? (await settings.get()).lastFolderByAgent[assignee] ?? null
    },
    handles: async () => {
      const own = givableAgents(await agents.list(), (e) => (d.caps ?? engineCaps)(e)).map((a) => a.name)
      const peers: string[] = []
      for (const a of (await d.hubAssignees?.().catch(() => [])) ?? []) {
        const r = d.peerAgent ? await d.peerAgent(a.name).catch(() => null) : null
        if (r && 'label' in r) peers.push(a.name)
      }
      return [...own, ...peers]
    }
  })
  // An agent mentioned in a card's comment answers in its own chat for that card, placed as a task's chat is.
  const commentAsks = new CommentAsks({
    store: chats,
    todos: d.todos,
    files: attachments,
    submit: (chatId, text, messageId, staged, cardAsk, command) =>
      tasks.submit(chatId, text, staged, undefined, messageId, command, command?.todos ? true : undefined, 'user', undefined, { cardAsk }),
    agents: () => agents.list(),
    commandsOf: (agent) => agents.commandsOf(agent),
    isFolder: isDir,
    place: placeAgent,
    lastFolder: async (agent) => (await settings.get()).lastFolderByAgent[agent] ?? null,
    home: d.home,
    push: (p) => d.push(p),
    newId: () => randomUUID(),
    // Read per call, so a test that swaps `d.caps` after building the handlers is still honoured.
    caps: (e) => (d.caps ?? engineCaps)(e),
    ...(d.routeComment ? { route: (input: RouteInput) => d.routeComment!(input) } : {})
  })
  // Fire and forget: archive and delete must not wait on git, and never fail on it (release logs its own errors).
  const releaseInBackground = (meta: ChatMeta, deleted: boolean): void => {
    void Promise.resolve(d.worktrees?.release(meta, { deleted })).catch((err) =>
      console.error('releasing worktree failed:', err instanceof Error ? err.message : err)
    )
  }

  /**
   * An archived chat's processes end before its worktree is released, so a dev server still writing into the checkout cannot make
   * the release refuse a tree it is dirtying. A failure is logged by code and never fails the archive.
   */
  const endProcesses = async (id: string): Promise<void> => {
    try {
      await d.processes?.endChat(id, 'archive')
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('ending archived chat processes failed:', typeof code === 'string' ? code : 'error')
    }
    // Shells too, and before the worktree release: a shell in the folder would hold it open.
    try {
      d.terminals?.endChat(id, 'archive')
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('ending archived chat terminals failed:', typeof code === 'string' ? code : 'error')
    }
  }

  /** Archiving a chat as the sidebar's Archive does: refused while it runs, pushed, its processes ended, its worktree released after. */
  const archiveChat = async (id: string): Promise<ChatMeta> => {
    const meta = await chats.patchInPlace(id, (cur) => {
      if (cur.inFlight) throw new Error(ARCHIVE_RUNNING)
      return archivePatch(cur, true, Date.now())
    })
    if (!meta) throw new Error(`Chat not found: ${id}`)
    d.push({ chatId: id, kind: 'meta', meta })
    await endProcesses(id)
    if (meta.worktree) releaseInBackground(meta, false)
    return meta
  }

  // Several agents trying one card at once, each in its own worktree from one base commit.
  const attemptSets = new AttemptSets({
    store: chats,
    todos: d.todos,
    files: attachments,
    submit: submitVia,
    running: (chatId) => chatService.isRunning(chatId),
    stop: (chatId) => chatService.stop(chatId),
    agents: () => agents.list(),
    engineOf: (agent, list) => engineOfAgent(list.find((a) => a.name === agent)),
    isolatedTop,
    headOf: (dir) => (d.worktrees ? d.worktrees.headOf(dir) : Promise.resolve(null)),
    worktree: (dir, slugBase, at) => {
      if (!d.worktrees) throw new Error('Not a git repository')
      return d.worktrees.create(dir, slugBase, at === null ? {} : { at })
    },
    caps: (e) => (d.caps ?? engineCaps)(e),
    archive: async (chatId) => void (await archiveChat(chatId)),
    isFolder: isDir,
    push: (p) => d.push(p),
    now: Date.now,
    newId: () => randomUUID()
  })
  d.boardWork?.({ taskCards, attemptSets, place: (agent, dir) => placeAgent(agent, dir) })

  return { caps, refuseWithout, told, capEngineCheck, isolate, releaseInBackground, endProcesses, taskCards, commentAsks, attemptSets }
}
