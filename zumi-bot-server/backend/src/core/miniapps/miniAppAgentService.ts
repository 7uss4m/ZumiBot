import type { MiniAppDataChanged } from '@zumibot/shared/miniApps'
import type { ChatStore } from '../store/chatStore'
import type { MiniAppStore } from './miniAppStore'

export interface MiniAppAgentServiceDeps {
  apps: Pick<MiniAppStore, 'list' | 'get' | 'update' | 'getData' | 'setData'>
  chats: Pick<ChatStore, 'get' | 'list'>
  miniAppsChanged(): void
  miniAppDataChanged(e: MiniAppDataChanged): void
}

export interface MiniAppAgentCaller {
  chatId: string
  agent: string
  probe?: boolean
}

/**
 * Backend operations for the `zumibot_miniapps` MCP tools and creator ownership checks.
 * Agent tool calls are audited with their exact real decision by the turn's `AuditTap` (no duplicate record written here).
 */
export class MiniAppAgentService {
  constructor(private readonly d: MiniAppAgentServiceDeps) {}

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
      data
    })
  }

  async agentSetData(_caller: MiniAppAgentCaller, id: string, json: unknown): Promise<string> {
    const feed = await this.d.apps.setData(id, json)
    const updatedAt = feed ? feed.updatedAt : null
    this.d.miniAppDataChanged({ id, updatedAt })
    return JSON.stringify({ ok: true, id, updatedAt })
  }

  async agentUpdate(_caller: MiniAppAgentCaller, id: string, code: string, title?: string): Promise<string> {
    const updated = await this.d.apps.update(id, {
      code,
      ...(title !== undefined ? { title } : {})
    })
    if (!updated) throw new Error('Mini-app not found')
    this.d.miniAppsChanged()
    return JSON.stringify({ ok: true, id: updated.id, title: updated.title, updatedAt: updated.updatedAt })
  }
}
