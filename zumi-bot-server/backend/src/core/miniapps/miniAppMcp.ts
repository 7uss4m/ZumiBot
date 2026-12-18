import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { MiniAppIpcClient } from './miniAppIpc'
import { isMiniAppWrite, MINIAPP_READONLY_REFUSAL, MINIAPP_SERVER, miniAppReadTools, miniAppTools, parseMiniAppCall } from './miniAppTools'

/**
 * `zumibot_miniapps` over one authenticated IPC client, for the bridge process and the server's HTTP route alike. `readOnly`
 * only trims the list: the IPC refuses a write of a read-only turn by its token either way.
 */
export function miniAppMcpServer(ipc: Pick<MiniAppIpcClient, 'run'>, readOnly: boolean): Server {
  const server = new Server({ name: MINIAPP_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: readOnly ? miniAppReadTools : miniAppTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let progress: ReturnType<typeof setInterval> | undefined
    try {
      const call = parseMiniAppCall(request.params.name, request.params.arguments ?? {})
      if (readOnly && isMiniAppWrite(call)) {
        throw new Error(MINIAPP_READONLY_REFUSAL)
      }
      // A server-side approval card can outlive the MCP client's idle timeout; progress keeps the call alive.
      const progressToken = extra._meta?.progressToken
      if (isMiniAppWrite(call) && progressToken !== undefined) {
        let count = 0
        progress = setInterval(() => {
          void extra
            .sendNotification({
              method: 'notifications/progress',
              params: { progressToken, progress: ++count, message: 'Waiting for mini-app approval' }
            })
            .catch(() => {})
        }, 30000)
        progress.unref()
      }
      return { content: [{ type: 'text' as const, text: await ipc.run(call, extra.signal) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Mini-apps unavailable' }] }
    } finally {
      if (progress) clearInterval(progress)
    }
  })
  return server
}
