import { isLocalAgent } from '@zumibot/shared/engine'
import type { AgentStore } from '../core/agents/agentStore'
import { chatSource } from '@zumibot/shared/privateChat'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dayOf } from '@zumibot/shared/spendCaps'
import { AutopilotService } from '../core/autopilot/autopilotService'
import { AUTOPILOT_FILE, AutopilotStore } from '../core/autopilot/autopilotStore'
import type { ChatService } from '../core/chat/chatService'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { ChatStore } from '../core/store/chatStore'
import { runPlanner } from '../core/autopilot/planner'
import type { TodoService } from '../core/todos/todoService'
import type { UsageService } from '../core/usage/usageService'
import type { ClaudeLocator, RunEnv } from './engines'
import type { ChatPush } from '@zumibot/shared/types'
import { createEpicBranch } from '../core/autopilot/epicBranch'
import { runReviewer } from '../core/autopilot/reviewer'
import { mergeBranches } from '../core/autopilot/mergeBranches'
import type { CheckLoop } from '../core/checks/checkLoop'
import type { Git } from '../core/git/git'
import type { WorktreeService } from '../core/git/worktrees'
import type { PullRequests } from '../core/github/pullRequests'
import type { SpendCaps } from '../core/caps/spendCaps'
import type { WiringContext } from './context'

export interface AutopilotNeeds {
  chats: Pick<ChatStore, 'get' | 'create' | 'patchInPlace'>
  agents: Pick<AgentStore, 'list'>
  push(p: ChatPush): void
  git: Git
  worktrees: Pick<WorktreeService, 'create'>
  checks: Pick<CheckLoop, 'set'>
  // Late: built after this. A card reaches its PR long after the server listens.
  pullRequests: () => Pick<PullRequests, 'createPr'>
  // Late: built after this. Its live estimates are what the run's cap judges.
  spendCaps: () => Pick<SpendCaps, 'autopilotSpent'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator' | 'chatsSpend'>
  todos: Pick<TodoService, 'addPlanCards' | 'userAssign' | 'userStartTask' | 'userStatus' | 'userComment'>
  timeZone(): Promise<string | null>
  // Late: built after this. Nothing is sent before the server listens.
  tasks: () => Pick<TaskQueue, 'submit' | 'pause' | 'resumePaused'>
  chatService: () => Pick<ChatService, 'stop'>
}

/** Autopilot (docs/architecture/autopilot.md): the run store, loaded now, and the service. `recover()` runs at start-up. */
export async function wireAutopilot(ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>, needs: AutopilotNeeds) {
  const log = (line: string): void => console.error(line)
  const store = new AutopilotStore(join(ctx.dataDir, AUTOPILOT_FILE), { log })
  await store.load()
  const autopilot = new AutopilotService({
    store,
    chat: async (id) => (await needs.chats.get(id)) ?? null,
    local: async (name) => isLocalAgent((await needs.agents.list()).find((a) => a.name === name)),
    // The user's own typed command, so 'user': held in no paused chat, never marked automated.
    submit: (chatId, text, command) => needs.tasks().submit(chatId, text, [], undefined, undefined, command, undefined, 'user'),
    stop: async (chatId) => needs.chatService().stop(chatId),
    // An empty payload: a run's text never rides an event, the tab asks autopilot:list.
    changed: () => ctx.broadcast({ event: 'autopilot:changed', payload: {} }),
    now: Date.now,
    newId: randomUUID,
    today: async () => dayOf(Date.now(), (await needs.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone).day,
    log,
    plan: async ({ chatId, cwd, input, signal }) => {
      const bin = await needs.claude.locate()
      if (!bin) return { raw: null, costUsd: 0 }
      await needs.runEnv.ready()
      let costUsd = 0
      // Recorded against the starting chat, like a room's moderator, so the run's spend counts it.
      const raw = await runPlanner({
        source: chatSource(await needs.chats.get(chatId)),
        bin,
        cwd,
        env: needs.runEnv.env(),
        input,
        signal,
        onCost: (c, id) => {
          costUsd += c.totalUsd
          needs.usage.recordModerator(chatId, c, id, Date.now())
        }
      })
      return { raw, costUsd }
    },
    addCards: (chatId, main, subs, folder) => needs.todos.addPlanCards(chatId, main, subs, folder),
    run: {
      createEpic: (run, branch) =>
        createEpicBranch({
          git: needs.git,
          repo: run.cwd,
          branch,
          specPath: run.specPath,
          message: `Autopilot spec: ${run.input.split('\n')[0].slice(0, 60)}`
        }),
      merge: (root, branches) => mergeBranches(needs.git, root, branches),
      newWorktree: (repo, slug, at) => needs.worktrees.create(repo, slug, { at }),
      createChat: async (o) => {
        const meta = await needs.chats.create(o.agent, o.cwd, { title: o.title, worktree: o.worktree, task: { todoId: o.todoId } })
        // Manual mode: every edit and command reaches the run's allow list (ChatService.toolGate), none runs by the CLI's own rules.
        const marked = await needs.chats.patchInPlace(meta.id, () => ({
          autopilot: { runId: o.runId, key: o.key },
          permissionMode: 'manual'
        }))
        if (marked) needs.push({ chatId: meta.id, kind: 'meta', meta: marked })
        return marked ?? meta
      },
      chat: async (id) => (await needs.chats.get(id)) ?? null,
      startTask: async (todoId, agent, chatId, folder) => {
        await needs.todos.userAssign(todoId, agent, folder)
        await needs.todos.userStartTask(todoId, { agent, chatId, at: Date.now() })
      },
      setCheck: (chatId, command, rounds) => needs.checks.set(chatId, { command, rounds }),
      // Automated, so a chat the run's cap or the user paused holds it until Resume.
      submit: (chatId, text, command) => needs.tasks().submit(chatId, text, [], undefined, undefined, command, undefined, 'autopilot'),
      stopChat: (chatId) => needs.chatService().stop(chatId),
      dirty: async (root) => {
        const out = await needs.git(['status', '--porcelain', '--untracked-files=all'], root)
        return out.stdout.split('\n').filter((l) => l.trim() !== '').length
      },
      diff: async (root, base) => (await needs.git(['diff', `${base}...HEAD`], root, { timeoutMs: 60_000 })).stdout,
      review: async ({ chatId, cwd, card, run, diff, signal }) => {
        const bin = await needs.claude.locate()
        if (!bin) return { findings: null, costUsd: 0 }
        await needs.runEnv.ready()
        let costUsd = 0
        const findings = await runReviewer({
          source: chatSource(await needs.chats.get(chatId)),
          bin,
          cwd,
          env: needs.runEnv.env(),
          card,
          behavior: run.behavior ?? [],
          diff,
          signal,
          onCost: (c, id) => {
            costUsd += c.totalUsd
            needs.usage.recordModerator(chatId, c, id, Date.now())
          }
        })
        return { findings, costUsd }
      },
      createPr: (chatId, o) =>
        needs.pullRequests().createPr(chatId, { title: o.title, body: o.body, draft: false, footer: o.footer, base: o.base }),
      cardStatus: async (todoId, status) => void (await needs.todos.userStatus(todoId, status)),
      cardComment: async (todoId, text) => void (await needs.todos.userComment(todoId, text)),
      spend: (chatIds, from) => needs.usage.chatsSpend(chatIds, from),
      spent: (run) => needs.spendCaps().autopilotSpent(autopilot.capRefOfRun(run)),
      pauseChat: (chatId) => needs.tasks().pause(chatId),
      resumeChat: (chatId) => needs.tasks().resumePaused(chatId)
    }
  })
  return { autopilot }
}
