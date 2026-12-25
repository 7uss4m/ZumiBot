import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { MEMORY_SERVER } from '@zumibot/shared/memory'
import type { MemoryIpcClient } from './memoryIpc'
import { parseMemoryCall, memoryTools } from './memoryTools'

/** The memory tools over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function memoryMcpServer(ipc: Pick<MemoryIpcClient, 'run'>): Server {
  const server = new Server({ name: MEMORY_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: memoryTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseMemoryCall(request.params.name, request.params.arguments ?? {})
      return { content: [{ type: 'text' as const, text: await ipc.run(call) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Memory unavailable' }] }
    }
  })
  return server
}
