import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { RECALL_SERVER } from '@zumibot/shared/recall'
import type { RecallIpcClient } from './recallIpc'
import { parseRecallCall, recallTools } from './recallTools'

/** Hive recall over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function recallMcpServer(ipc: Pick<RecallIpcClient, 'run'>): Server {
  const server = new Server({ name: RECALL_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: recallTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseRecallCall(request.params.name, request.params.arguments ?? {})
      return { content: [{ type: 'text' as const, text: await ipc.run(call) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Recall unavailable' }] }
    }
  })
  return server
}
