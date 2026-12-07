import { isRunOpen, specProblemText, type AutopilotRun } from '@zumibot/shared/autopilot'

/** The chat's open Autopilot run, or its reported run until the report is dismissed; newest first, null when none. */
export function runOfChat(runs: readonly AutopilotRun[], chatId: string): AutopilotRun | null {
  const shown = (r: AutopilotRun): boolean => isRunOpen(r) || (r.stage === 'reported' && r.dismissedAt === undefined)
  return runs.filter((r) => r.chatId === chatId && shown(r)).sort((a, b) => b.startedAt - a.startedAt)[0] ?? null
}

/** The spec's path as the chat's folder sees it. */
export function specShownPath(run: Pick<AutopilotRun, 'cwd' | 'specPath'>): string {
  const base = run.cwd.replace(/[\\/]+$/, '')
  const p = run.specPath
  return p.startsWith(base) && /^[\\/]/.test(p.slice(base.length)) ? p.slice(base.length + 1).replace(/\\/g, '/') : p
}

export interface SpecCardView {
  status: string
  problems: string[] // one line each, from the spec's rules
  note: string | null // why the card waits on the user
  approve: boolean
  edit: boolean
  changes: boolean
  cancel: boolean
}

/** What the spec card shows and which buttons it offers; Approve only while the spec follows every rule. */
export function specCardView(run: AutopilotRun): SpecCardView {
  const problems = run.problems.length > 0 ? specProblemText(run.problems).split('\n') : []
  const review = run.stage === 'specReview'
  const status =
    run.stage === 'writing'
      ? run.autoFixes > 0 && run.problems.length > 0
        ? 'The spec writer is fixing the spec.'
        : run.revisions > 0
          ? 'The spec writer is revising the spec.'
          : 'The spec writer is reading the repo and writing the spec.'
      : run.stage === 'planning'
        ? 'Spec approved. Planning comes next.'
        : problems.length > 0
          ? 'The spec does not follow the rules yet: fix it or ask for changes.'
          : 'The spec is ready for your review.'
  return {
    status,
    problems,
    note: run.note ?? null,
    approve: review && problems.length === 0,
    edit: review,
    changes: review,
    cancel: isRunOpen(run)
  }
}

/** Pause or Resume for the whole run, at any open stage; null when neither fits. */
export function pauseControl(run: AutopilotRun): { action: 'pause' | 'resume'; label: string; note: string | null } | null {
  if (!isRunOpen(run)) return null
  return run.pausedAt !== undefined
    ? { action: 'resume', label: 'Resume run', note: 'Paused: nothing new starts and nothing is sent until you resume.' }
    : { action: 'pause', label: 'Pause run', note: null }
}
