import { COACH_TARGETS, type CoachTarget } from '@zumibot/shared/coach'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type CoachHandlerDeps = Pick<HandlerDeps, 'coach' | 'coachChanged'>

function coachTarget(v: unknown): CoachTarget {
  if (typeof v !== 'string' || !(COACH_TARGETS as readonly string[]).includes(v)) throw new TypeError('target must be a coach target')
  return v as CoachTarget
}

/** The coach:* RPC methods: the Agent Coach's suggestions. */
export function createCoachHandlers(d: CoachHandlerDeps): AreaHandlers {
  return {
    'coach:list': () => d.coach.list(),
    'coach:apply': async (id, target, rule, hash) => {
      await d.coach.apply(str(id, 'id'), coachTarget(target), str(rule, 'rule'), str(hash, 'hash'))
      d.coachChanged()
    },
    'coach:dismiss': async (id) => {
      await d.coach.dismiss(str(id, 'id'))
      d.coachChanged()
    },
    'coach:undo': async (id) => {
      await d.coach.undo(str(id, 'id'))
      d.coachChanged()
    }
  }
}
