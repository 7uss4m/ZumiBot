import {
  addMiniAppTouch,
  emptyMiniAppTouch,
  miniAppTouchEmpty,
  type MiniAppDataChanged,
  type MiniAppFormat,
  type MiniAppRefreshEvery,
  type MiniAppTouch,
  type MiniAppTouchKind
} from '@zumibot/shared/miniApps'
import type { ChatStore } from '../store/chatStore'
import type { MiniAppRefreshService } from './miniAppRefresh'
import type { MiniAppStore } from './miniAppStore'

export interface MiniAppAgentServiceDeps {
  apps: Pick<MiniAppStore, 'list' | 'get' | 'update' | 'getData' | 'setData' | 'pin' | 'remove'>
  chats: Pick<ChatStore, 'get' | 'list'>
  miniAppsChanged(): void
  miniAppDataChanged(e: MiniAppDataChanged): void
}

export interface MiniAppAgentCaller {
  chatId: string
  agent: string
  probe?: boolean
  turn?: string // a chat's main turn: its changes are kept for the line under its reply; absent in side runs and probes
}

// A turn's record is taken when it ends; this only bounds what a turn that never ended could leave behind.
const TOUCHES_MAX = 200

/**
 * Backend operations for the `zumibot_miniapps` MCP tools and creator ownership checks.
 * Agent tool calls are audited with their exact real decision by the turn's `AuditTap` (no duplicate record written here).
 */
export class MiniAppAgentService {
  // Wired after routines exist (`wireMiniApps`), long after this service: the tools start before ChatService.
  private refresh: Pick<MiniAppRefreshService, 'setRefresh'> | null = null
  private readonly touches = new Map<string, MiniAppTouch>()

  constructor(private readonly d: MiniAppAgentServiceDeps) {}

  attachRefresh(refresh: Pick<MiniAppRefreshService, 'setRefresh'>): void {
    this.refresh = refresh
  }

  /** What the turn did to the apps, or null if nothing; the record is dropped, so a turn reads it once, when it ends. */
  takeTouch(turn: string): MiniAppTouch | null {
    const t = this.touches.get(turn)
    this.touches.delete(turn)
    return t && !miniAppTouchEmpty(t) ? t : null
  }

  private note(caller: MiniAppAgentCaller, kind: MiniAppTouchKind, app: { id: string; title: string }, every?: MiniAppRefreshEvery | null) {
    if (caller.turn === undefined) return
    let t = this.touches.get(caller.turn)
    if (!t) {
      if (this.touches.size >= TOUCHES_MAX) this.touches.delete(this.touches.keys().next().value!)
      this.touches.set(caller.turn, (t = emptyMiniAppTouch()))
    }
    addMiniAppTouch(t, kind, { id: app.id, title: app.title }, every)
  }

  /**
   * Returns the pinned Mini-App ids owned by `(chatId, agent)`:
   * - Apps with `createdBy`: owned only when both `createdBy.chatId === chatId` and `createdBy.agent === agent`.
   * - Legacy apps without `createdBy`: owned only for a matching single-agent chat (`!chat.group && chat.agentName === agent`);
   *   legacy room apps are never auto-owned.
   */
  async ownedAppIds(chatId: string, agent: string): Promise<Set<string>> {
    const apps = await this.d.apps.list()
    const owned = new Set<string>()
    let chatChecked = false
    let singleOwner: string | null = null
    for (const app of apps) {
      if (app.createdBy) {
        if (app.createdBy.chatId === chatId && app.createdBy.agent === agent) owned.add(app.id)
        continue
      }
      if (app.chatId !== chatId) continue
      if (!chatChecked) {
        chatChecked = true
        const chat = await this.d.chats.get(chatId)
        singleOwner = chat && !chat.group ? chat.agentName : null
      }
      if (singleOwner === agent) owned.add(app.id)
    }
    return owned
  }

  async agentList(): Promise<string> {
    const apps = await this.d.apps.list()
    const rows = await Promise.all(
      apps.map(async (app) => {
        const feed = await this.d.apps.getData(app.id)
        return {
          id: app.id,
          title: app.title,
          format: app.format,
          chat: app.chatId,
          updatedAt: app.updatedAt,
          dataUpdatedAt: feed ? feed.updatedAt : null
        }
      })
    )
    return JSON.stringify(rows)
  }

  async agentGet(id: string): Promise<string> {
    const app = await this.d.apps.get(id)
    if (!app) throw new Error('Mini-app not found')
    const data = await this.d.apps.getData(id)
    // User `state` is intentionally omitted: agents see code and the agent-owned data feed only.
    return JSON.stringify({
      id: app.id,
      title: app.title,
      format: app.format,
      code: app.code,
      data,
      // null = nobody saw it fail since the code last changed (or it was never opened).
      lastError: app.lastError ?? null,
      refresh: app.refresh ? { every: app.refresh.every } : null,
      refreshHow: app.refreshHow ?? null
    })
  }

  async agentSetData(caller: MiniAppAgentCaller, id: string, json: unknown): Promise<string> {
    const feed = await this.d.apps.setData(id, json)
    const updatedAt = feed ? feed.updatedAt : null
    this.d.miniAppDataChanged({ id, updatedAt })
    if (caller.turn !== undefined) {
      const app = await this.d.apps.get(id).catch(() => null)
      if (app) this.note(caller, 'data', app)
    }
    return JSON.stringify({ ok: true, id, updatedAt })
  }

  /** Pins a new app owned by the caller (so its later `set_data` calls need no card), with its first feed if given. */
  async agentCreate(
    caller: MiniAppAgentCaller,
    o: { title: string; format: MiniAppFormat; code: string; data?: unknown }
  ): Promise<string> {
    const chat = await this.d.chats.get(caller.chatId)
    if (!chat) throw new Error('Chat not found')
    const app = await this.d.apps.pin({
      title: o.title,
      format: o.format,
      code: o.code,
      chatId: chat.id,
      messageId: null,
      cwd: chat.cwd,
      createdBy: { chatId: chat.id, agent: caller.agent }
    })
    let dataUpdatedAt: number | null = null
    if (o.data !== undefined) {
      try {
        dataUpdatedAt = (await this.d.apps.setData(app.id, o.data))?.updatedAt ?? null
      } catch (err) {
        // A feed that is too big would leave an app with nothing to show: undo the pin and say why.
        await this.d.apps.remove(app.id).catch(() => false)
        throw err
      }
    }
    this.d.miniAppsChanged()
    if (dataUpdatedAt !== null) this.d.miniAppDataChanged({ id: app.id, updatedAt: dataUpdatedAt })
    this.note(caller, 'created', app)
    return JSON.stringify({ ok: true, id: app.id, title: app.title, dataUpdatedAt, shownIn: 'Apps' })
  }

  /** Saves the refresh recipe and turns the schedule on or off; only for an app this chat and agent made. */
  async agentSetRefresh(caller: MiniAppAgentCaller, id: string, every: MiniAppRefreshEvery | null, how?: string): Promise<string> {
    if (!this.refresh) throw new Error('Automatic refresh is not available')
    if (!(await this.ownedAppIds(caller.chatId, caller.agent)).has(id)) {
      throw new Error('Only the chat and agent that made this app can schedule its refresh')
    }
    if (how !== undefined) {
      const saved = await this.d.apps.update(id, { refreshHow: how })
      if (!saved) throw new Error('Mini-app not found')
    }
    const app = await this.refresh.setRefresh(id, every)
    this.note(caller, 'refresh', app, app.refresh?.every ?? null)
    return JSON.stringify({ ok: true, id: app.id, every: app.refresh?.every ?? null, refreshHow: app.refreshHow ?? null })
  }

  async agentUpdate(caller: MiniAppAgentCaller, id: string, code: string, title?: string): Promise<string> {
    const updated = await this.d.apps.update(id, {
      code,
      ...(title !== undefined ? { title } : {})
    })
    if (!updated) throw new Error('Mini-app not found')
    this.d.miniAppsChanged()
    this.note(caller, 'edited', updated)
    return JSON.stringify({ ok: true, id: updated.id, title: updated.title, updatedAt: updated.updatedAt })
  }
}
