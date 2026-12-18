import { COACH_PENDING_MAX, COACH_TARGETS, type CoachApplyItem, type CoachTarget } from '@zumibot/shared/coach'
import { str, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type CoachHandlerDeps = Pick<HandlerDeps, 'coach' | 'coachChanged'>

function coachTarget(v: unknown): CoachTarget {
  if (typeof v !== 'string' || !(COACH_TARGETS as readonly string[]).includes(v)) throw new TypeError('target must be a coach target')
  return v as CoachTarget
}

function applyItems(v: unknown): CoachApplyItem[] {
  if (!Array.isArray(v)) throw new TypeError('items must be an array')
  if (v.length > COACH_PENDING_MAX) throw new TypeError(`items must have at most ${COACH_PENDING_MAX} entries`)
  return v.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError(`items[${i}] must be an object`)
    const o = item as Record<string, unknown>
    return {
      id: str(o.id, `items[${i}].id`),
      target: coachTarget(o.target),
      rule: str(o.rule, `items[${i}].rule`),
      hash: str(o.hash, `items[${i}].hash`)
    }
  })
}

/** The coach:* RPC methods: the Agent Coach's suggestions. */
export function createCoachHandlers(d: CoachHandlerDeps): AreaHandlers {
  return {
    'coach:list': () => d.coach.list(),
    'coach:apply': async (id, target, rule, hash) => {
      await d.coach.apply(str(id, 'id'), coachTarget(target), str(rule, 'rule'), str(hash, 'hash'))
      d.coachChanged()
    },
    'coach:applyMany': async (items) => {
      const res = await d.coach.applyMany(applyItems(items))
      if (res.applied.length > 0) d.coachChanged()
      return res
    },
    'coach:dismiss': async (id) => {
      await d.coach.dismiss(str(id, 'id'))
      d.coachChanged()
    },
    'coach:dismissMany': async (ids) => {
      const list = strings(ids, 'ids')
      if (list.length > COACH_PENDING_MAX) throw new TypeError(`ids must have at most ${COACH_PENDING_MAX} entries`)
      const res = await d.coach.dismissMany(list)
      if (res.dismissed > 0) d.coachChanged()
      return res
    },
    'coach:undo': async (id) => {
      await d.coach.undo(str(id, 'id'))
      d.coachChanged()
    },
    'coach:reviewWeek': () => d.coach.reviewWeek(),
    'coach:weekDownCount': () => d.coach.weekDownCount()
  }
}
