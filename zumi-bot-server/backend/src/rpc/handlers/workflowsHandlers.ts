import { chatSource, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { copyTitle } from '@zumibot/shared/copyTitle'
import { summarizeVersions, workflowChanges, workflowDef } from '@zumibot/shared/definitionHistory'
import { nextFor } from '../../core/nextFor'
import { WORKFLOW_NOT_FOUND, withSample, workflowEditing } from '../../core/workflows/workflowEditing'
import {
  INVALID_WORKFLOW,
  NAME_MAX as WORKFLOW_NAME_MAX,
  parseTrigger,
  parseWorkflowInput,
  validId
} from '../../core/workflows/workflowInput'
import { PROBLEMS_TEXT } from '../../core/workflows/workflowRunner'
import { afterWorkflowName, resolveRunWorkflow, runWorkflowRest } from '@zumibot/shared/runWorkflow'
import { REPLY_TEXT_MAX, eventCall, type ChatRef } from '@zumibot/shared/workflowEvents'
import { APPROVAL_TEXT_MAX, OUTPUT_MAX, TRIGGER_BODY_MAX } from '@zumibot/shared/workflows'
import { bool, saveMeta, str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'
import { newSecret, VERSION_NOT_FOUND } from './context'

export type WorkflowsHandlerDeps = Pick<
  HandlerDeps,
  | 'chats'
  | 'checkMail'
  | 'hookUrl'
  | 'spendCaps'
  | 'workflowEditing'
  | 'workflowHistory'
  | 'workflowRunner'
  | 'workflowScheduler'
  | 'listSections'
  | 'workflowStore'
  | 'workflowsChanged'
>

const APPROVAL_NOTE_MAX = 2_000

const TEST_INPUT_MAX = 4 * OUTPUT_MAX // a step's input may join the outputs of several steps

/** The workflows:* RPC methods: workflows, their runs, triggers and saved versions. */
export function createWorkflowsHandlers(d: WorkflowsHandlerDeps, ctx: Pick<HandlerContext, 'capEngineCheck'>): AreaHandlers {
  const { chats, workflowStore, workflowRunner } = d
  const { capEngineCheck } = ctx
  const workflowEdit =
    d.workflowEditing ??
    workflowEditing({
      store: workflowStore,
      runner: workflowRunner,
      scheduler: { rearm: () => d.workflowScheduler.rearm() },
      changed: () => d.workflowsChanged(),
      newSecret,
      history: d.workflowHistory,
      capEngines: capEngineCheck
    })
  // Workflow, run, visit and step ids are made by randomUUID (or the editor, to the same shape); nothing else names one.
  const wid = (v: unknown, what: string): string => {
    const s = str(v, what)
    if (!validId(s)) throw new TypeError(`${what} must be a valid id`)
    return s
  }
  // Optional arguments arrive as null over the socket, since JSON has no undefined.
  const optText = (v: unknown, what: string, label: string, max: number): string | undefined => {
    if (v === undefined || v === null) return undefined
    const s = str(v, what)
    if (s.length > max) throw new Error(`${label} is longer than ${max} characters`)
    return s
  }
  return {
    'workflows:list': () => workflowStore.snapshot(),
    'workflows:getRun': (runId) => workflowStore.getRun(wid(runId, 'runId')),
    'workflows:save': async (raw, meta) => (await workflowEdit.save(parseWorkflowInput(raw), saveMeta(meta))).workflow,
    'workflows:remove': (id) => workflowEdit.remove(wid(id, 'id')),
    'workflows:history': async (id) => {
      const w = wid(id, 'id')
      const current = await workflowStore.get(w)
      if (!current) throw new Error(WORKFLOW_NOT_FOUND)
      return summarizeVersions(d.workflowHistory ? await d.workflowHistory.list(w) : [], workflowDef(current), workflowChanges)
    },
    'workflows:version': async (id, versionId) => {
      const w = wid(id, 'id')
      if (!(await workflowStore.get(w))) throw new Error(WORKFLOW_NOT_FOUND)
      const v = d.workflowHistory ? await d.workflowHistory.get(w, str(versionId, 'versionId')) : null
      if (!v) throw new Error(VERSION_NOT_FOUND)
      return v.def
    },
    'workflows:duplicate': async (id) => {
      const sourceId = wid(id, 'id')
      const source = await workflowStore.get(sourceId)
      if (!source) throw new Error(WORKFLOW_NOT_FOUND)
      const copyId = randomUUID()
      const now = Date.now()
      // Never the source's URL or secret: the copy gets a hook of its own, holding the source's latest call, so its
      // {{trigger.…}} fields and a run by hand work as they did. A draft until the copy exists, as for a save.
      const latest = source.trigger.kind === 'webhook' ? ((await workflowStore.hooks.hook(sourceId))?.latest ?? null) : null
      if (latest) await workflowStore.hooks.putHook({ id: copyId, secret: newSecret(), latest, draftAt: now })
      // Read fresh from the file, so nothing is shared with the source. Runs are not copied.
      // A copy is the user's own workflow: never a watch, and no end date.
      const copy = await workflowStore.copy(sourceId, ({ watch: _watch, endsAt: _ends, ...w }, all) => ({
        ...w,
        id: copyId,
        name: copyTitle(
          w.name,
          all.map((x) => x.name),
          WORKFLOW_NAME_MAX,
          'Workflow'
        ),
        // Off, so a schedule or webhook never fires twice; turning it on checks its problems as usual.
        enabled: false,
        nextRunAt: null,
        trigger: w.trigger.kind === 'webhook' ? { ...w.trigger, sample: latest } : w.trigger,
        createdAt: now,
        updatedAt: now
      }))
      if (!copy) {
        if (latest) await workflowStore.hooks.dropHook(copyId)
        throw new Error(WORKFLOW_NOT_FOUND)
      }
      if (latest) await workflowStore.hooks.clearDraft(copyId)
      await d.listSections.copied('workflows', sourceId, copyId)
      d.workflowsChanged()
      return copy
    },
    'workflows:setEnabled': async (id, on) => {
      const workflowId = wid(id, 'id')
      const enabled = bool(on, 'on')
      if (enabled) {
        const current = await workflowStore.get(workflowId)
        if (!current) throw new Error(WORKFLOW_NOT_FOUND)
        if ((await workflowRunner.problems(current)).length > 0) throw new Error(PROBLEMS_TEXT)
      }
      const now = Date.now()
      const saved = await workflowStore.update(workflowId, (old) => {
        if (enabled && old.endsAt !== undefined && old.endsAt <= now) throw new Error('The end date has passed')
        return old.enabled === enabled
          ? old
          : { ...old, enabled, updatedAt: now, nextRunAt: nextFor(old.trigger, enabled, old.timeZone, now, old.endsAt) }
      })
      if (!saved) throw new Error(WORKFLOW_NOT_FOUND)
      await d.workflowScheduler.rearm()
      d.workflowsChanged()
      return saved
    },
    'workflows:run': async (id, input) => {
      const workflowId = wid(id, 'id')
      const text = optText(input, 'input', 'Input', TRIGGER_BODY_MAX)
      const workflow = await workflowStore.get(workflowId)
      if (!workflow) throw new Error(WORKFLOW_NOT_FOUND)
      return workflowRunner.run(workflow, 'manual', text !== undefined ? { input: text } : {})
    },
    // `text` is the composer's text (`/run-workflow <name> <input>`) or just what follows the command. `workflowId`: the
    // Workflows list's pick, which wins over the name (two workflows may share one); typed by hand, the name decides.
    'workflows:runFromChat': async (chatId, text, workflowId) => {
      const id = str(chatId, 'chatId')
      const typed = optText(text ?? '', 'text', 'Input', TRIGGER_BODY_MAX) ?? ''
      // Optional, so null over the socket.
      const picked = workflowId === undefined || workflowId === null ? null : wid(workflowId, 'workflowId')
      const rest = runWorkflowRest(typed) ?? typed.trim()
      const meta = await chats.get(id)
      if (!meta) throw new Error('Chat not found')
      if (chatSource(meta) === 'private') throw new Error(PRIVATE_REFUSAL)
      const all = await workflowStore.list()
      let found: { id: string; input: string }
      if (picked !== null) {
        const named = all.find((x) => x.id === picked)
        if (!named) throw new Error(WORKFLOW_NOT_FOUND)
        found = { id: named.id, input: afterWorkflowName(rest, named.name) ?? rest }
      } else {
        const resolved = resolveRunWorkflow(rest, all)
        if ('error' in resolved) throw new Error(resolved.error)
        found = resolved
      }
      const w = all.find((x) => x.id === found.id)
      if (!w) throw new Error(WORKFLOW_NOT_FOUND)
      const items = await chats.loadItems(id)
      if (chatSource(await chats.get(id)) === 'private') throw new Error(PRIVATE_REFUSAL)
      let lastReply = ''
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i]!
        if (it.type === 'assistant') {
          lastReply = it.text.slice(0, REPLY_TEXT_MAX)
          break
        }
      }
      const chat: ChatRef = { id: meta.id, title: meta.title, folder: meta.cwd }
      return workflowRunner.run(w, 'chat', {
        input: found.input,
        chat: { chatId: meta.id, title: meta.title },
        call: eventCall({ chat, text: found.input, lastReply }, Date.now())
      })
    },
    'workflows:stop': (runId) => workflowRunner.stopRun(wid(runId, 'runId')),
    'workflows:continueCap': async (runId) => {
      if (!d.spendCaps) throw new Error('Spend caps are off')
      await d.spendCaps.continueWorkflow(wid(runId, 'runId'))
    },
    'workflows:retry': (runId, visitId, itemId) => {
      const run = wid(runId, 'runId'),
        visit = wid(visitId, 'visitId')
      // Optional, so null over the socket; given, it names one failed item of a For each visit.
      return itemId === undefined || itemId === null
        ? workflowRunner.retry(run, visit)
        : workflowRunner.retry(run, visit, wid(itemId, 'itemId'))
    },
    'workflows:approve': (runId, visitId, ok, text, note) => {
      const run = wid(runId, 'runId'),
        visit = wid(visitId, 'visitId'),
        approved = bool(ok, 'ok')
      const edited = optText(text, 'text', 'Text', APPROVAL_TEXT_MAX)
      const said = optText(note, 'note', 'Note', APPROVAL_NOTE_MAX)
      return workflowRunner.approve(run, visit, {
        ok: approved,
        ...(edited !== undefined ? { text: edited } : {}),
        ...(said !== undefined ? { note: said } : {})
      })
    },
    'workflows:testStep': async (draft, stepId, input) => {
      const w = parseWorkflowInput(draft)
      const step = wid(stepId, 'stepId')
      const text = str(input, 'input')
      if (text.length > TEST_INPUT_MAX) throw new Error(`Input is longer than ${TEST_INPUT_MAX} characters`)
      return workflowRunner.testStep(await withSample(workflowStore, w), step, text)
    },
    'workflows:checkMail': async (raw) => {
      // Parsed as a saved trigger is, so only the fields a workflow keeps reach the mail server.
      const t = parseTrigger(raw)
      if (t.kind !== 'email') throw new Error(INVALID_WORKFLOW)
      return d.checkMail ? d.checkMail(t) : { error: 'Email is not available on this server.' }
    },
    'workflows:draftWebhook': async () => {
      const id = randomUUID()
      const secret = newSecret()
      await workflowStore.hooks.putHook({ id, secret, latest: null, draftAt: Date.now(), reserved: true })
      return { id, url: d.hookUrl(id), secret }
    },
    'workflows:dropDraft': async (id) => {
      const hookId = wid(id, 'id')
      if (await workflowStore.get(hookId)) return
      await workflowStore.hooks.dropHook(hookId)
    },
    'workflows:webhook': async (id) => {
      const workflowId = wid(id, 'id')
      if (!(await workflowStore.get(workflowId)) && !(await workflowStore.hooks.hook(workflowId))) throw new Error(WORKFLOW_NOT_FOUND)
      // draftAt set: a remove racing this call would otherwise orphan the hook; the next save clears it.
      const hook = await workflowStore.hooks.ensureHook(workflowId, newSecret, Date.now())
      return { url: d.hookUrl(workflowId), secret: hook.secret, latest: hook.latest }
    },
    'workflows:newSecret': async (id) => {
      const workflowId = wid(id, 'id')
      if (!(await workflowStore.get(workflowId)) && !(await workflowStore.hooks.hook(workflowId))) throw new Error(WORKFLOW_NOT_FOUND)
      await workflowStore.hooks.ensureHook(workflowId, newSecret, Date.now())
      const secret = newSecret()
      if (!(await workflowStore.hooks.rotateSecret(workflowId, secret))) throw new Error(WORKFLOW_NOT_FOUND)
      return secret
    },
    'workflows:approvals': () => workflowStore.waitingApprovals()
  }
}
