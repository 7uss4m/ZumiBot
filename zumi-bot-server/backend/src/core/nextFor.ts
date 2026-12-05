import type { RoutineTrigger } from '@zumibot/shared/routines'
import type { WorkflowTrigger } from '@zumibot/shared/workflows'
import { nextRun } from '@zumibot/shared/schedule'
import { clampToEnd } from '@zumibot/shared/watches'

/** When a routine or workflow due by schedule fires next, never past `endsAt` (a watch's end); null for anything else, or while it is off. */
export function nextFor(
  trigger: RoutineTrigger | WorkflowTrigger,
  enabled: boolean,
  timeZone: string,
  now: number,
  endsAt?: number
): number | null {
  return enabled && trigger.kind === 'schedule' ? clampToEnd(nextRun(trigger.schedule, timeZone, now), endsAt) : null
}
