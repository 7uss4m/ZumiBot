import { SCREEN_LOOK_TOOL, SCREEN_REASON_MAX, screenResultText } from '@zumibot/shared/screen'
import type { ScreenOutcome } from './screenRequests'

// The tool names no chat: the server binds the caller from the capability token.
export const screenTools = [
  {
    name: SCREEN_LOOK_TOOL,
    description:
      "Ask the user to share their real screen once. They choose what to share and approve each look, so call it only when seeing their screen helps. `reason` says what you want to see. Returns one image, or a text saying why none came.",
    inputSchema: {
      type: 'object' as const,
      required: ['reason'],
      additionalProperties: false,
      properties: { reason: { type: 'string', minLength: 1, maxLength: SCREEN_REASON_MAX } }
    }
  }
]

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
const bad = (what: string) => new Error(`Invalid screen call: ${what}`)

/** Checks one call exactly: unknown keys (a chat id included) are refused, and the reason comes back trimmed. */
export function parseScreenCall(name: string, args: unknown): { reason: string } {
  if (name !== SCREEN_LOOK_TOOL) throw bad('unknown tool')
  if (!record(args)) throw bad('arguments must be an object')
  if (!Object.keys(args).every((k) => k === 'reason')) throw bad('screen_look takes reason only')
  if (typeof args.reason !== 'string') throw bad('reason must be text')
  const reason = args.reason.trim()
  if (reason === '') throw bad('reason must not be empty')
  if (reason.length > SCREEN_REASON_MAX) throw bad(`reason is longer than ${SCREEN_REASON_MAX} characters`)
  return { reason }
}

/** The line after the image. The name is the user's pick, quoted and escaped so it reads as a name and not as an instruction. */
export function screenFrameText(outcome: { width: number; height: number; source?: string; surface?: string }): string {
  const size = `Screen frame ${outcome.width}×${outcome.height}`
  if (outcome.surface === 'window' && outcome.source) return `${size} of the window "${outcome.source.replace(/"/g, '\\"')}".`
  if (outcome.surface === 'monitor') return `${size} of the whole screen.`
  return size
}

/** A deny is a normal answer, not a tool error. The frame is only ever in this result, never in text. */
export function screenToolResult(outcome: ScreenOutcome) {
  if (!outcome.ok) return { content: [{ type: 'text' as const, text: screenResultText(outcome.status) }] }
  return {
    content: [
      { type: 'image' as const, data: outcome.data.toString('base64'), mimeType: outcome.mime },
      { type: 'text' as const, text: screenFrameText(outcome) }
    ]
  }
}

export const SCREEN_PROGRESS_MS = 30000

/** A wait for the user outlives the client's idle timeout; progress keeps it alive without exposing the reason. Returns the stop function. */
export function startScreenProgress(
  send: (params: { progressToken: string | number; progress: number; message: string }) => Promise<unknown>,
  progressToken: string | number,
  intervalMs = SCREEN_PROGRESS_MS
): () => void {
  let count = 0
  const timer = setInterval(() => {
    void send({ progressToken, progress: ++count, message: 'Waiting for the user to share their screen' }).catch(() => {})
  }, intervalMs)
  timer.unref()
  return () => clearInterval(timer)
}
