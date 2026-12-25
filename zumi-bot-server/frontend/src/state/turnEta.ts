export function formatTimeLeft(expectedMs: number | null, elapsedMs: number): string | null {
  if (expectedMs === null) return null
  const left = expectedMs - elapsedMs
  if (left <= 0) return 'longer than usual'
  if (left < 60_000) return '<1 min left'
  if (left < 3_600_000) return `~${Math.ceil(left / 60_000)} min left`
  return `~${Math.ceil(left / 3_600_000)} h left`
}
