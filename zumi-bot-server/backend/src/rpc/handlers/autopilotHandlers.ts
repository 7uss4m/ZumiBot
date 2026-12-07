import type { AutopilotPlan, PlanAnswer, SpecAnswer } from '@zumibot/shared/autopilot'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type AutopilotHandlerDeps = Pick<HandlerDeps, 'autopilot'>

function answer(v: unknown): SpecAnswer {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('answer must be an object')
  const a = v as Record<string, unknown>
  if (a.kind === 'approve' || a.kind === 'cancel') return { kind: a.kind }
  if (a.kind === 'changes') return { kind: 'changes', feedback: str(a.feedback, 'feedback') }
  throw new TypeError('answer kind must be approve, changes or cancel')
}

// The plan itself is checked by the service (parsePlan, then validatePlan), which never trusts its shape.
function planAnswer(v: unknown): PlanAnswer {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('answer must be an object')
  const a = v as Record<string, unknown>
  if (a.kind === 'cancel') return { kind: 'cancel' }
  if (a.kind === 'replan') return { kind: 'replan', feedback: str(a.feedback, 'feedback') }
  if (a.kind === 'approve') {
    if (typeof a.plan !== 'object' || a.plan === null) throw new TypeError('plan must be an object')
    return { kind: 'approve', plan: a.plan as AutopilotPlan }
  }
  throw new TypeError('answer kind must be approve, replan or cancel')
}

/** The autopilot:* RPC methods (docs/architecture/autopilot.md). */
export function createAutopilotHandlers(d: AutopilotHandlerDeps): AreaHandlers {
  return {
    'autopilot:list': () => d.autopilot.list(),
    // `text` is the composer's whole line, /autopilot included; the service parses it.
    'autopilot:start': (chatId, text) => d.autopilot.start(str(chatId, 'chatId'), str(text, 'text')),
    'autopilot:answerSpec': (id, a) => d.autopilot.answerSpec(str(id, 'id'), answer(a)),
    'autopilot:answerPlan': (id, a) => d.autopilot.answerPlan(str(id, 'id'), planAnswer(a)),
    'autopilot:control': (id, action) => {
      if (action !== 'pause' && action !== 'resume' && action !== 'cancel' && action !== 'start')
        throw new TypeError('action must be pause, resume, cancel or start')
      return d.autopilot.control(str(id, 'id'), action)
    },
    'autopilot:dismissReport': (id) => d.autopilot.dismissReport(str(id, 'id')),
    'autopilot:readSpec': (id) => d.autopilot.readSpec(str(id, 'id')),
    'autopilot:saveSpec': (id, text) => d.autopilot.saveSpec(str(id, 'id'), str(text, 'text'))
  }
}
