import { chatSource } from '@zumibot/shared/privateChat'
import { currentDailyWindow } from '@zumibot/shared/dailyWindow'
import type { Engine } from '@zumibot/shared/engine'
import {
  REMEMBER_BUDGET_ERROR,
  REMEMBER_IDLE_MS,
  type HeldFinding,
  type RememberingSettings,
  type RememberingThreadView,
  type RememberingView
} from '@zumibot/shared/remembering'
import type { RoutineRun } from '@zumibot/shared/routines'
import { parseSpendCap } from '@zumibot/shared/spendCaps'
import type { NightShift } from '../core/nightShift/nightShift'
import type { NightShiftStore } from '../core/nightShift/nightShiftStore'
import type { QuietStore } from '../core/notify/quietStore'
import { DeliveryGate } from '../core/remembering/deliveryGate'
import { NoteTaker, type NoteTakerDeps } from '../core/remembering/noteTaker'
import { runNoteTaker } from '../core/remembering/noteTakerCall'
import { RememberingStore } from '../core/remembering/rememberingStore'
import type { RoutineEditing } from '../core/routines/routineEditing'
import type { RoutineRunner, RoutineRunnerDeps } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { WatchService } from '../core/routines/watchService'
import type { ApprovalStore } from '../core/store/approvalStore'
import type { ChatStore } from '../core/store/chatStore'
import type { RunCost } from '../core/usage/runCost'
import { rememberTestAnyHour, rememberTestIdleMs } from '../devEnv'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface RememberingAdmin {
  enabled(): boolean
  view(): Promise<RememberingView>
  set(s: RememberingSettings): Promise<RememberingView>
  forget(routineId: string): Promise<RememberingView>
}

export interface RememberingNeeds {
  chats: Pick<ChatStore, 'list' | 'get' | 'loadItems'>
  approvals: Pick<ApprovalStore, 'has'>
  routineStore: Pick<RoutineStore, 'get' | 'list' | 'runs' | 'snapshot'>
  routineEdit: Pick<RoutineEditing, 'remove'>
  watches: Pick<WatchService, 'createRemembered' | 'rememberedOf' | 'subjectsOf' | 'pauseRemembered' | 'resumeRemembered'>
  runner: Pick<RoutineRunner, 'postHeld' | 'abortRemembered'>
  quietStore: Pick<QuietStore, 'settings'>
  timeZone(): Promise<string>
  usage: { recordModerator(chatId: string, cost: RunCost, id: string | null, at: number): void }
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  engineOf(agent: string): Promise<Engine>
  isolationOf(agent: string): string
  nightShiftStore: Pick<NightShiftStore, 'shifts'>
  nightShift: Pick<NightShift, 'inShift'>
  // Test hook: replaces the Haiku CLI call so wiring tests can exercise NoteTaker without spawning claude.
  noteCall?: NoteTakerDeps['call']
}

const errCode = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : 'error'
}

const setUnrefTimer = (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
  const t = setTimeout(fn, ms)
  t.unref()
  return t
}

const clearUnrefTimer = (t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>)

// The note-taker's seeding reads every chat: never awaited by switch-on or startup. Logs carry no ids or text here.
const startNoteTaker = (noteTaker: NoteTaker): void => {
  noteTaker.start().catch((err) => console.error('remembering note-taker start failed:', errCode(err)))
}

// The newest finding: only a changed or done run found something (a `same` summary is just "nothing new").
function newestSummary(runs: readonly RoutineRun[] | undefined): string | null {
  if (!runs || runs.length === 0) return null
  let best: RoutineRun | null = null
  for (const r of runs) {
    if (!r.summary || (r.verdict !== 'changed' && r.verdict !== 'done')) continue
    if (!best || r.startedAt > best.startedAt) best = r
  }
  return best?.summary ?? null
}

/** Remembered threads: per-machine store, delivery noise-budget gate, Haiku note-taker, and RPC admin surface. */
export async function wireRemembering(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'now' | 'broadcast'>, needs: RememberingNeeds) {
  const {
    chats,
    approvals,
    routineStore,
    routineEdit,
    watches,
    runner,
    quietStore,
    timeZone,
    usage,
    claude,
    runEnv,
    engineOf,
    isolationOf,
    nightShiftStore,
    nightShift
  } = needs

  const store = new RememberingStore(ctx.dataDir, ctx.now)
  await store.load()

  const changed = (): void => ctx.broadcast({ event: 'remembering:changed', payload: {} })
  const overBudget = async (): Promise<boolean> => store.spend(ctx.now()) >= store.settings().weeklyBudgetUsd

  // True when a non-watch routine targets this chat directly or created it as a run chat (explicit watches and remembered
  // threads live on ordinary user chats and must not block the note-taker).
  const isRoutineChat = async (chatId: string): Promise<boolean> => {
    const { routines, runs } = await routineStore.snapshot()
    for (const r of routines) {
      if (r.watch) continue
      if (r.target.kind === 'chat' && r.target.chatId === chatId) return true
      if (r.target.kind !== 'chat' && (runs[r.id] ?? []).some((run) => run.chatId === chatId)) return true
    }
    return false
  }

  // Covers both an open/unfiled shift (including in-flight sentTo) and past shifts kept in night-shift.json.
  const isNightShift = (chatId: string): boolean =>
    nightShift.inShift(chatId) || nightShiftStore.shifts().some((r) => r.cards.some((c) => c.chatIds.includes(chatId)))

  const gate = new DeliveryGate({
    store,
    routines: routineStore,
    chats,
    postHeld: async (routineId, runId, text) => {
      const posted = await runner.postHeld(routineId, runId, text)
      // DeliveryGate already unheld this run before calling postHeld, so held changed even when posting returns false.
      changed()
      return posted
    },
    quietNow: async () => {
      const s = await quietStore.settings()
      return s.enabled ? currentDailyWindow(s, await timeZone(), ctx.now()) : null
    },
    timeZone,
    overBudget,
    now: ctx.now,
    setTimer: setUnrefTimer,
    clearTimer: clearUnrefTimer,
    anyHour: rememberTestAnyHour()
  })

  const noteTaker = new NoteTaker({
    store,
    chats,
    approvals,
    watches: {
      createRemembered: async (chatId, agent, end, askedAt) => {
        const made = await watches.createRemembered(chatId, agent, end, askedAt)
        if (made) changed()
        return made
      },
      rememberedOf: (chatId) => watches.rememberedOf(chatId),
      subjectsOf: (chatId) => watches.subjectsOf(chatId)
    },
    usage,
    engineOf,
    isolationOf,
    isRoutineChat,
    isNightShift,
    timeZone,
    call:
      needs.noteCall ??
      (async ({ chatId, input, signal, onCost }) => {
        const bin = await claude.locate()
        if (!bin) return null
        await runEnv.ready()
        let costed = false
        // No tools and no session: the home folder is only where the call starts.
        const res = await runNoteTaker({
          source: chatSource(await chats.get(chatId)),
          bin,
          cwd: ctx.home,
          env: runEnv.env(),
          input,
          signal,
          onCost: (c, id) => {
            costed = true
            onCost(c, id)
          }
        })
        if (costed) changed()
        return res
      }),
    now: ctx.now,
    setTimer: setUnrefTimer,
    clearTimer: clearUnrefTimer,
    idleMs: rememberTestIdleMs(REMEMBER_IDLE_MS)
  })

  const runnerDep: NonNullable<RoutineRunnerDeps['remembered']> = {
    enabled: () => store.settings().enabled,
    overBudget,
    spent: (usd) => {
      if (!(usd > 0)) return
      void store.addSpend(usd, ctx.now()).then(
        () => changed(),
        (err) => console.error('remembering spend failed:', errCode(err))
      )
    },
    found: async (f: HeldFinding) => {
      await gate.found(f)
      changed()
    }
  }

  const view = async (): Promise<RememberingView> => {
    const [remembered, chatList, allRuns] = await Promise.all([watches.rememberedOf(), chats.list(), routineStore.runs()])
    const titles = new Map(chatList.map((c) => [c.id, c.title]))
    const threads: RememberingThreadView[] = remembered
      .map((r) => {
        const watch = r.watch!
        const rem = watch.remembered!
        return {
          routineId: r.id,
          chatId: watch.chatId,
          chatTitle: titles.get(watch.chatId) ?? '',
          subject: rem.subject,
          since: watch.createdAt,
          lastFinding: newestSummary(allRuns[r.id]),
          endsAt: r.endsAt ?? null,
          enabled: r.enabled
        }
      })
      .sort((a, b) => b.since - a.since)
    return {
      settings: store.settings(),
      spentUsd: store.spend(ctx.now()),
      held: store.held().length,
      threads
    }
  }

  // Serialize admin mutations so rapid off/on toggles or forget calls never interleave pause/resume out of order.
  let adminQueue: Promise<unknown> = Promise.resolve()
  const serialAdmin = <T>(op: () => Promise<T>): Promise<T> => {
    const next = adminQueue.then(op, op)
    adminQueue = next.catch(() => undefined)
    return next
  }

  const admin: RememberingAdmin = {
    enabled: () => store.settings().enabled,
    view,
    set: (s: RememberingSettings): Promise<RememberingView> =>
      serialAdmin(async () => {
        const weeklyBudgetUsd = parseSpendCap(s.weeklyBudgetUsd)
        if (weeklyBudgetUsd === null) throw new Error(REMEMBER_BUDGET_ERROR)
        const prev = store.settings()
        const enabled = Boolean(s.enabled)
        await store.setSettings({ enabled, weeklyBudgetUsd })
        if (!enabled) {
          // Switch-off stops note-taker timers/calls, clears held findings via gate.clear() (never gate.stop(), which is permanent),
          // and pauses remembered threads.
          noteTaker.stop()
          runner.abortRemembered()
          await gate.clear()
          await watches.pauseRemembered()
        } else if (!prev.enabled) {
          await watches.resumeRemembered()
          startNoteTaker(noteTaker)
        } else if (weeklyBudgetUsd > prev.weeklyBudgetUsd) {
          await gate.tick().catch(() => undefined)
        }
        changed()
        return view()
      }),
    forget: (routineId: string): Promise<RememberingView> =>
      serialAdmin(async () => {
        const routine = await routineStore.get(routineId)
        if (!routine || !routine.watch?.remembered) throw new Error('Not a remembered thread')
        await routineEdit.remove(routineId)
        for (const h of store.held()) {
          if (h.routineId === routineId) await store.unhold(h.runId)
        }
        changed()
        return view()
      })
  }

  return {
    store,
    gate,
    noteTaker,
    runnerDep,
    admin,
    async start(): Promise<void> {
      // A failed first tick must not keep the note-taker from starting; the gate re-arms on its next finding.
      await gate.tick().catch((err) => console.error('remembering delivery tick failed:', errCode(err)))
      if (store.settings().enabled) startNoteTaker(noteTaker)
    },
    stop(): void {
      gate.stop()
      noteTaker.stop()
    },
    async forgetChat(chatId: string): Promise<void> {
      const had = store.held().some((h) => h.chatId === chatId) || (await watches.rememberedOf(chatId)).length > 0
      await store.forgetChat(chatId)
      if (had) changed()
    }
  }
}

export type WiredRemembering = Awaited<ReturnType<typeof wireRemembering>>
