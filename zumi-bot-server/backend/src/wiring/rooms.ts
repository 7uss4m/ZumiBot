import { chatSource, isPrivateChat } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { COUNCIL_FINAL_TIMEOUT_MS } from '@zumibot/shared/council'
import type { Engine } from '@zumibot/shared/engine'
import type { ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { WorkflowEvent } from '@zumibot/shared/workflowEvents'
import type { AgentStore } from '../core/agents/agentStore'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { ChatService } from '../core/chat/chatService'
import { parseSynthesis, synthesisArgs, synthesisPrompt } from '../core/chat/councilPrompts'
import { CouncilService } from '../core/chat/councilService'
import { GroupService } from '../core/chat/groupService'
import { runJsonCall, runModerator } from '../core/chat/moderator'
import type { ReadMarks, RoomTurnEnd } from '../core/chat/readMarks'
import type { WorktreeService } from '../core/git/worktrees'
import type { createJev } from '../core/jev/jev'
import type { NotifyService } from '../core/notify/notifyService'
import type { PickService } from '../core/picks/pickService'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'
import { replyEvent } from '../core/workflows/workflowEventSources'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { ClaudeLocator, RunEnv } from './engines'

export interface RoomsNeeds {
  agents: AgentStore
  chats: ChatStore
  chatService: ChatService
  files: AttachmentStore
  picks: PickService
  engineOf: (agent: string) => Promise<Engine>
  claude: ClaudeLocator
  runEnv: RunEnv
  worktrees: WorktreeService
  usage: UsageService
  jev: ReturnType<typeof createJev>
  notify: NotifyService
  reads: ReadMarks
  push: (p: ChatPush) => void
  fireChatEvent: (chatId: string, build: (meta: ChatMeta | null) => WorkflowEvent | null) => void
  disallowedToolsFor: (n: string) => string[]
  // Late: built further down; a room's calls only cost into it once a workflow runs.
  workflowRunner: () => WorkflowRunner
}

/** Group rooms and council rooms (docs/architecture/council.md): their moderator and final calls run on claude, costed like turns. */
export function wireRooms(needs: RoomsNeeds) {
  const {
    agents,
    chats,
    chatService,
    files,
    picks,
    engineOf,
    claude,
    runEnv,
    worktrees,
    usage,
    jev,
    notify,
    reads,
    push,
    fireChatEvent,
    disallowedToolsFor,
    workflowRunner
  } = needs
  // A room's turn end marks the chat read-state and fires the chat's reply event.
  const roomTurnEnd = (e: RoomTurnEnd): void => {
    void reads.roomTurnEnded(e)
    fireChatEvent(e.chatId, (meta) => replyEvent(e, meta, true))
  }
  // A council room's final call is a tool-less claude run, costed like the moderator's.
  const council = new CouncilService({
    store: chats,
    chats: chatService,
    files,
    agents: () => agents.list(),
    engineOf,
    synthesize: async (question, entries, cwd, signal, chatId) => {
      const bin = await claude.locate()
      if (!bin) return null
      await worktrees.ensureChat(chatId)
      await runEnv.ready()
      return runJsonCall({
        source: chatSource(await chats.get(chatId)),
        bin,
        cwd,
        env: runEnv.env(),
        args: synthesisArgs(),
        stdin: synthesisPrompt(question, entries),
        signal,
        timeoutMs: COUNCIL_FINAL_TIMEOUT_MS,
        parse: parseSynthesis,
        onCost: (c, id) => {
          usage.recordModerator(chatId, c, id, Date.now())
          workflowRunner().chatCost(chatId, c.totalUsd)
        }
      })
    },
    push,
    now: () => Date.now(),
    newId: () => randomUUID(),
    disallowedToolsFor,
    // Member turns only mark the chat read: a workflow's reply event fires once per round, for the final answer.
    onTurnEnd: (e) => void reads.roomTurnEnded(e),
    // The final answer has no author, so the event names the council itself as the replying agent.
    onRoundEnd: ({ chatId, outcome, reply }) => {
      // One notification per round, for the final answer: ChatService's turn end skips a council's member turns.
      notify.roundEnded({ chatId, outcome })
      fireChatEvent(chatId, (meta) => replyEvent({ chatId, agent: 'council', outcome, reply }, meta, true))
    }
  })
  const groupService = new GroupService({
    store: chats,
    chats: chatService,
    files,
    picks,
    agents: () => agents.list(),
    engineOf,
    moderate: async (moderatorInput, cwd, signal, chatId) => {
      if (isPrivateChat(await chats.get(chatId))) return null
      // Jev settles the easy cases; null (off, unsure or failed) leaves the call to the Haiku moderator, as before.
      const quick = await jev.moderate(moderatorInput, signal).catch(() => null)
      if (quick || signal.aborted) return quick
      const bin = await claude.locate()
      if (!bin) return null
      // The room's worktree may have been removed since it was archived; a throw is the room's failed moderator call.
      await worktrees.ensureChat(chatId)
      await runEnv.ready()
      return runModerator({
        source: chatSource(await chats.get(chatId)),
        bin,
        cwd,
        env: runEnv.env(),
        input: moderatorInput,
        signal,
        onCost: (c, id) => {
          usage.recordModerator(chatId, c, id, Date.now())
          // A Room step's room: the moderator's call belongs to the step's visit (counts only while one follows that chat).
          workflowRunner().chatCost(chatId, c.totalUsd)
        }
      })
    },
    push,
    onTurnEnd: roomTurnEnd,
    now: () => Date.now(),
    newId: () => randomUUID(),
    disallowedToolsFor,
    council
  })
  return { council, groupService }
}
