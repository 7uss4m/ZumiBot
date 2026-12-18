import { randomUUID } from 'node:crypto'
import { ChannelStore } from '../core/channels/channelStore'
import { ChannelTokens } from '../core/channels/channelTokens'
import { ConnectorStore } from '../core/connectors/connectorStore'
import { VaultApprovals } from '../core/vault/vaultApprovals'
import { serveVaultIpc } from '../core/vault/vaultIpc'
import { vaultEnvOf } from '../core/vault/vaultEnv'
import { VaultStore } from '../core/vault/vaultStore'
import type { WiringContext } from './context'

/**
 * The Vault (docs/architecture/vault.md), and the stores whose secrets or switches load beside it: channel bot tokens
 * (sealed under the vault key, scrubbed like any vault value) and the connectors' switches.
 */
export async function wireVault(
  ctx: Pick<WiringContext, 'config' | 'dataDir'>,
  // Late: the paired-servers store (peer tokens) is built after the vault, which scrubs them like any other secret.
  needs: { peerSecrets(): string[] }
) {
  const { dataDir } = ctx
  // Before any service: a status of keyMissing/keyMismatch is a state to show, not a failure, so load never throws.
  const vault = new VaultStore({ dataDir, keyFile: ctx.config.vaultKeyFile })
  await vault.load()
  // Channel bot tokens: sealed under the vault key in their own per-machine file, scrubbed like any vault value.
  const channelStore = new ChannelStore(dataDir)
  const channelTokens = new ChannelTokens(dataDir, vault)
  await channelTokens.load()
  vault.setExtraSecrets(() => [...channelTokens.all(), ...needs.peerSecrets()])
  const connectorStore = new ConnectorStore(dataDir)
  await connectorStore.load()
  return { vault, channelStore, channelTokens, connectorStore }
}

/** A card's first use on a site waits on a chat card; the browser manager's fill call asks through this. */
export function wireVaultApprovals(ctx: Pick<WiringContext, 'now' | 'undo'>) {
  const vaultApprovals = new VaultApprovals({ now: () => ctx.now(), newId: () => randomUUID() })
  ctx.undo.push('vaultApprovals', () => vaultApprovals.close())
  return { vaultApprovals }
}

/** An agent's API key values, keyed by value: text that arrives over a bridge is scrubbed with the owner agent's grants. */
export function scrubOfVault(vault: Pick<VaultStore, 'grantedTo'>) {
  return (agent: string): ReadonlyMap<string, string> => vaultEnvOf(vault.grantedTo(agent)).scrub
}

/** The agents' vault tools reach the vault through this socket; ChatService hands out a capability per turn. */
export async function wireVaultIpc(ctx: Pick<WiringContext, 'undo' | 'bridgeHttp'>, needs: { vault: Pick<VaultStore, 'agentItems'> }) {
  const vaultIpc = await serveVaultIpc({ items: (agent) => needs.vault.agentItems(agent), http: ctx.bridgeHttp })
  ctx.undo.push('vaultIpc', () => vaultIpc.close())
  return { vaultIpc }
}
