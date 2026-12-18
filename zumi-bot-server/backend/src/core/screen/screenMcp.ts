import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { SCREEN_SERVER } from '@zumibot/shared/screen'
import { callSignalOnly, type CallSignal } from '../ipc/bridgeSignal'
import type { ScreenIpcClient } from './screenIpc'
import { parseScreenCall, screenTools, screenToolResult, startScreenProgress } from './screenTools'

/** `zumibot_screen` over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function screenMcpServer(ipc: Pick<ScreenIpcClient, 'look'>, signalOf: CallSignal = callSignalOnly): Server {
  const server = new Server({ name: SCREEN_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: screenTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let reason: string
    try {
      reason = parseScreenCall(request.params.name, request.params.arguments ?? {}).reason
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Invalid screen call' }] }
    }
    let stopProgress: (() => void) | undefined
    try {
      const progressToken = extra._meta?.progressToken
      if (progressToken !== undefined)
        stopProgress = startScreenProgress((params) => extra.sendNotification({ method: 'notifications/progress', params }), progressToken)
      return screenToolResult(await ipc.look(reason, signalOf(extra)))
    } catch {
      return screenToolResult({ ok: false, status: 'unavailable' })
    } finally {
      stopProgress?.()
    }
  })
  return server
}
