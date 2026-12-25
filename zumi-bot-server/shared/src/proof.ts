export const PROOF = {
  fps: 25,
  before: 500,
  after: 1200,
  steps: 8,
  title: 80,
  note: 300,
  maxMs: 90_000,
  maxBytes: 25 * 1024 * 1024,
  turnMs: 600_000
} as const
/** What the user writes with a moment: a card message, with room for the moment put in front of it. */
export const PROOF_TEXT_MAX = 19_000
export type ProofState = 'recording' | 'ready' | 'failed' | 'none'
export type ProofReason =
  | 'noUi'
  | 'appNotStarted'
  | 'noBrowser'
  | 'browserBusy'
  | 'vault'
  | 'approval'
  | 'stopped'
  | 'timeLimit'
  | 'restarted'
  | 'noTools'
  | 'other'
export type ProofStepState = 'done' | 'failed' | 'notReached'
export type ProofSkip = 'signIn' | 'limit' | 'secret'
export interface ProofStep {
  title: string
  state: ProofStepState
  note?: string
  atMs: number | null
  skip?: ProofSkip
}
export interface TodoProof {
  id: string
  at: number
  chatId: string
  host: string // the machine that holds the files
  state: ProofState
  kind: 'clip' | 'pictures' | null
  durationMs: number
  steps: ProofStep[]
  reason?: ProofReason
  said?: string // said: the agent's own words, scrubbed
  stale?: true
  filesChanged?: true
}
export type PointerKind = 'move' | 'click' | 'type'
export interface PointerEvent {
  atMs: number
  x: number
  y: number
  kind: PointerKind
} // x, y: 0 to 1 of the page
export interface ProofManifest {
  v: 1
  width: number
  height: number
  durationMs: number
  pointer: PointerEvent[]
  skips: { atMs: number; why: ProofSkip }[]
}

/** The last filmed step begun by `ms`; null before the first. */
export function activeStep(steps: ProofStep[], ms: number): number | null {
  let active: number | null = null
  steps.forEach((step, i) => {
    if (step.atMs !== null && step.atMs <= ms && (active === null || step.atMs >= steps[active].atMs!)) active = i
  })
  return active
}

/** Picture mode: the step whose picture shows at `ms`; before the first one, the first that has a picture. */
export function pictureStep(steps: ProofStep[], ms: number): number {
  return (
    activeStep(steps, ms) ??
    Math.max(
      0,
      steps.findIndex((s) => s.atMs !== null)
    )
  )
}

export function proofTime(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** "0:12, step 2 (Add filter)": the moment a card is sent back from. */
export function momentText(steps: ProofStep[], ms: number): string {
  const step = activeStep(steps, ms)
  return `${proofTime(ms)}${step === null ? '' : `, step ${step + 1} (${steps[step].title})`}`
}

/** Keeps action windows open until their post-action tail ends. */
export class ProofTimeline {
  private actions = new Map<string, { start: number; end?: number }>()
  begin(id: string, at: number): void {
    this.actions.set(id, { start: at })
  }
  end(id: string, at: number): void {
    const action = this.actions.get(id)
    if (action) action.end = at
  }
  kept(tick: number, now: number): boolean | null {
    for (const action of this.actions.values())
      if (tick >= action.start - PROOF.before && (action.end === undefined || tick <= action.end + PROOF.after)) return true
    return now < tick + PROOF.before ? null : false
  }
}

/** Maps kept wall ticks to the encoded clip timeline. */
export class ProofClock {
  private ticks: number[] = []
  wrote(tick: number): void {
    this.ticks.push(tick)
  }
  clipMs(at: number): number | null {
    let lo = 0
    let hi = this.ticks.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (this.ticks[mid] < at) lo = mid + 1
      else hi = mid
    }
    return lo === this.ticks.length ? null : (lo * 1000) / PROOF.fps
  }
  durationMs(): number {
    return (this.ticks.length * 1000) / PROOF.fps
  }
}

const REASONS: Record<Exclude<ProofReason, 'other'>, string> = {
  noUi: 'This change has no screen to show.',
  appNotStarted: 'The app did not start.',
  noBrowser: 'This server has no browser to film with.',
  browserBusy: "The agent's browser was in use.",
  vault: 'The Vault could not be read, so nothing was filmed.',
  approval: 'Nobody approved starting the app.',
  stopped: 'The recording was stopped.',
  timeLimit: 'The recording took longer than 10 minutes.',
  restarted: 'The server restarted during the recording.',
  noTools: "This agent's engine cannot record."
}
export function proofReasonText(p: Pick<TodoProof, 'reason' | 'said'>): string {
  return p.reason && p.reason !== 'other' ? REASONS[p.reason] : p.said?.trim() || 'The agent gave no reason.'
}
