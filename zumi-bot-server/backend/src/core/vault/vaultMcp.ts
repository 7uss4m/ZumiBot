import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { VaultIpcClient } from './vaultIpc'
import { parseVaultCall, vaultTools } from './vaultTools'

/** `zumibot_vault` over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function vaultMcpServer(ipc: Pick<VaultIpcClient, 'run'>): Server {
  const server = new Server({ name: 'zumibot_vault', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: vaultTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseVaultCall(request.params.name, request.params.arguments ?? {})
      return { content: [{ type: 'text' as const, text: await ipc.run(call) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Vault unavailable' }] }
    }
  })
  return server
}
