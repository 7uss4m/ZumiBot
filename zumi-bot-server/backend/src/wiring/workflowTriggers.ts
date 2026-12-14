import { watch as fsWatch } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Workflow } from '@zumibot/shared/workflows'
import { createScheduler } from '../core/routines/scheduler'
import type { ChatStore } from '../core/store/chatStore'
import { FileWatchers, fileBusy } from '../core/workflows/fileWatchers'
import { connectImap, mailStateFile, parseMail } from '../core/workflows/mailClient'
import { MailWatchers } from '../core/workflows/mailWatchers'
import { WorkflowEventDispatcher } from '../core/workflows/workflowEvents'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { WiringContext } from './context'
import type { Late } from './late'

export interface WorkflowTriggersNeeds {
  chats: ChatStore
  workflowStore: WorkflowStore
  workflowRunner: WorkflowRunner
  mailAccount(id: string): { username: string; password: string } | null
  // Filled here: the event sources (replies, to-dos, the Inbox) were built long before and fire through it.
  eventDispatcher: Late<WorkflowEventDispatcher>
  // Hands the watches to the workflow change events, which start them after recovery.
  setWatchers(file: FileWatchers, mail: MailWatchers): void
  // Hub workflows (docs/architecture/hub.md): while this server's workflows live on its hub, only its own watches'
  // workflows are started here (the hub's own triggers start the rest).
  hubWorkflowsOn?: () => boolean
}

/** What starts a workflow (docs/architecture/workflows.md): in-app events, folder watches, mail polls and the schedule. */
export function wireWorkflowTriggers(ctx: Pick<WiringContext, 'dataDir'>, needs: WorkflowTriggersNeeds) {
  const { dataDir } = ctx
  const { chats, workflowStore, workflowRunner, mailAccount, eventDispatcher, setWatchers } = needs
  const ownList = async (): Promise<Workflow[]> => {
    const list = await workflowStore.list()
    return needs.hubWorkflowsOn?.() ? list.filter((w) => w.watch !== undefined) : list
  }
  // Starts the workflows whose trigger is an in-app event; log lines carry ids and messages only, never event text.
  const dispatcher = new WorkflowEventDispatcher({
    workflows: ownList,
    run: (w, via, o) => workflowRunner.run(w, via, o),
    chatMeta: (id) => chats.get(id),
    getRun: (id) => workflowStore.getRun(id),
    busy: (id) => workflowRunner.busy(id),
    activeDepths: (id) => workflowRunner.activeDepths(id),
    now: () => Date.now(),
    log: (line) => console.error(line)
  })
  eventDispatcher.set(dispatcher)
  // Folder watches for the File trigger; they start after recovery (below), so no event runs before the held runs do.
  const fileWatchers = new FileWatchers({
    watch: (dir, onChange, onError) => {
      const w = fsWatch(dir, { recursive: true }, (type, name) => {
        if (name) onChange(String(name), type)
      })
      w.on('error', onError)
      return w
    },
    stat: (p) =>
      stat(p).then(
        (s) => (s.isDirectory() ? 'dir' : 'file'),
        () => null
      ),
    emit: (e, workflowId) => {
      void eventDispatcher.peek()?.emit(e, { only: workflowId })
    },
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    log: (line) => console.error(line),
    busy: fileBusy(workflowRunner)
  })
  // Mail polls for the Email trigger, started with the folder watches. Logs name the workflow, never the user or password.
  const mailWatchers = new MailWatchers({
    connect: connectImap,
    parse: parseMail,
    account: mailAccount,
    state: mailStateFile(join(dataDir, 'workflow-mail.json')),
    emit: (e, workflowId) => {
      void eventDispatcher.peek()?.emit(e, { only: workflowId })
    },
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      t.unref()
      return { clear: () => clearTimeout(t) }
    },
    log: (line) => console.error(line),
    freeRuns: (id) => workflowRunner.freeRuns(id)
  })
  setWatchers(fileWatchers, mailWatchers)
  const workflowScheduler = createScheduler<Workflow>({
    store: { list: ownList, update: (id, fn) => workflowStore.update(id, fn) },
    runner: workflowRunner,
    now: () => Date.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { clear: () => clearTimeout(t) }
    },
    onError: (err) => console.error('workflow scheduler failed:', err instanceof Error ? err.message : err)
  })
  return { workflowScheduler }
}
