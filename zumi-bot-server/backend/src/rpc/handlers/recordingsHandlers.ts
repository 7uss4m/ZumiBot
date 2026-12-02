import { RECORDING_STEPS_MAX, parseBrowserAction, type BrowserAction } from '@zumibot/shared/browserRecording'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type RecordingsHandlerDeps = Pick<HandlerDeps, 'recordings' | 'recordingsChanged'>

// The review's edits: exactly id, title and steps; every step is rebuilt key by key, so nothing else is kept.
function recordingEdit(v: unknown): { id: string; title: string; steps: BrowserAction[] } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('recording must be an object')
  const o = v as Record<string, unknown>
  for (const k of Object.keys(o))
    if (k !== 'id' && k !== 'title' && k !== 'steps') throw new TypeError(`Unknown recording key "${k.slice(0, 40)}"`)
  if (!Array.isArray(o.steps)) throw new TypeError('steps must be an array')
  if (o.steps.length > RECORDING_STEPS_MAX) throw new TypeError(`A recording holds at most ${RECORDING_STEPS_MAX} steps`)
  let steps: BrowserAction[]
  try {
    steps = o.steps.map(parseBrowserAction)
  } catch {
    throw new TypeError('steps must be browser actions')
  }
  return { id: str(o.id, 'id'), title: str(o.title, 'title'), steps }
}

/** The recordings:* RPC methods: browser recordings and their review. */
export function createRecordingsHandlers(d: RecordingsHandlerDeps): AreaHandlers {
  return {
    'recordings:list': () => d.recordings.list(),
    'recordings:get': (id) => d.recordings.get(str(id, 'id')),
    'recordings:save': async (edit) => {
      const e = recordingEdit(edit)
      const saved = await d.recordings.update(e.id, e.steps, e.title)
      d.recordingsChanged()
      return saved
    },
    'recordings:remove': async (id) => {
      await d.recordings.remove(str(id, 'id'))
      d.recordingsChanged()
    }
  }
}
