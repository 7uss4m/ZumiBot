import { isArchived } from '@zumibot/shared/archive'
import { engineReturnPending } from '@zumibot/shared/engineSwitch'
import { withChatEngine, type Engine } from '@zumibot/shared/engine'
import { buildMiniAppRefreshRoutineInput, type MiniAppRefreshEvery, type PinnedMiniApp } from '@zumibot/shared/miniApps'
import { isGroup, type ChatMeta } from '@zumibot/shared/types'
import type { RoutineEditing } from '../routines/routineEditing'
import type { RoutineRunner } from '../routines/routineRunner'
import type { RoutineStore } from '../routines/routineStore'
import type { ChatStore } from '../store/chatStore'
import type { MiniAppStore } from './miniAppStore'

export interface MiniAppRefreshServiceDeps {
  apps: Pick<MiniAppStore, 'get' | 'update' | 'clearRefresh'>
  chats: Pick<ChatStore, 'get'>
  routineStore: Pick<RoutineStore, 'get'>
  routineEdit: Pick<RoutineEditing, 'save' | 'remove'>
  routineRunner: Pick<RoutineRunner, 'run'>
  defaultTimeZone: () => Promise<string>
  miniAppsChanged(): void
  engineOf?: (agent: string) => Promise<Engine>
}

/** Throws when the app's source chat cannot carry a refresh: gone, archived, read-only, a room, or not on Claude. */
export async function refreshChatProblem(chat: ChatMeta | null, engineOf?: (agent: string) => Promise<Engine>): Promise<void> {
  if (!chat) throw new Error('Source chat not found')
  if (isArchived(chat)) throw new Error('Source chat is archived')
  if (chat.asked) throw new Error('Source chat is read-only')
  if (isGroup(chat)) throw new Error('Refresh requires a single-agent source chat')
  const agentEngine = engineOf ? await engineOf(chat.agentName) : 'claude'
  // Automatic Mini-App refresh runs an unattended probe that must execute tools and `miniapps_set_data` under Claude's
  // selective tool rules (`probePermission` + `allowSettingsArgs` + `vaultGuard`); non-Claude probes run strictly read-only.
  if (withChatEngine(chat, agentEngine) !== 'claude') {
    throw new Error('Automatic refresh requires a Claude agent')
  }
}

/** Manages quiet refresh routines bound to pinned Mini-Apps (`app.refresh`). */
export class MiniAppRefreshService {
  constructor(private readonly d: MiniAppRefreshServiceDeps) {}

  async setRefresh(id: string, every: MiniAppRefreshEvery | null, timeZone?: string, how?: string): Promise<PinnedMiniApp> {
    const app = await this.d.apps.get(id)
    if (!app) throw new Error('Mini-app not found')

    const recipe = how === undefined ? {} : { refreshHow: how }
    if (every === null) {
      if (app.refresh?.routineId) {
        const existingRoutine = await this.d.routineStore.get(app.refresh.routineId)
        if (existingRoutine) {
          try {
            await this.d.routineEdit.remove(app.refresh.routineId)
          } catch (err) {
            console.error('miniapp refresh routine delete failed:', app.id, err instanceof Error ? err.message : 'error')
            throw err
          }
        }
      }
      const updated = await this.d.apps.update(id, { ...recipe, refresh: null })
      if (!updated) throw new Error('Mini-app not found')
      this.d.miniAppsChanged()
      return updated
    }

    if (!app.chatId) throw new Error('Refresh requires a source chat')
    // A paired server's chat (on a hub) is checked there, before that server asks; its routine runs there.
    if (!app.peer) await refreshChatProblem(await this.d.chats.get(app.chatId), this.d.engineOf)

    const tz = timeZone?.trim() || (await this.d.defaultTimeZone().catch(() => 'UTC')) || 'UTC'
    const input = buildMiniAppRefreshRoutineInput({ app: { ...app, ...recipe }, every, timeZone: tz })
    const saved = await this.d.routineEdit.save(input)
    const updated = await this.d.apps.update(id, { ...recipe, refresh: { routineId: saved.id, every } })
    if (!updated) {
      try {
        await this.d.routineEdit.remove(saved.id)
      } catch (err) {
        console.error('miniapp orphan refresh routine cleanup failed:', id, err instanceof Error ? err.message : 'error')
      }
      throw new Error('Mini-app not found')
    }
    this.d.miniAppsChanged()
    return updated
  }

  async refreshNow(id: string): Promise<{ runId: string }> {
    const app = await this.d.apps.get(id)
    if (!app) throw new Error('Mini-app not found')
    if (!app.refresh?.routineId) throw new Error('Refresh schedule is not enabled for this mini-app')
    const routine = await this.d.routineStore.get(app.refresh.routineId)
    if (!routine) {
      await this.d.apps.clearRefresh(id)
      this.d.miniAppsChanged()
      throw new Error('Refresh routine not found')
    }
    const run = await this.d.routineRunner.run(routine, 'manual')
    return { runId: run.id }
  }

  /**
   * Clears dangling `app.refresh` bindings whose bound routine was deleted elsewhere or whose source chat's
   * engine is no longer Claude (deleting the routine first), without bumping `updatedAt`.
   */
  async reconcileList(apps: PinnedMiniApp[]): Promise<PinnedMiniApp[]> {
    const out: PinnedMiniApp[] = []
    let cleanedAny = false
    for (const app of apps) {
      if (!app.refresh?.routineId) {
        out.push(app)
        continue
      }
      const routine = await this.d.routineStore.get(app.refresh.routineId)
      if (routine) {
        let unsupportedEngine = false
        if (app.chatId) {
          const chat = await this.d.chats.get(app.chatId)
          if (chat && !isGroup(chat)) {
            const agentEngine = this.d.engineOf ? await this.d.engineOf(chat.agentName) : 'claude'
            const onClaude = withChatEngine(chat, agentEngine) === 'claude'
            // A known return time: the refresh waits and comes back with Claude. No `at` stays where the chat moved, so the refresh goes.
            if (!onClaude && !engineReturnPending(chat)) unsupportedEngine = true
          }
        }
        if (!unsupportedEngine) {
          out.push(app)
          continue
        }
        try {
          await this.d.routineEdit.remove(app.refresh.routineId)
        } catch (err) {
          console.error('miniapp refresh routine delete failed:', app.id, err instanceof Error ? err.message : 'error')
          out.push(app)
          continue
        }
      }
      cleanedAny = true
      const cleaned = await this.d.apps.clearRefresh(app.id)
      if (cleaned) {
        out.push(cleaned)
      } else {
        const copy = { ...app }
        delete copy.refresh
        out.push(copy)
      }
    }
    if (cleanedAny) this.d.miniAppsChanged()
    return out
  }

  async cleanupForRemovedApp(app: PinnedMiniApp): Promise<void> {
    if (!app.refresh?.routineId) return
    const existingRoutine = await this.d.routineStore.get(app.refresh.routineId)
    if (!existingRoutine) return
    try {
      await this.d.routineEdit.remove(app.refresh.routineId)
    } catch (err) {
      console.error('miniapp refresh routine cleanup failed:', app.id, err instanceof Error ? err.message : 'error')
      throw err
    }
  }
}
