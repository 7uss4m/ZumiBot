import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { ProcessIpcClient } from './processIpc'
import { parseProcessCall, processTools } from './processTools'

/** `zumibot_processes` over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function processMcpServer(ipc: Pick<ProcessIpcClient, 'run'>): Server {
  const server = new Server({ name: 'zumibot_processes', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: processTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let progress: ReturnType<typeof setInterval> | undefined
    try {
      const call = parseProcessCall(request.params.name, request.params.arguments ?? {})
      const progressToken = extra._meta?.progressToken
      // A start waits on an approval card, which can outlive the client's idle timeout; progress keeps the call alive.
      if (call.op === 'start' && progressToken !== undefined) {
        let count = 0
        progress = setInterval(() => {
          void extra
            .sendNotification({
              method: 'notifications/progress',
              params: { progressToken, progress: ++count, message: 'Waiting for process approval' }
            })
            .catch(() => {})
        }, 30000)
        progress.unref()
      }
      return { content: [{ type: 'text' as const, text: await ipc.run(call, extra.signal) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Processes unavailable' }] }
    } finally {
      if (progress) clearInterval(progress)
    }
  })
  return server
}
