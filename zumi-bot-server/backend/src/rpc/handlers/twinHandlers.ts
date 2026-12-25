import { TWIN_ANSWER_MAX, type TwinSettingsPatch } from '@zumibot/shared/twin'
import { parseTwinReport } from '@zumibot/shared/twinReport'
import { bool, str, strMax } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type TwinHandlerDeps = Pick<HandlerDeps, 'twin'>

const patchArg = (v: unknown): TwinSettingsPatch => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('patch must be an object')
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o)) if (k !== 'enabled' && k !== 'threshold' && k !== 'report') throw new TypeError(`unknown key ${k}`)
  const out: TwinSettingsPatch = {}
  if (o.enabled !== undefined) out.enabled = bool(o.enabled, 'enabled')
  if (o.threshold !== undefined) {
    if (typeof o.threshold !== 'number' || !Number.isFinite(o.threshold)) throw new TypeError('threshold must be a number')
    out.threshold = o.threshold
  }
  if (o.report !== undefined) {
    const report = parseTwinReport(o.report)
    if (!report) throw new TypeError('report is not a valid schedule')
    out.report = report
  }
  return out
}

const limitArg = (v: unknown): number => {
  if (v === undefined || v === null) return 50
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 500) throw new TypeError('limit must be 1 to 500')
  return v
}

export function createTwinHandlers(d: TwinHandlerDeps): AreaHandlers {
  return {
    'twin:status': () => d.twin.status(),
    'twin:set': (patch) => d.twin.setSettings(patchArg(patch)),
    'twin:entries': (limit) => d.twin.entries(limitArg(limit)),
    'twin:review': (entryId, verdict, correction) => {
      if (verdict !== 'right' && verdict !== 'wrong') throw new TypeError("verdict must be 'right' or 'wrong'")
      const fix = correction === null || correction === undefined ? null : strMax(correction, 'correction', TWIN_ANSWER_MAX * 4)
      return d.twin.review(str(entryId, 'entryId'), verdict, fix)
    },
    'twin:learn': () => d.twin.learnFromHistory()
  }
}
