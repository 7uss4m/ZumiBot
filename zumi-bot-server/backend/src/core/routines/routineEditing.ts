import { randomUUID } from 'node:crypto'
import { routineDef, type RoutineDef } from '@zumibot/shared/definitionHistory'
import type { Routine, RoutineInput } from '@zumibot/shared/routines'
import { isGroup, type ChatMeta } from '@zumibot/shared/types'
import type { CapEngines } from '../caps/capEngines'
import type { HistoryStore } from '../history/historyStore'
import { keepHistory, logHistoryError } from '../history/keepHistory'
import { isEmbedChat } from '../embeds/embedChats'
import { nextFor } from '../nextFor'
import type { SaveSource } from '../workflows/workflowEditing'
import type { RoutineStore } from './routineStore'

export const NOT_FOUND = 'Routine not found'
export const EMBED_TARGET = "A website visitor's chat can't be a routine's target"

export interface RoutineEditingDeps {
  store: RoutineStore
  scheduler: { rearm(): Promise<void> }
  /** Tells every tab the routines changed. */
  changed(): void
  newSecret(): string
  now?: () => number
  /** Every save keeps the definition it saved (absent in tests that do not look at history). */
  history?: HistoryStore<RoutineDef>
  /** Refuses a spend cap that can't hold for the agents the routine runs (absent in tests that do not look at caps). */
  capEngines?: Pick<CapEngines, 'routine'>
  /** To tell a room from a single chat (absent in tests that do not save quiet routines into rooms). */
  chats?: { get(id: string): Promise<ChatMeta | null> }
}

/** The save and remove behind `routines:save` and `routines:remove`, shared with Zumi Bot's tools. */
export function routineEditing(d: RoutineEditingDeps) {
  const { store } = d
  const clock = d.now ?? Date.now
  return {
    /** webhookWithoutSample: a webhook with no test call yet saves with sample null (the caller's hook waits for one). */
    async save(input: RoutineInput, o: { webhookWithoutSample?: true } & SaveSource = {}): Promise<Routine> {
      // First: a cap that can't hold is refused, never saved and ignored.
      const uncapped = await d.capEngines?.routine(input)
      if (uncapped) throw new Error(uncapped)
      const now = clock()
      let trigger = input.trigger
      if (trigger.kind === 'webhook') {
        const latest = input.id ? (await store.hook(input.id))?.latest : null
        if (!latest && !o.webhookWithoutSample) throw new Error('Webhook needs a test call before saving')
        trigger = { kind: 'webhook', sample: latest ?? null, ...(trigger.condition ? { condition: trigger.condition } : {}) }
      }
      const endsAt = input.endsAt ?? undefined
      const id = input.id ?? randomUUID()
      const before = await store.get(id)
      // A past end is refused when it is new or the routine goes on: renaming an ended, switched-off watch still saves.
      if (endsAt !== undefined && endsAt <= now && (input.enabled || endsAt !== before?.endsAt)) throw new Error('The end date has passed')
      // A watch belongs to one chat and its agent: aimed anywhere else, it is an ordinary routine again.
      const keepWatch = before?.watch !== undefined && input.target.kind === 'chat' && input.target.chatId === before.watch.chatId
      if (input.target.kind === 'chat') {
        const chat = await d.chats?.get(input.target.chatId)
        // A website visitor's chat is read-only to the owner's automations (the runner refuses it at every run); refused here so it never saves.
        if (isEmbedChat(chat)) throw new Error(EMBED_TARGET)
        // A quiet check in a room runs as the watch's agent; with none named it could only fail at every run.
        if (input.quiet && !keepWatch && chat && isGroup(chat)) throw new Error('A quiet routine in a room needs an agent')
      }
      const fields = {
        name: input.name,
        enabled: input.enabled,
        timeZone: input.timeZone,
        trigger,
        target: input.target,
        prompt: input.prompt,
        ...(input.command ? { command: input.command } : {}),
        limitPolicy: input.limitPolicy,
        missedPolicy: input.missedPolicy,
        sessionPolicy: input.sessionPolicy,
        ...(input.spendCap !== undefined ? { spendCap: input.spendCap } : {}),
        // A flag on a new chat or room has nothing to stay quiet in.
        ...(input.quiet && input.target.kind === 'chat' ? { quiet: true as const } : {}),
        ...(endsAt !== undefined ? { endsAt } : {}),
        updatedAt: now
      }
      let saved: Routine | null
      if (before) {
        // Atomic with the scheduler: it may be advancing nextRunAt right now.
        // The old command, cap, quiet flag and end go: a save without them clears them. `watch` stays while the target does
        // (the input never carries it).
        saved = await store.update(id, ({ command: _dropped, spendCap: _cap, quiet: _quiet, endsAt: oldEnds, watch: oldWatch, ...old }) => {
          const moved =
            old.enabled !== input.enabled ||
            old.timeZone !== input.timeZone ||
            JSON.stringify(old.trigger) !== JSON.stringify(trigger) ||
            oldEnds !== endsAt
          return {
            ...old,
            ...(keepWatch && oldWatch ? { watch: oldWatch } : {}),
            ...fields,
            nextRunAt: moved ? nextFor(trigger, input.enabled, input.timeZone, now, endsAt) : old.nextRunAt
          }
        })
        if (!saved) throw new Error(NOT_FOUND)
      } else {
        saved = { id, ...fields, nextRunAt: nextFor(trigger, input.enabled, input.timeZone, now, endsAt), createdAt: now }
        await store.put(saved)
      }
      // After the write: the save has landed, so a history failure is logged and never fails it.
      await keepHistory(d.history, id, before && { def: routineDef(before), at: before.updatedAt }, routineDef(saved), o)
      // Only once the routine exists, so a stale-draft sweep cannot drop the hook in between.
      if (trigger.kind === 'webhook' && o.webhookWithoutSample) await store.ensureHook(id, d.newSecret, now)
      await store.clearDraft(id) // after the routine exists: a stale-draft sweep skips hooks that have an owner
      await d.scheduler.rearm()
      d.changed()
      return saved
    },
    async remove(id: string): Promise<void> {
      await store.remove(id)
      await d.history?.remove(id).catch(logHistoryError)
      await d.scheduler.rearm()
      d.changed()
    }
  }
}

export type RoutineEditing = ReturnType<typeof routineEditing>
