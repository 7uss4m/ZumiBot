import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { AgentStore } from '../core/agents/agentStore'
import { ApprovalStore } from '../core/store/approvalStore'
import { ChatStore } from '../core/store/chatStore'
import { SettingsStore } from '../core/store/settingsStore'
import { SidebarStore } from '../core/store/sidebarStore'
import { LaunchTrust } from '../core/acp/launchTrust'
import { trashPath } from '../core/trash'
import type { WiringContext } from './context'

/** The agents folder and the chat store: nearly every service reads one or both. */
export function wireStores(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home'>) {
  const agents = new AgentStore(ctx.config.agentsDir, (p) => trashPath(p, ctx.home, () => new Date()), undefined, ZUMI_BOT_NAME)
  const chats = new ChatStore(ctx.dataDir)
  return { agents, chats }
}

/** Settings, the sidebar's layout, remembered approvals and confirmed agent launches, each loaded before any service reads it. */
export async function wireSettings(ctx: Pick<WiringContext, 'dataDir'>) {
  const settings = new SettingsStore(ctx.dataDir)
  const sidebar = new SidebarStore(ctx.dataDir)
  const approvals = new ApprovalStore(ctx.dataDir)
  await approvals.load()
  // The ACP launches confirmed in Agent Studio on this machine; a file it cannot read trusts nothing (load never throws).
  const launchTrust = new LaunchTrust(ctx.dataDir)
  await launchTrust.load()
  return { settings, sidebar, approvals, launchTrust }
}
