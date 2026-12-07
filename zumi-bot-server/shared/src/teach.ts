import { ATTACH_MAX_FILES } from './attachments'

/** Zumi Bot's command a teach-by-showing review sends; the user never types it. */
export const ZUMI_TEACH_COMMAND = 'learn-from-demo'

/** One step is one key frame, sent as one image attachment, so the message's attachment limit is the step limit. */
export const TEACH_MAX_STEPS = ATTACH_MAX_FILES
export const TEACH_MAX_MS = 15 * 60_000
export const TEACH_NAME_MAX = 80
export const TEACH_SAY_MAX = 2000

export type TeachKind = 'skill' | 'workflow' | 'any'
export const TEACH_KINDS: readonly TeachKind[] = ['skill', 'workflow', 'any']

export interface TeachStepText {
  say: string
}

// One line per value: a newline in a name or a narration would read as another step or another argument.
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The frame file name of step n (1-based), padded so the attachments sort in step order. */
export const teachFrameName = (n: number, ext: 'jpg' | 'png' = 'jpg'): string => `Step ${String(n).padStart(2, '0')}.${ext}`

/**
 * The message Zumi Bot gets: the command, the kind and the name on the first line, then one line per step naming its image.
 * A step with nothing said keeps its line, so the step and image numbers always agree.
 */
export function teachText(kind: TeachKind, name: string, steps: readonly TeachStepText[]): string {
  const title = oneLine(name).slice(0, TEACH_NAME_MAX)
  const lines = steps.slice(0, TEACH_MAX_STEPS).map((s, i) => {
    const say = oneLine(s.say).slice(0, TEACH_SAY_MAX)
    return `Step ${i + 1} (${teachFrameName(i + 1)}): ${say === '' ? '(nothing said)' : say}`
  })
  return `/${ZUMI_TEACH_COMMAND} ${kind}${title === '' ? '' : ` ${title}`}\n\n${lines.join('\n')}`
}
