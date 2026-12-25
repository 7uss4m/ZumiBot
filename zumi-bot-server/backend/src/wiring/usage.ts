import { join } from 'node:path'
import type { TurnCost } from '@zumibot/shared/missionControl'
import { privateToolOf } from '../core/chat/chatService'
import { DispatchService } from '../core/dispatch/dispatchService'
import { createCostBaseline } from '../core/usage/costBaseline'
import { EstimateCache } from '../core/usage/estimateCache'
import { TurnTimes } from '../core/usage/turnTimes'
import { TurnTimesStore } from '../core/usage/turnTimesStore'
import { TurnCosts } from '../core/usage/turnCosts'
import { UsageService, usageAgentLabel } from '../core/usage/usageService'
import { UsageStore } from '../core/usage/usageStore'
import type { EmbedStore } from '../core/embeds/embedStore'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import type { ChatStore } from '../core/store/chatStore'
import type { WiringContext } from './context'

export interface UsageNeeds {
  chats: ChatStore
  // Late: the workflow store is built further down; usage only asks it for names once a page reads usage.
  workflowStore: () => Pick<WorkflowStore, 'list'>
  // Late: the invites wiring counts a guest's spend from each cost event and is built after this.
  turnCost(c: TurnCost): void
  // Late: the embeds are wired after usage; usage asks only once a page reads it.
  embeds: () => Pick<EmbedStore, 'list'>
}

/** Usage and cost (docs/architecture/usage.md), with dispatched subagents and Mission Control's turn costs, which share its feed. */
export function wireUsage(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'broadcast' | 'now'>, needs: UsageNeeds) {
  const { dataDir, home } = ctx
  const { chats } = needs
  const projectsDir = join(home, '.claude', 'projects')
  const costBaseline = createCostBaseline(projectsDir)
  const usageStore = new UsageStore(join(dataDir, 'usage-records.jsonl'))
  const usage = new UsageService({
    store: usageStore,
    cache: new EstimateCache(join(dataDir, 'usage-estimates.json')),
    chats,
    projectsDir,
    changed: (chatId) => ctx.broadcast({ event: 'usage:changed', payload: { chatId } }),
    agentLabel: usageAgentLabel,
    workflowNames: async () => new Map((await needs.workflowStore().list()).map((w) => [w.id, w.name])),
    embedNames: async () =>
      new Map(
        needs
          .embeds()
          .list()
          .map((e) => [e.id, e.name])
      )
  })
  // What dispatched subagents do; sent on every save, which a running turn coalesces to about once a second.
  const dispatch = new DispatchService({
    store: chats,
    now: () => ctx.now(),
    privateTool: privateToolOf,
    onChanged: (chatId) => ctx.broadcast({ event: 'dispatch:changed', payload: { chatId } })
  })
  // Mission Control: the cost of each chat+agent's current or last turn, fed by ChatService, told to every tab as it grows.
  const turnCosts = new TurnCosts({
    emit: (c) => {
      ctx.broadcast({ event: 'chats:turnCost', payload: c })
      needs.turnCost(c)
    },
    now: () => ctx.now(),
    setTimer: (fn, ms) => {
      const t = setTimeout(fn, ms)
      return { clear: () => clearTimeout(t) }
    }
  })
  const turnTimes = new TurnTimes({
    store: new TurnTimesStore(join(dataDir, 'turn-times.jsonl')),
    emit: (e) => ctx.broadcast({ event: 'chats:turnEta', payload: e }),
    now: () => ctx.now()
  })
  return { turnTimes, projectsDir, costBaseline, usageStore, usage, dispatch, turnCosts }
}
