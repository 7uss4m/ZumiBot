import { isArchived } from '@zumibot/shared/archive'
import type { Engine } from '@zumibot/shared/engine'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { createBrowserApplication } from '../core/browser/browserApplication'
import { cutFrame, findEncoder } from '../core/browser/proofEncoder'
import type { ChatService, ChatServiceDeps } from '../core/chat/chatService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { CheckLoop } from '../core/checks/checkLoop'
import type { Git } from '../core/git/git'
import { groupPids, listeningPorts } from '../core/previews/portScan'
import type { ProcessService } from '../core/processes/processService'
import { ProofService } from '../core/proof/proofService'
import { ProofStore } from '../core/proof/proofStore'
import { treeMark } from '../core/proof/treeMark'
import type { ChatStore } from '../core/store/chatStore'
import type { TodoService } from '../core/todos/todoService'
import { isDir } from '../rpc/args'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

export interface ProofNeeds {
  todos: TodoService
  chats: Pick<ChatStore, 'get'>
  files: Pick<AttachmentStore, 'stagePath'>
  git: Git
  checks: Pick<CheckLoop, 'follows' | 'rerun'>
  processes: Pick<ProcessService, 'list'>
  pgidOf(id: string): number | null
  engineOf(agent: string): Promise<Engine>
  runEnv: RunEnv
  browsers: Pick<Awaited<ReturnType<typeof createBrowserApplication>>, 'turns' | 'manager'>
  // Late: both are built after this; no turn has ended before the server listens.
  tasks: () => Pick<TaskQueue, 'submit' | 'drop'>
  chatService: () => Pick<ChatService, 'isRunning' | 'stop' | 'pendingCount'>
}

/** Proof Reel (docs/architecture/proof-reel.md): the agent films its finished card, and the clip stays on the card. */
export function wireProof(ctx: Pick<WiringContext, 'dataDir'>, needs: ProofNeeds) {
  const { chats, processes, browsers } = needs
  const proofStore = new ProofStore(ctx.dataDir)
  const proof = new ProofService({
    store: proofStore,
    todos: needs.todos,
    chat: (id) => chats.get(id),
    engineOf: needs.engineOf,
    submit: (chatId, text, proofId) =>
      needs.tasks().submit(chatId, text, [], undefined, proofId, undefined, undefined, 'run', undefined, {
        run: { processId: proofId, proof: true }
      }),
    unqueue: (chatId, proofId) => needs.tasks().drop(chatId, proofId),
    running: (chatId) => needs.chatService().isRunning(chatId),
    stop: (chatId) => needs.chatService().stop(chatId),
    waiting: (chatId) => needs.chatService().pendingCount(chatId),
    ports: async (chatId) => {
      const groups = processes
        .list(chatId)
        .filter((p) => p.state === 'running')
        .map((p) => needs.pgidOf(p.id))
        .filter((pgid) => pgid !== null)
      // Not the previews' scan: that one keeps only plain HTTP ports, and an app may serve https.
      const found = await Promise.all(groups.map(async (pgid) => listeningPorts(await groupPids(pgid))))
      return found.flat().map((f) => f.port)
    },
    treeMark: (cwd) => treeMark(needs.git, cwd),
    isDir,
    archived: isArchived,
    checks: needs.checks,
    // Looked for each time: installing ffmpeg needs no restart.
    ffmpeg: async () => {
      await needs.runEnv.ready()
      return findEncoder(needs.runEnv.env())
    },
    cutFrame,
    stage: (path) => needs.files.stagePath(path),
    now: () => Date.now()
  })
  // Only a turn that films its chat's current proof gets the proof tools; any other gets the browser as always.
  const proofBrowserTurns: NonNullable<ChatServiceDeps['browserTurns']> = {
    ...browsers.turns,
    create: async (owner, onHandoff, o) => {
      const hooks = o?.proof === undefined ? null : proof.hooks(owner.chatId, o.proof)
      if (!hooks) return browsers.turns.create(owner, onHandoff)
      const end = browsers.manager.beginProof(owner.turnId, hooks)
      try {
        const turn = await browsers.turns.create(owner, onHandoff, o)
        return {
          ...turn,
          // The recorder closes first: the clip must be whole before the turn's end is reported.
          dispose: async () => {
            await end().catch(() => {})
            await turn.dispose()
          }
        }
      } catch (e) {
        await end().catch(() => {})
        throw e
      }
    }
  }
  return { proof, proofStore, proofBrowserTurns }
}
