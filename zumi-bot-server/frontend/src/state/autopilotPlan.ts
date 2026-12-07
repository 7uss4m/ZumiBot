import {
  isRunOpen,
  normalizePlanPath,
  planProblemText,
  validatePlan,
  type AutopilotPlan,
  type AutopilotRun,
  type PlanCard
} from '@zumibot/shared/autopilot'

/** The plan card's working copy: the user edits, drops and reorders cards and drops tools before Approve. */
export type PlanDraft = AutopilotPlan

export function moveCard(d: PlanDraft, key: string, by: -1 | 1): PlanDraft {
  const i = d.cards.findIndex((c) => c.key === key)
  const j = i + by
  if (i < 0 || j < 0 || j >= d.cards.length) return d
  const cards = [...d.cards]
  ;[cards[i], cards[j]] = [cards[j], cards[i]]
  return { ...d, cards }
}

/** Drops a card and every dependency on it, so the rest stay valid on that count. */
export function dropCard(d: PlanDraft, key: string): PlanDraft {
  return {
    ...d,
    cards: d.cards
      .filter((c) => c.key !== key)
      .map((c) => (c.dependsOn.includes(key) ? { ...c, dependsOn: c.dependsOn.filter((x) => x !== key) } : c))
  }
}

export function editCard(
  d: PlanDraft,
  key: string,
  patch: Partial<Pick<PlanCard, 'title' | 'goal' | 'check' | 'files' | 'dependsOn'>>
): PlanDraft {
  return { ...d, cards: d.cards.map((c) => (c.key === key ? { ...c, ...patch } : c)) }
}

export const dropTool = (d: PlanDraft, tool: string): PlanDraft => ({ ...d, tools: d.tools.filter((t) => t !== tool) })

/** A list typed as text: one entry per line or comma. */
export function listOf(text: string, path = false): string[] {
  const out = text
    .split(/[\n,]/)
    .map((x) => (path ? normalizePlanPath(x) : x.trim()))
    .filter((x) => x !== '')
  return [...new Set(out)]
}

/** The server's own rules, run on the draft so Approve waits until the plan would pass. */
export function draftProblems(d: PlanDraft, run: Pick<AutopilotRun, 'behavior'>): string[] {
  const problems = validatePlan(
    d,
    (run.behavior ?? []).map((b) => b.id)
  )
  return problems.length === 0 ? [] : planProblemText(problems).split('\n')
}

export interface PlanCardView {
  status: string
  note: string | null
  editable: boolean // the plan waits for review and there is one
  replan: boolean
  cancel: boolean
}

export function planCardView(run: AutopilotRun): PlanCardView {
  const count = run.cards?.length ?? run.plan?.cards.length ?? 0
  const status =
    run.stage === 'planning'
      ? `The planner is splitting the spec into cards${(run.planTries ?? 0) > 0 ? ` (try ${(run.planTries ?? 0) + 1})` : ''}.`
      : run.stage === 'ready'
        ? `Plan approved: ${count} ${count === 1 ? 'card is' : 'cards are'} on the board under one main task.`
        : run.plan
          ? 'Review the plan: edit, drop or reorder cards, then approve.'
          : 'There is no plan to review.'
  return {
    status,
    note: run.note ?? null,
    editable: run.stage === 'planReview' && run.plan !== undefined,
    replan: run.stage === 'planReview',
    cancel: isRunOpen(run)
  }
}

/** Whether the run's card is the plan card (else the spec card). */
export const showsPlan = (run: Pick<AutopilotRun, 'stage'>): boolean =>
  run.stage === 'planning' || run.stage === 'planReview' || run.stage === 'ready'
