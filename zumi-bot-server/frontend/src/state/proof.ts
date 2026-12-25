import { statusOf, type TodoItem } from '@zumibot/shared/todos'
import { proofReasonText, type ProofStep, type PointerEvent, type ProofSkip, type TodoProof } from '@zumibot/shared/proof'

export { activeStep, momentText, pictureStep, proofTime } from '@zumibot/shared/proof'

export interface PointerView {
  x: number
  y: number
  ring: { x: number; y: number; t: number } | null // t: 0 to 1 of its life
}

export type ProofView =
  | { kind: 'off' }
  | { kind: 'offer' }
  | { kind: 'recording' }
  | { kind: 'elsewhere' }
  | { kind: 'none'; text: string }
  | { kind: 'show'; failed: boolean; notes: string[] }

export function proofView(item: TodoItem, o: { host: string; canRecord: boolean }): ProofView {
  const p = item.proof
  if (!p) return { kind: o.canRecord && ['review', 'done'].includes(statusOf(item)) ? 'offer' : 'off' }
  if (p.host !== o.host) return { kind: 'elsewhere' }
  if (p.state === 'recording') return { kind: 'recording' }
  if (!p.kind || p.state === 'none') return { kind: 'none', text: proofReasonText(p) }
  const notes: string[] = []
  if (p.stale) notes.push('From before the latest changes.')
  if (p.filesChanged) notes.push('The agent changed files while recording, so the check ran again.')
  return { kind: 'show', failed: p.state === 'failed' || p.steps.some((s) => s.state === 'failed'), notes }
}

const MOVE_MS = 400
const RING_MS = 450

/**
 * Where to draw the pointer. The page reports only where an action landed, so it rests there and moves straight to the next
 * place in the last moments before it; the ring stays where the click was. Nothing is drawn before the first event.
 */
export function pointerAt(events: PointerEvent[], ms: number): PointerView | null {
  let previous: PointerEvent | undefined
  let click: PointerEvent | undefined
  let next: PointerEvent | undefined
  for (const event of events) {
    if (event.atMs > ms) {
      next = event
      break
    }
    previous = event
    if (event.kind === 'click') click = event
  }
  if (!previous) return null
  const from = next ? Math.max(previous.atMs, next.atMs - MOVE_MS) : 0
  const t = next ? Math.max(0, (ms - from) / (next.atMs - from)) : 0
  return {
    x: previous.x + ((next?.x ?? previous.x) - previous.x) * t,
    y: previous.y + ((next?.y ?? previous.y) - previous.y) * t,
    ring: click && ms - click.atMs < RING_MS ? { x: click.x, y: click.y, t: (ms - click.atMs) / RING_MS } : null
  }
}

/** Picture mode: one stop per filmed step. */
export const pictureStops = (steps: ProofStep[]): number[] => steps.flatMap((s) => (s.atMs === null ? [] : [s.atMs]))

export const skipText: Record<ProofSkip, string> = {
  signIn: 'Not filmed: sign-in',
  limit: 'Not filmed: clip limit',
  secret: 'Not filmed: a secret was on screen'
}

/** Contain the overlay in the picture, excluding the letterbox bars. */
export function pictureBox(width: number, height: number, videoWidth: number, videoHeight: number) {
  const scale = Math.min(width / videoWidth, height / videoHeight)
  const w = videoWidth * scale
  const h = videoHeight * scale
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h }
}
export function seekTime(ms: number, durationMs: number): number {
  return Math.max(0, Math.min(Number.isFinite(ms) ? ms : 0, durationMs))
}
export function sendText(text: string): string | null {
  return text.trim() || null
}

/** The proof's files, on this server's own route (its manifest is fetched, the rest go into the player). */
export function proofUrls(todoId: string, proof: Pick<TodoProof, 'id' | 'kind' | 'steps'>) {
  const base = `/api/proofs/${encodeURIComponent(todoId)}/${encodeURIComponent(proof.id)}`
  return {
    manifest: `${base}/manifest.json`,
    ...(proof.kind === 'pictures'
      ? { pictures: proof.steps.map((_s, i) => `${base}/step-${i + 1}.jpg`) }
      : { src: `${base}/clip.mp4`, poster: `${base}/poster.jpg` })
  }
}

/** The small mark on a board card; null when there is nothing to watch. */
export function proofHint(item: Pick<TodoItem, 'proof'>): string | null {
  const p = item.proof
  if (p?.state === 'recording') return 'Recording proof'
  if (!p?.kind) return null
  return p.stale ? 'Proof from before the latest changes' : p.state === 'failed' ? 'Proof: a step failed' : 'Proof ready'
}
