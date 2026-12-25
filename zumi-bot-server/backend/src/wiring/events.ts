import type { SectionList, SidebarLayout } from '@zumibot/shared/sidebarLayout'
import type { VoiceStatus } from '@zumibot/shared/voice'
import type { VaultStore } from '../core/vault/vaultStore'
import type { WiringContext } from './context'

/** The small change events several areas send to every tab: the sidebar, voice, the vault and an agent's approvals. */
export function wireAppEvents(ctx: Pick<WiringContext, 'broadcast'>, needs: { vault: Pick<VaultStore, 'onChange'> }) {
  const sidebarChanged = (layout: SidebarLayout): void => ctx.broadcast({ event: 'sidebar:changed', payload: layout })
  const sectionsChanged = (list: SectionList, layout: SidebarLayout): void =>
    ctx.broadcast({ event: 'sections:changed', payload: { list, layout } })
  const voiceChanged = (payload: VoiceStatus): void => ctx.broadcast({ event: 'voice:changed', payload })
  needs.vault.onChange(() => ctx.broadcast({ event: 'vault:changed', payload: null }))
  const approvalsChanged = (agent: string): void => ctx.broadcast({ event: 'approvals:changed', payload: { agent } })
  return { sidebarChanged, sectionsChanged, voiceChanged, approvalsChanged }
}
