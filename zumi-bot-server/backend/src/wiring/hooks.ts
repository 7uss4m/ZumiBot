import { createLimiter } from '../auth/rateLimit'
import type { RoutineRunner } from '../core/routines/routineRunner'
import type { RoutineStore } from '../core/routines/routineStore'
import type { WorkflowRunner } from '../core/workflows/workflowRunner'
import type { WorkflowStore } from '../core/workflows/workflowStore'
import { createHookHandler, routineHookTarget, workflowHookTarget } from '../http/hooks'

/** Webhooks (/hooks/:id) for routines and workflows, with their own limiter for bad secrets. */
export function wireHooks(needs: {
  routineStore: RoutineStore
  runner: RoutineRunner
  workflowStore: WorkflowStore
  workflowRunner: WorkflowRunner
}) {
  const { routineStore, runner, workflowStore, workflowRunner } = needs
  const hooks = createHookHandler({
    targets: [routineHookTarget({ store: routineStore, runner }), workflowHookTarget({ store: workflowStore, runner: workflowRunner })],
    badSecrets: createLimiter({ now: Date.now }),
    now: () => Date.now()
  })
  return { hooks }
}
