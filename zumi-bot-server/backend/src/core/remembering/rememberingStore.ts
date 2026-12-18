import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_REMEMBERING, type Delivery, type HeldFinding, type RememberingSettings } from '@zumibot/shared/remembering'
import { DAY_MS } from '@zumibot/shared/watches'
import { writeFileAtomic } from '../fsutil'

export type { HeldFinding } from '@zumibot/shared/remembering'

export const REMEMBERING_FILE = 'remembering.json'

const DELIVERY_KEEP_MS = 60 * DAY_MS
const SPEND_WINDOW_MS = 7 * DAY_MS

interface SpendEntry {
  usd: number
  at: number
}

interface StoreState {
  settings: RememberingSettings
  readPoints: Map<string, string>
  deliveries: Delivery[]
  held: HeldFinding[]
  spend: SpendEntry[]
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

const isDelivery = (v: unknown): v is Delivery => isObject(v) && typeof v.chatId === 'string' && v.chatId.length > 0 && isFiniteNum(v.at)

const isHeld = (v: unknown): v is HeldFinding =>
  isObject(v) &&
  typeof v.routineId === 'string' &&
  v.routineId.length > 0 &&
  typeof v.runId === 'string' &&
  v.runId.length > 0 &&
  typeof v.chatId === 'string' &&
  v.chatId.length > 0 &&
  typeof v.body === 'string' &&
  isFiniteNum(v.foundAt)

const isSpend = (v: unknown): v is SpendEntry => isObject(v) && isFiniteNum(v.usd) && v.usd >= 0 && isFiniteNum(v.at)

const emptyState = (): StoreState => ({
  settings: { ...DEFAULT_REMEMBERING },
  readPoints: new Map(),
  deliveries: [],
  held: [],
  spend: []
})

function pruneByAge<T extends { at: number }>(items: T[], maxAgeMs: number, now: number): T[] {
  if (items.length === 0) return items
  const cutoff = now - maxAgeMs
  return items.filter((x) => x.at >= cutoff)
}

/**
 * `remembering.json` (0600, per machine, never synced): Remembered threads settings, per-chat read points,
 * 60-day delivery log, held findings, and rolling probe spend. Memory answers reads; writes queue on one chain.
 */
export class RememberingStore {
  private readonly file: string
  private queue: Promise<unknown> = Promise.resolve()
  private cfg: RememberingSettings = { ...DEFAULT_REMEMBERING }
  private points = new Map<string, string>()
  private deliveryLog: Delivery[] = []
  private heldList: HeldFinding[] = []
  private spendLog: SpendEntry[] = []
  // File failed to read (non-ENOENT) or corrupt file could not be moved aside: refuse writes so it is not clobbered.
  private unread = false

  constructor(
    private readonly dataDir: string,
    private readonly now: () => number = Date.now
  ) {
    this.file = join(dataDir, REMEMBERING_FILE)
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  private apply(state: StoreState): void {
    this.cfg = state.settings
    this.points = state.readPoints
    this.deliveryLog = state.deliveries
    this.heldList = state.held
    this.spendLog = state.spend
  }

  async load(): Promise<void> {
    const loaded = await this.read()
    this.unread = loaded === null
    this.apply(loaded ?? emptyState())
  }

  private async read(): Promise<StoreState | null> {
    let text: string
    try {
      text = await fs.readFile(this.file, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return emptyState()
      console.error(`remembering: ${this.file} could not be read (${code ?? 'error'}), using defaults`)
      return null
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
      if (!isObject(raw) || (raw.v !== undefined && raw.v !== 1)) throw new Error('invalid shape')
    } catch {
      try {
        const moved = `${this.file}.corrupt-${Date.now()}`
        await fs.rename(this.file, moved)
        await fs.chmod(moved, 0o600).catch(() => undefined)
      } catch {
        return null // still in place: must not be overwritten
      }
      console.error(`remembering: ${this.file} is not valid JSON, moved aside`)
      return emptyState()
    }

    const rawSettings = isObject(raw.settings) ? raw.settings : {}
    const settings: RememberingSettings = {
      enabled: typeof rawSettings.enabled === 'boolean' ? rawSettings.enabled : DEFAULT_REMEMBERING.enabled,
      weeklyBudgetUsd:
        isFiniteNum(rawSettings.weeklyBudgetUsd) && rawSettings.weeklyBudgetUsd >= 0
          ? rawSettings.weeklyBudgetUsd
          : DEFAULT_REMEMBERING.weeklyBudgetUsd
    }

    const readPoints = new Map<string, string>()
    if (isObject(raw.readPoints)) {
      for (const [chatId, itemId] of Object.entries(raw.readPoints)) {
        if (chatId && typeof itemId === 'string' && itemId) readPoints.set(chatId, itemId)
      }
    }

    const deliveries = Array.isArray(raw.deliveries) ? raw.deliveries.filter(isDelivery).map((d) => ({ chatId: d.chatId, at: d.at })) : []

    const held = Array.isArray(raw.held)
      ? raw.held.filter(isHeld).map((h) => ({
          routineId: h.routineId,
          runId: h.runId,
          chatId: h.chatId,
          body: h.body,
          foundAt: h.foundAt
        }))
      : []

    const spend = Array.isArray(raw.spend) ? raw.spend.filter(isSpend).map((e) => ({ usd: e.usd, at: e.at })) : []

    return { settings, readPoints, deliveries, held, spend }
  }

  private save(): Promise<void> {
    return this.run(async () => {
      if (this.unread) throw new Error(`${REMEMBERING_FILE} could not be read, so the change was not saved`)
      const now = this.now()
      this.deliveryLog = pruneByAge(this.deliveryLog, DELIVERY_KEEP_MS, now)
      this.spendLog = pruneByAge(this.spendLog, SPEND_WINDOW_MS, now)
      const body =
        JSON.stringify(
          {
            v: 1,
            settings: this.cfg,
            readPoints: Object.fromEntries(this.points),
            deliveries: this.deliveryLog,
            held: this.heldList,
            spend: this.spendLog
          },
          null,
          2
        ) + '\n'
      await fs.mkdir(this.dataDir, { recursive: true })
      await writeFileAtomic(this.file, body, 0o600)
    })
  }

  settings(): RememberingSettings {
    return { ...this.cfg }
  }

  setSettings(s: RememberingSettings): Promise<void> {
    this.cfg = {
      enabled: Boolean(s.enabled),
      weeklyBudgetUsd: isFiniteNum(s.weeklyBudgetUsd) && s.weeklyBudgetUsd >= 0 ? s.weeklyBudgetUsd : DEFAULT_REMEMBERING.weeklyBudgetUsd
    }
    return this.save()
  }

  readPoint(chatId: string): string | null {
    return this.points.get(chatId) ?? null
  }

  setReadPoint(chatId: string, itemId: string): Promise<void> {
    this.points.set(chatId, itemId)
    return this.save()
  }

  /** Many read points in one write (seeding marks every older chat at once). */
  setReadPoints(points: ReadonlyMap<string, string>): Promise<void> {
    for (const [chatId, itemId] of points) this.points.set(chatId, itemId)
    return this.save()
  }

  deliveries(): Delivery[] {
    return this.deliveryLog.map((d) => ({ ...d }))
  }

  addDelivery(d: Delivery): Promise<void> {
    this.deliveryLog = pruneByAge([...this.deliveryLog, { chatId: d.chatId, at: d.at }], DELIVERY_KEEP_MS, this.now())
    return this.save()
  }

  held(): HeldFinding[] {
    return this.heldList.map((h) => ({ ...h }))
  }

  hold(h: HeldFinding): Promise<void> {
    const entry: HeldFinding = {
      routineId: h.routineId,
      runId: h.runId,
      chatId: h.chatId,
      body: h.body,
      foundAt: h.foundAt
    }
    this.heldList = [...this.heldList.filter((x) => x.runId !== h.runId), entry]
    return this.save()
  }

  unhold(runId: string): Promise<void> {
    const next = this.heldList.filter((x) => x.runId !== runId)
    if (next.length === this.heldList.length) return Promise.resolve()
    this.heldList = next
    return this.save()
  }

  clearHeld(): Promise<void> {
    if (this.heldList.length === 0) return Promise.resolve()
    this.heldList = []
    return this.save()
  }

  spend(now: number): number {
    let total = 0
    for (const e of this.spendLog) {
      if (now - e.at < SPEND_WINDOW_MS) total += e.usd
    }
    return total
  }

  addSpend(usd: number, at: number): Promise<void> {
    if (!isFiniteNum(usd) || usd < 0 || !isFiniteNum(at)) return Promise.resolve()
    this.spendLog = pruneByAge([...this.spendLog, { usd, at }], SPEND_WINDOW_MS, this.now())
    return this.save()
  }

  forgetChat(chatId: string): Promise<void> {
    const droppedPoint = this.points.delete(chatId)
    const nextHeld = this.heldList.filter((x) => x.chatId !== chatId)
    const droppedHeld = nextHeld.length !== this.heldList.length
    if (!droppedPoint && !droppedHeld) return Promise.resolve()
    this.heldList = nextHeld
    return this.save()
  }
}
