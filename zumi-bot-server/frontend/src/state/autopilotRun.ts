import { capUsd } from '@zumibot/shared/spendCaps'
import type { AutopilotRun, RunCardState } from '@zumibot/shared/autopilot'

/** Whether the run's card is the run card: running, reported, or approved and waiting for the night. */
export const showsRun = (run: Pick<AutopilotRun, 'stage'>): boolean =>
  run.stage === 'running' || run.stage === 'reported' || run.stage === 'ready'

export interface RunRow {
  key: string
  title: string
  status: string // the card's place, in words
  tone: 'muted' | 'busy' | 'ok' | 'bad'
  detail: string | null // blocked: reason and question; skipped: what it waits on
  pr: { number: number; url: string } | null
  chatId: string | null
}

const PHASE: Record<NonNullable<RunCardState['phase']>, string> = {
  working: 'Working',
  reviewing: 'In review',
  fixing: 'Fixing review findings',
  finishing: 'Opening the PR'
}

export function runRows(run: AutopilotRun): RunRow[] {
  const titles = new Map((run.plan?.cards ?? []).map((c) => [c.key, c.title]))
  return (run.cards ?? []).map((c) => {
    const base = { key: c.key, title: titles.get(c.key) ?? c.key, pr: c.pr ?? null, chatId: c.chatId ?? null }
    switch (c.status) {
      case 'pending':
        return { ...base, status: 'Waiting', tone: 'muted', detail: null }
      case 'running':
        return { ...base, status: PHASE[c.phase ?? 'working'], tone: 'busy', detail: null }
      case 'done':
        return { ...base, status: 'PR opened', tone: 'ok', detail: null }
      case 'blocked':
        return { ...base, status: 'Blocked', tone: 'bad', detail: [c.reason, c.question].filter(Boolean).join(' ') || null }
      case 'skipped':
        return {
          ...base,
          status: 'Skipped',
          tone: 'muted',
          detail: `Waits on ${(c.waitingOn ?? []).map((k) => titles.get(k) ?? k).join(', ')}.`
        }
      case 'cancelled':
        return { ...base, status: 'Cancelled', tone: 'muted', detail: null }
    }
  })
}

export function runHeadline(run: AutopilotRun): string {
  const rows = run.cards ?? []
  const count = (s: RunCardState['status']): number => rows.filter((c) => c.status === s).length
  if (run.stage === 'ready') return run.note ?? 'The plan is approved; the run has not started.'
  if (run.stage === 'running')
    return `${count('done')} of ${rows.length} cards done${count('blocked') ? `, ${count('blocked')} blocked` : ''}.`
  const r = run.report
  if (!r) return 'The run ended.'
  const cap = r.capHit ? ` Stopped at its spend cap (${capUsd(r.capHit.spentUsd)} of ${capUsd(r.capHit.limitUsd)}).` : ''
  return `Finished: ${r.prs.length} ${r.prs.length === 1 ? 'PR' : 'PRs'} opened, ${r.blocked.length} blocked, ${r.skipped.length} skipped. Total ${capUsd(r.costs.total)}.${cap}`
}

/** The report's cost lines: spec, plan, each card, total. */
export function costLines(run: AutopilotRun): { label: string; usd: string }[] {
  const r = run.report
  if (!r) return []
  const titles = new Map((run.plan?.cards ?? []).map((c) => [c.key, c.title]))
  return [
    { label: 'Spec', usd: capUsd(r.costs.spec) },
    { label: 'Plan', usd: capUsd(r.costs.plan) },
    ...r.costs.cards.map((c) => ({ label: titles.get(c.key) ?? c.key, usd: capUsd(c.usd) })),
    { label: 'Total', usd: capUsd(r.costs.total) }
  ]
}
