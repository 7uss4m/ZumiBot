import { estimateTurnMs, keepTurnTimes, type TurnEta, type TurnTimeRecord } from '@zumibot/shared/turnEta'
import { turnKey } from '@zumibot/shared/missionControl'
import { type TurnTimesStore } from './turnTimesStore'
export interface TurnTimesDeps {
  store: Pick<TurnTimesStore, 'load' | 'append' | 'renameAgent'>
  emit(e: TurnEta): void
  now(): number
}
interface Entry {
  eta: TurnEta
  chars: number
  attach: boolean
  tools: string[]
}
// The time-left hint (docs/architecture/turn-eta.md): running turns in memory, finished ones as history in turn-times.jsonl.
export class TurnTimes {
  private history: TurnTimeRecord[] = []
  private loading?: Promise<void>
  // A turn renamed mid-run: ChatService still ends it under the name it started with.
  private aliases = new Map<string, Entry>()
  private entries = new Map<string, Entry>()
  constructor(private readonly d: TurnTimesDeps) {}
  private load(): Promise<void> {
    return (this.loading ??= this.d.store
      .load()
      .then((rows) => {
        this.history = keepTurnTimes([...rows, ...this.history])
        for (const e of this.entries.values()) this.update(e)
      })
      .catch((err) => console.error('loading turn times failed:', err)))
  }
  private update(e: Entry): void {
    e.eta.expectedMs = estimateTurnMs(
      this.history.filter((r) => r.agent === e.eta.agent),
      e
    )
    this.d.emit({ ...e.eta })
  }
  start(chatId: string, agent: string, f: { chars: number; attach: boolean }): void {
    const e: Entry = { eta: { chatId, agent, startedAt: this.d.now(), expectedMs: null }, ...f, tools: [] }
    this.entries.set(turnKey(chatId, agent), e)
    this.update(e)
    void this.load()
  }
  tool(chatId: string, agent: string, name: string): void {
    const e = this.entries.get(turnKey(chatId, agent)) ?? this.aliases.get(turnKey(chatId, agent))
    if (!e || e.tools.includes(name)) return
    e.tools.push(name)
    this.update(e)
  }
  end(chatId: string, agent: string, r: { ok: boolean; stopped: boolean }): void {
    const key = turnKey(chatId, agent),
      e = this.entries.get(key) ?? this.aliases.get(key)
    if (!e) return
    this.entries.delete(turnKey(chatId, e.eta.agent))
    for (const [alias, entry] of this.aliases) if (entry === e) this.aliases.delete(alias)
    const endedAt = this.d.now()
    this.d.emit({ ...e.eta, endedAt })
    if (r.ok && !r.stopped) {
      const record = {
        agent: e.eta.agent,
        at: endedAt,
        ms: endedAt - e.eta.startedAt,
        chars: e.chars,
        attach: e.attach,
        tools: [...e.tools].sort()
      }
      this.history = keepTurnTimes([...this.history, record])
      try {
        void this.d.store.append(record).catch((err) => console.error('saving turn time failed:', err))
      } catch (err) {
        console.error('saving turn time failed:', err)
      }
    }
  }
  list(): TurnEta[] {
    return [...this.entries.values()].map((e) => ({ ...e.eta }))
  }
  forget(chatId: string): void {
    for (const [key, e] of this.aliases) if (e.eta.chatId === chatId) this.aliases.delete(key)
    for (const [key, e] of this.entries) if (e.eta.chatId === chatId) this.entries.delete(key)
  }
  async renameAgent(from: string, to: string): Promise<void> {
    for (const [key, e] of this.entries)
      if (e.eta.agent === from) {
        this.d.emit({ ...e.eta, endedAt: this.d.now() })
        this.aliases.set(key, e)
        this.entries.delete(key)
        e.eta.agent = to
        this.entries.set(turnKey(e.eta.chatId, to), e)
        this.update(e)
      }
    await this.load()
    this.history = this.history.map((r) => (r.agent === from ? { ...r, agent: to } : r))
    for (const e of this.entries.values()) if (e.eta.agent === to) this.update(e)
    await this.d.store.renameAgent(from, to)
  }
}
