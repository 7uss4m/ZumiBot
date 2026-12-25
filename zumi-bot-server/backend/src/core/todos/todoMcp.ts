import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { TodoIpcClient } from './todoIpc'
import { parseTodoCall, todoTools } from './todoTools'

/** `zumibot_todos` over one authenticated IPC client: the bridge process's stdio and the server's HTTP route serve the same. */
export function todoMcpServer(ipc: Pick<TodoIpcClient, 'runRich'>): Server {
  const server = new Server({ name: 'zumibot_todos', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: todoTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseTodoCall(request.params.name, request.params.arguments ?? {})
      const res = await ipc.runRich(call)
      return {
        content: [
          { type: 'text' as const, text: res.text },
          ...(res.images ?? []).map((img) => ({ type: 'image' as const, mimeType: img.mimeType, data: img.data }))
        ]
      }
    } catch (error) {
      // The messages are the service's plain sentences or ours; never an I/O detail (the IPC filters those).
      return {
        isError: true,
        content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'To-do list unavailable' }]
      }
    }
  })
  return server
}
