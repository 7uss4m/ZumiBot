export interface TurnTimeRecord {
  agent: string
  at: number
  ms: number
  chars: number
  attach: boolean
  tools: string[]
}
export interface TurnEta {
  chatId: string
  agent: string
  startedAt: number
  expectedMs: number | null
  endedAt?: number
}
export const TURN_ETA_MIN_SAMPLES = 5
export const TURN_TIMES_KEEP = 200
export function estimateTurnMs(
  past: readonly TurnTimeRecord[],
  now: { chars: number; attach: boolean; tools: readonly string[] }
): number | null {
  if (past.length < TURN_ETA_MIN_SAMPLES) return null
  const bucket = (chars: number): number => Math.floor(Math.log2(chars + 1))
  let candidates = past.filter((r) => bucket(r.chars) === bucket(now.chars))
  if (candidates.length < TURN_ETA_MIN_SAMPLES) candidates = past.filter((r) => Math.abs(bucket(r.chars) - bucket(now.chars)) <= 1)
  if (candidates.length < TURN_ETA_MIN_SAMPLES) candidates = [...past]
  const attached = candidates.filter((r) => r.attach === now.attach)
  if (attached.length >= TURN_ETA_MIN_SAMPLES) candidates = attached
  const tools = candidates.filter((r) => now.tools.every((t) => r.tools.includes(t)))
  if (tools.length >= TURN_ETA_MIN_SAMPLES) candidates = tools
  const times = candidates.map((r) => r.ms).sort((a, b) => a - b)
  const mid = Math.floor(times.length / 2)
  return times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2
}

export function keepTurnTimes(rows: TurnTimeRecord[]): TurnTimeRecord[] {
  const counts = new Map<string, number>()
  return rows
    .slice()
    .reverse()
    .filter((r) => {
      const n = (counts.get(r.agent) ?? 0) + 1
      counts.set(r.agent, n)
      return n <= TURN_TIMES_KEEP
    })
    .reverse()
}
