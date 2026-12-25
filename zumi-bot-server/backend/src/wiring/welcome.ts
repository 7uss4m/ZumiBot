import { join } from 'node:path'
import { displayName } from '@zumibot/shared/frontmatter'
import type { WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { cardQuestionChats } from '../core/notify/quietSummary'
import type { NotifyService } from '../core/notify/notifyService'
import type { RoutineStore } from '../core/routines/routineStore'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { TodoService } from '../core/todos/todoService'
import { usageAgentLabel, type UsageService } from '../core/usage/usageService'
import { WELCOME_FILE, WelcomeBack } from '../core/welcome/welcomeBack'
import { buildDigest, lastTurnError, type DigestChat } from '../core/welcome/welcomeDigest'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { NightShift } from '../core/nightShift/nightShift'
import type { WiringContext } from './context'

// Chats whose items are read for how their last turn ended, newest reply first: a return after days must not read them all.
export const WELCOME_CHATS_READ_MAX = 200

export interface WelcomeNeeds {
  chats: Pick<ChatStore, 'list' | 'loadItems'>
  settings: Pick<SettingsStore, 'get'>
  usage: Pick<UsageService, 'spendBetween'>
  notify: Pick<NotifyService, 'waitingNow'>
  routineStore: Pick<RoutineStore, 'list' | 'runs'>
  workflowStore: Pick<WorkflowStore, 'list' | 'runs'>
  todos: Pick<TodoService, 'list'>
  /** Night Shift (built just before this): reports filed since then, and the chats a report or a running shift speaks for. */
  nightShift: Pick<NightShift, 'reportsFiledSince' | 'chatsOfShiftsFiledSince' | 'inShift'>
}

/** The Welcome back card (docs/architecture/welcome-back.md). */
export async function wireWelcome(ctx: Pick<WiringContext, 'dataDir' | 'broadcast' | 'now'>, needs: WelcomeNeeds) {
  const collect = async (since: number, until: number): Promise<WelcomeDigest> => {
    const [metas, routines, routineRuns, workflows, workflowRuns, board] = await Promise.all([
      needs.chats.list(),
      needs.routineStore.list(),
      needs.routineStore.runs(),
      needs.workflowStore.list(),
      needs.workflowStore.runs(),
      needs.todos.list(null)
    ])
    const turned = new Set(
      metas
        .filter((m) => m.replyAt !== undefined && m.replyAt >= since && m.replyAt <= until)
        .sort((a, b) => b.replyAt! - a.replyAt!)
        .slice(0, WELCOME_CHATS_READ_MAX)
        .map((m) => m.id)
    )
    const shiftChats = needs.nightShift.chatsOfShiftsFiledSince(since)
    const chats: DigestChat[] = []
    for (const m of metas) {
      const error = turned.has(m.id) ? lastTurnError(await needs.chats.loadItems(m.id).catch(() => [])) : undefined
      chats.push({
        id: m.id,
        title: m.title,
        who: m.group ? 'Room' : displayName(m.agentName),
        // Only chats read above can say how they ended; the rest are outside the window anyway.
        ...(turned.has(m.id) && m.replyAt !== undefined ? { replyAt: m.replyAt } : {}),
        ...(m.muted ? { muted: true as const } : {}),
        sidecar: m.workflow !== undefined || m.asked !== undefined || shiftChats.has(m.id) || needs.nightShift.inShift(m.id),
        ...(m.pr ? { pr: { number: m.pr.number, state: m.pr.state } } : {}),
        ...(error !== undefined ? { error } : {})
      })
    }
    const routineName = new Map(routines.map((r) => [r.id, r.name] as const))
    const workflowName = new Map(workflows.map((w) => [w.id, w.name] as const))
    const spend = [...needs.usage.spendBetween(since, until)]
      .map(([agent, v]) => ({ label: usageAgentLabel(agent), usd: v }))
      .sort((a, b) => b.usd - a.usd)
    return buildDigest({
      since,
      until,
      chats,
      waiting: [...needs.notify.waitingNow(until), ...cardQuestionChats(board.items)],
      cardsDone: board.items
        .filter((t) => t.removed === null && t.done !== null)
        .map((t) => ({
          id: t.id,
          text: t.text,
          at: t.done!.at,
          by: t.done!.by === 'user' ? 'user' : displayName(t.done!.by),
          ...(t.task ? { chatId: t.task.chatId } : {})
        })),
      // An archived report was already read.
      reports: needs.nightShift.reportsFiledSince(since).filter((r) => r.archivedAt === undefined),
      routineFailures: Object.values(routineRuns)
        .flat()
        .filter((r) => r.status === 'failed')
        .map((r) => ({
          routineId: r.routineId,
          name: routineName.get(r.routineId) ?? 'A routine',
          chatId: r.chatId,
          at: r.endedAt ?? r.startedAt,
          ...(r.error ? { error: r.error } : {})
        })),
      workflowFailures: Object.values(workflowRuns)
        .flat()
        .filter((r) => r.status === 'failed')
        .map((r) => ({
          workflowId: r.workflowId,
          name: workflowName.get(r.workflowId) ?? 'A workflow',
          runId: r.id,
          at: r.endedAt ?? r.startedAt,
          ...(r.error ? { error: r.error } : {})
        })),
      cost: { totalUsd: spend.reduce((s, a) => s + a.usd, 0), agents: spend }
    })
  }

  const welcome = new WelcomeBack({
    file: join(ctx.dataDir, WELCOME_FILE),
    now: () => ctx.now(),
    enabled: async () => (await needs.settings.get()).welcomeBack,
    collect,
    changed: (digest) => ctx.broadcast({ event: 'welcome:changed', payload: { digest } }),
    log: (line) => console.error(line)
  })
  await welcome.load()
  return { welcome }
}
