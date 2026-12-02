import { promises as fs } from 'node:fs'
import {
  DEFAULT_NIGHT_SHIFT,
  SHIFTS_KEPT,
  parseNightShiftSettings,
  type NightShiftSettings,
  type ShiftCard,
  type ShiftRecord
} from '@zumibot/shared/nightShift'
import { writeFileAtomic } from '../fsutil'

export const NIGHT_SHIFT_FILE = 'night-shift.json'

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numOrNull = (v: unknown): number | null => (num(v) ? v : null)

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** A stored card with every field defaulted, or null for something that is not a card (an older or damaged file). */
function toCard(v: unknown): ShiftCard | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  if (typeof o.todoId !== 'string' || !o.todoId) return null
  const pr = o.pr as { state?: unknown; line?: unknown } | undefined
  const prOk = pr && typeof pr === 'object' && (pr.state === 'opened' || pr.state === 'pushed' || pr.state === 'refused')
  return {
    todoId: o.todoId,
    startedAt: num(o.startedAt) ? o.startedAt : 0,
    chatIds: strings(o.chatIds),
    attempts: o.attempts === true,
    ciSends: num(o.ciSends) ? o.ciSends : 0,
    nudged: o.nudged === true,
    messageIds: strings(o.messageIds),
    ...(typeof o.skipped === 'string' ? { skipped: o.skipped } : {}),
    ...(prOk
      ? { pr: { state: pr.state as 'opened' | 'pushed' | 'refused', ...(typeof pr.line === 'string' ? { line: pr.line } : {}) } }
      : {})
  }
}

/** A stored record, or null when it lacks what identifies it. Other fields are defaulted, so an older file still loads. */
function toRecord(v: unknown): ShiftRecord | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || !o.id || !num(o.startedAt) || !num(o.endsAt)) return null
  const { archivedAt: _a, deletedAt: _d, startedBy: _b, ...rest } = o as unknown as ShiftRecord
  return {
    ...rest,
    id: o.id,
    startedAt: o.startedAt,
    endsAt: o.endsAt,
    endedAt: numOrNull(o.endedAt),
    budgetUsd: num(o.budgetUsd) ? o.budgetUsd : DEFAULT_NIGHT_SHIFT.budgetUsd,
    limitUsd: num(o.limitUsd) ? o.limitUsd : num(o.budgetUsd) ? o.budgetUsd : DEFAULT_NIGHT_SHIFT.budgetUsd,
    cards: Array.isArray(o.cards) ? o.cards.map(toCard).filter((c): c is ShiftCard => c !== null) : [],
    capHitAt: numOrNull(o.capHitAt),
    reportAt: numOrNull(o.reportAt),
    summary: o.summary && typeof o.summary === 'object' ? (o.summary as ShiftRecord['summary']) : null,
    costUsd: numOrNull(o.costUsd),
    ...(o.startedBy === 'window' || o.startedBy === 'now' ? { startedBy: o.startedBy } : {}),
    ...(num(o.archivedAt) ? { archivedAt: o.archivedAt } : {}),
    ...(num(o.deletedAt) ? { deletedAt: o.deletedAt } : {})
  }
}

/**
 * `night-shift.json`: this machine's Night Shift switches and the last SHIFTS_KEPT shifts. It stays on its machine (never
 * synced), so only the install that started a shift may open PRs for its cards.
 */
export class NightShiftStore {
  private cfg: NightShiftSettings = { ...DEFAULT_NIGHT_SHIFT }
  private list: ShiftRecord[] = [] // newest first
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    let raw: unknown = null
    try {
      raw = JSON.parse(await fs.readFile(this.file, 'utf8'))
    } catch {
      // Missing or broken: defaults and no shifts. The next write replaces the file.
    }
    const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { settings?: unknown; shifts?: unknown }) : {}
    const parsed = o.settings === undefined ? DEFAULT_NIGHT_SHIFT : parseNightShiftSettings(o.settings)
    this.cfg = typeof parsed === 'string' ? { ...DEFAULT_NIGHT_SHIFT } : parsed
    const shifts = Array.isArray(o.shifts) ? o.shifts.map(toRecord).filter((r): r is ShiftRecord => r !== null) : []
    this.list = this.newest(shifts)
  }

  settings(): NightShiftSettings {
    return this.cfg
  }

  saveSettings(s: NightShiftSettings): Promise<void> {
    this.cfg = s
    return this.save()
  }

  shifts(): readonly ShiftRecord[] {
    return this.list
  }

  /** The shift that has not ended; null between shifts. */
  open(): ShiftRecord | null {
    return this.list.find((r) => r.endedAt === null) ?? null
  }

  get(id: string): ShiftRecord | null {
    return this.list.find((r) => r.id === id) ?? null
  }

  put(r: ShiftRecord): Promise<void> {
    this.list = this.newest([...this.list.filter((x) => x.id !== r.id), r])
    return this.save()
  }

  /** Replaces the record with fn's result. null when the id is unknown (nothing is written). */
  async update(id: string, fn: (r: ShiftRecord) => ShiftRecord): Promise<ShiftRecord | null> {
    const cur = this.get(id)
    if (!cur) return null
    const next = fn(cur)
    await this.put(next)
    return next
  }

  /** Ids of the kept shifts (deleted ones too): the PR fence trusts only shifts this install started. */
  ownIds(): ReadonlySet<string> {
    return new Set(this.list.map((r) => r.id))
  }

  // Stable sort, so equal start times keep their order.
  private newest(rs: ShiftRecord[]): ShiftRecord[] {
    return [...rs].sort((a, b) => b.startedAt - a.startedAt).slice(0, SHIFTS_KEPT)
  }

  // In memory first, written in order: a read never waits for the file.
  private save(): Promise<void> {
    const body = JSON.stringify({ v: 1, settings: this.cfg, shifts: this.list }, null, 2) + '\n'
    const next = this.queue.then(() => writeFileAtomic(this.file, body, 0o600))
    this.queue = next.catch(() => undefined)
    return next
  }
}
