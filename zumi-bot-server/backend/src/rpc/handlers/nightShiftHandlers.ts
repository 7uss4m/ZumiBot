import { parseNightShiftSettings } from '@zumibot/shared/nightShift'
import { todoId } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type NightShiftHandlerDeps = Pick<HandlerDeps, 'nightShift'>

/** The nightShift:* RPC methods: Night Shift settings, runs and reports. */
export function createNightShiftHandlers(d: NightShiftHandlerDeps): AreaHandlers {
  const needNight = (): NonNullable<HandlerDeps['nightShift']> => {
    if (!d.nightShift) throw new Error('Night Shift is off')
    return d.nightShift
  }
  return {
    'nightShift:get': () => needNight().view(),
    'nightShift:save': (s) => {
      const parsed = parseNightShiftSettings(s)
      if (typeof parsed === 'string') throw new Error(parsed)
      return needNight().save(parsed)
    },
    'nightShift:startNow': async () => void (await needNight().startNow()),
    'nightShift:stop': () => needNight().stopShift(),
    'nightShift:allowMore': () => needNight().allowMore(),
    'nightShift:retry': (id) => needNight().retry(todoId(id))
  }
}
