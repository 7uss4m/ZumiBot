import { wholeSessionCost, type CostRecord, type UsageRecord } from '@zumibot/shared/usageReport'
export function replyCosts(records: readonly UsageRecord[], chatId: string, agent: string, first: number, last: number): CostRecord[] {
  return records.filter(
    (r): r is CostRecord =>
      r.kind === 'cost' &&
      r.chatId === chatId &&
      r.agent === agent &&
      r.window !== null &&
      !wholeSessionCost(r) &&
      r.window[1] >= first &&
      r.window[0] <= last
  )
}

export function replyCostTotal(costs: readonly CostRecord[]): number | null {
  const priced = costs.flatMap((c) => Object.values(c.models).flatMap((m) => (m.costUsd === null ? [] : [m.costUsd])))
  return priced.length ? priced.reduce((a, b) => a + b, 0) : null
}
