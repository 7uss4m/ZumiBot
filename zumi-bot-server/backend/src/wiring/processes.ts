import { randomUUID } from 'node:crypto'
import { isArchived } from '@zumibot/shared/archive'
import type { ServerMode } from '@zumibot/shared/chatRun'
import { engineOfAgent, type Engine } from '@zumibot/shared/engine'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../core/agents/agentStore'
import { runAuditRecord } from '../core/audit/runAudit'
import type { AuditService } from '../core/audit/auditService'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { ChatService } from '../core/chat/chatService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { IsolationService } from '../core/isolation/isolationService'
import { serveProcessIpc } from '../core/processes/processIpc'
import { ProcessService, type RunEndEvent } from '../core/processes/processService'
import { ProcessWakes } from '../core/processes/processWakes'
import { RunResults } from '../core/processes/runResults'
import type { SearchIndex } from '../core/search/searchIndex'
import type { TerminalService } from '../core/terminals/terminalService'
import type { ChatStore } from '../core/store/chatStore'
import type { TurnCosts } from '../core/usage/turnCosts'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

export interface ProcessesNeeds {
  agents: Pick<AgentStore, 'list'>
  chats: ChatStore
  audit: Pick<AuditService, 'record'>
  isolation: Pick<IsolationService, 'levelOf'>
  runEnv: RunEnv
  search: Pick<SearchIndex, 'remove'>
  terminals: Pick<TerminalService, 'endChat'>
  turnCosts: Pick<TurnCosts, 'forget'>
  scrubOf(agent: string): ReadonlyMap<string, string>
  // Late: built after the process service. No wake or run result can come before the server listens (no process runs yet).
  tasks: () => Pick<TaskQueue, 'submit'>
  chatService: () => Pick<ChatService, 'isRunning'>
  spendCaps: () => Pick<SpendCaps, 'gate'>
}

/**
 * Background processes the agents start (docs/architecture/processes.md), their wakes and Run results, and the two values
 * every run reads (the permission mode and an agent's engine), which a Run's audit record needs first.
 */
export async function wireProcesses(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'undo'>, needs: ProcessesNeeds) {
  const { agents, chats, runEnv, scrubOf } = needs
  // Loaded before the hub serves a call: what was running is lost, never re-attached. Its shutdown is pushed here, so the
  // unwind runs it after the hub and the turns are gone and before the data lock goes.
  const wakes = new ProcessWakes({
    submit: (chatId, text, messageId) => needs.tasks().submit(chatId, text, [], undefined, messageId, undefined, undefined, 'process'),
    running: (chatId) => needs.chatService().isRunning(chatId),
    chat: async (id) => {
      const m = await chats.get(id)
      return m ? { archived: isArchived(m), room: m.group !== undefined, taskIds: (m.tasks ?? []).map((x) => x.id) } : null
    },
    gate: (names) => needs.spendCaps().gate(names),
    note: (id, note) => processes.noteWake(id, note),
    sent: (id) => processes.wakeSent(id),
    now: () => Date.now(),
    newId: () => randomUUID()
  })
  // Above the process service: its load() can raise a Run's end (a lost run) before the chat service exists.
  const permissionMode: ServerMode = devEnv('ZUMIBOT_PERMISSION_MODE') === 'manual' ? 'manual' : 'auto'
  // Per turn, so a provider change applies from a chat's next message. Zumi Bot stays on Claude whatever its file says: its
  // deny rules and automations exist only on Claude runs.
  const engineOf = async (agent: string): Promise<Engine> =>
    agent === ZUMI_BOT_NAME ? 'claude' : engineOfAgent((await agents.list()).find((a) => a.name === agent))
  // One audit record per Run when it ends, whichever way it ends. Never throws or blocks the process service; codes only.
  const auditRun = (e: RunEndEvent): void => {
    void (async () => {
      const meta = await chats.get(e.chatId).catch(() => null)
      const runKind = meta?.workflow ? 'workflow' : meta?.group ? 'room' : 'chat'
      await needs.audit.record(
        runAuditRecord(e, {
          engine: await engineOf(e.agent),
          isolation: needs.isolation.levelOf(e.agent),
          mode: permissionMode,
          runKind,
          scrub: scrubOf(e.agent)
        })
      )
    })().catch((err) => console.error('run audit record not written:', (err as { code?: unknown } | null)?.code ?? 'error'))
  }
  // A Run's end goes to the block's author the same way, as a hidden message; a server restart ends the run and sends nothing.
  const runResults = new RunResults({
    submit: (chatId, text, run) =>
      needs.tasks().submit(chatId, text, [], undefined, undefined, undefined, undefined, 'run', undefined, { run }),
    chat: async (id) => {
      const m = await chats.get(id)
      return m ? { archived: isArchived(m), room: m.group !== undefined } : null
    }
  })
  const processes = new ProcessService({
    dataDir: ctx.dataDir,
    onWake: (e) => wakes.event(e),
    onRunEnd: (e) => {
      runResults.ended(e)
      auditRun(e)
    },
    env: async () => {
      await runEnv.ready()
      return runEnv.env()
    },
    chat: async (id) => {
      const m = await chats.get(id)
      return m ? { cwd: m.cwd, archived: isArchived(m) } : null
    },
    push: (e) =>
      e.kind === 'changed'
        ? ctx.broadcast({ event: 'processes:changed', payload: { chatId: e.chatId, running: e.running } })
        : ctx.broadcast({ event: 'processes:output', payload: { chatId: e.chatId, id: e.id, to: e.to } }),
    scrubOf
  })
  await processes.load()
  ctx.undo.push('processes', () => processes.shutdown())
  // Every removal path, not only the handler's: a deleted chat keeps no process.
  chats.setRemovedListener((id) => {
    needs.search.remove(id)
    processes.removeChat(id).catch(() => console.error('ending deleted chat processes failed'))
    // Caught: a throw here must not skip the forgets below.
    try {
      needs.terminals.endChat(id, 'remove')
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('ending deleted chat terminals failed:', typeof code === 'string' ? code : 'error')
    }
    wakes.forget(id)
    needs.turnCosts.forget(id)
  })
  const processIpc = await serveProcessIpc({ service: processes })
  ctx.undo.push('processIpc', () => processIpc.close())
  return { wakes, permissionMode, engineOf, processes, processIpc }
}
