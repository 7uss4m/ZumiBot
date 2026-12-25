import { randomUUID } from 'node:crypto'
import { copyTitle } from '@zumibot/shared/copyTitle'
import { parseRoutineInput } from '../../core/routines/routineInput'
import { NOT_FOUND, routineEditing } from '../../core/routines/routineEditing'
import { routineChanges, routineDef, summarizeVersions } from '@zumibot/shared/definitionHistory'
import { nextFor } from '../../core/nextFor'
import { ROUTINE_NAME_MAX } from '@zumibot/shared/routines'
import { REMEMBER_OFF_ERROR } from '@zumibot/shared/remembering'
import { bool, saveMeta, str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'
import { newSecret, VERSION_NOT_FOUND } from './context'

export type RoutinesHandlerDeps = Pick<
  HandlerDeps,
  | 'hookUrl'
  | 'listSections'
  | 'remembering'
  | 'routineEditing'
  | 'routineHistory'
  | 'routineStore'
  | 'routinesChanged'
  | 'runner'
  | 'scheduler'
>

/** The routines:* RPC methods: routines, their runs, hooks and saved versions. */
export function createRoutinesHandlers(d: RoutinesHandlerDeps, ctx: Pick<HandlerContext, 'capEngineCheck'>): AreaHandlers {
  const { routineStore, runner } = d
  const { capEngineCheck } = ctx
  const routineEdit =
    d.routineEditing ??
    routineEditing({
      store: routineStore,
      scheduler: { rearm: () => d.scheduler.rearm() },
      changed: () => d.routinesChanged(),
      newSecret,
      history: d.routineHistory,
      capEngines: capEngineCheck
    })
  return {
    'routines:list': () => routineStore.snapshot(),
    'routines:save': (raw, meta) => routineEdit.save(parseRoutineInput(raw), saveMeta(meta)),
    'routines:remove': (id) => routineEdit.remove(str(id, 'id')),
    'routines:history': async (id) => {
      const rid = str(id, 'id')
      const current = await routineStore.get(rid)
      if (!current) throw new Error(NOT_FOUND)
      return summarizeVersions(d.routineHistory ? await d.routineHistory.list(rid) : [], routineDef(current), routineChanges)
    },
    'routines:version': async (id, versionId) => {
      const rid = str(id, 'id')
      if (!(await routineStore.get(rid))) throw new Error(NOT_FOUND)
      const v = d.routineHistory ? await d.routineHistory.get(rid, str(versionId, 'versionId')) : null
      if (!v) throw new Error(VERSION_NOT_FOUND)
      return v.def
    },
    'routines:duplicate': async (id) => {
      const sourceId = str(id, 'id')
      const source = await routineStore.get(sourceId)
      if (!source) throw new Error(NOT_FOUND)
      const copyId = randomUUID()
      const now = Date.now()
      // Never the source's URL or secret: the copy gets a hook of its own, holding the source's latest call (or the
      // saved sample, which a webhook routine always has), so its {{body.…}} fields and Run now work as they did and
      // it can be saved again. A draft until the copy exists, as for a save.
      const latest = source.trigger.kind === 'webhook' ? ((await routineStore.hook(sourceId))?.latest ?? source.trigger.sample) : null
      if (latest) await routineStore.putHook({ id: copyId, secret: newSecret(), latest, draftAt: now })
      // Read fresh from the file, so nothing is shared with the source. Runs are not copied.
      const copy = await routineStore.copy(sourceId, ({ watch: _watch, endsAt, ...r }, all) => ({
        ...r,
        id: copyId,
        name: copyTitle(
          r.name,
          all.map((x) => x.name),
          ROUTINE_NAME_MAX,
          'Routine'
        ),
        // Off, so a schedule or webhook never fires twice. The copy is no watch, and an end already past is dropped.
        ...(endsAt !== undefined && endsAt > now ? { endsAt } : {}),
        enabled: false,
        nextRunAt: null,
        trigger: r.trigger.kind === 'webhook' ? { ...r.trigger, sample: latest } : r.trigger,
        createdAt: now,
        updatedAt: now
      }))
      if (!copy) {
        if (latest) await routineStore.dropHook(copyId)
        throw new Error(NOT_FOUND)
      }
      if (latest) await routineStore.clearDraft(copyId)
      await d.listSections.copied('routines', sourceId, copyId)
      d.routinesChanged()
      return copy
    },
    'routines:setEnabled': async (id, on) => {
      const rid = str(id, 'id')
      const enabled = bool(on, 'on')
      const now = Date.now()
      const saved = await routineStore.update(rid, (old) => {
        if (old.enabled === enabled) return old
        // An ended watch stays off until its end is changed in the editor.
        if (enabled && old.endsAt !== undefined && old.endsAt <= now) throw new Error('The end date has passed')
        // A remembered thread runs only while the switch is on (its probes would spend with nobody told).
        if (enabled && old.watch?.remembered && d.remembering?.enabled() === false) throw new Error(REMEMBER_OFF_ERROR)
        return { ...old, enabled, updatedAt: now, nextRunAt: nextFor(old.trigger, enabled, old.timeZone, now, old.endsAt) }
      })
      if (!saved) throw new Error(NOT_FOUND)
      await d.scheduler.rearm()
      d.routinesChanged()
      return saved
    },
    'routines:runNow': async (id) => {
      const routine = await routineStore.get(str(id, 'id'))
      if (!routine) throw new Error(NOT_FOUND)
      return runner.run(routine, 'manual')
    },
    'routines:draftWebhook': async () => {
      const id = randomUUID()
      const hook = await routineStore.ensureHook(id, newSecret, Date.now())
      return { id, url: d.hookUrl(id), secret: hook.secret }
    },
    // A saved routine's hook goes with the routine; only a hook nobody owns is a draft.
    'routines:dropDraft': async (id) => {
      const hookId = str(id, 'id')
      if (await routineStore.get(hookId)) return
      await routineStore.dropHook(hookId)
    },
    'routines:webhook': async (id) => {
      const rid = str(id, 'id')
      if (!(await routineStore.get(rid)) && !(await routineStore.hook(rid))) throw new Error(NOT_FOUND)
      const hook = await routineStore.ensureHook(rid, newSecret, Date.now())
      return { url: d.hookUrl(rid), secret: hook.secret, latest: hook.latest }
    },
    'routines:newSecret': async (id) => {
      const rid = str(id, 'id')
      if (!(await routineStore.get(rid)) && !(await routineStore.hook(rid))) throw new Error(NOT_FOUND)
      await routineStore.ensureHook(rid, newSecret, Date.now())
      const secret = newSecret()
      if (!(await routineStore.rotateSecret(rid, secret))) throw new Error(NOT_FOUND)
      return secret
    }
  }
}
