import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { SCREEN_SERVER } from '@zumibot/shared/screen'
import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { ScreenIpcClient } from './screenIpc'
import { parseScreenCall, screenTools, screenToolResult, startScreenProgress } from './screenTools'

/** Only this child entry imports the SDK. It holds one capability and can name no chat of its own. */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_SCREEN_CAPABILITY,
    path = process.env.ZUMIBOT_SCREEN_IPC
  // Keep the capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_SCREEN_CAPABILITY
  delete process.env.ZUMIBOT_SCREEN_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Screen sharing unavailable')
  const ipc = await ScreenIpcClient.connect(path, token)
  const server = new Server({ name: SCREEN_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  const lifetime = new AbortController()
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    lifetime.abort()
    ipc.close()
    void server.close()
    process.stdin.pause()
  }
  const transport = new BoundedStdioTransport(
    process.stdout,
    () => {
      if (shuttingDown) return
      process.exitCode = 1
      shutdown()
      // Node's special stdout can retain a blocked native write after destroy; bound fatal child exit too.
      setTimeout(() => process.exit(1), 100).unref()
    },
    'Screen transport closed'
  )
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: screenTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let reason: string
    try {
      reason = parseScreenCall(request.params.name, request.params.arguments ?? {}).reason
    } catch (error) {
      // Our own sentences (too long, unknown key), so the agent can correct the call.
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Invalid screen call' }] }
    }
    let stopProgress: (() => void) | undefined
    try {
      const progressToken = extra._meta?.progressToken
      if (progressToken !== undefined)
        stopProgress = startScreenProgress((params) => extra.sendNotification({ method: 'notifications/progress', params }), progressToken)
      // The SDK's signal fires when the CLI cancels the call; the IPC passes that on so the card is withdrawn.
      return screenToolResult(await ipc.look(reason, AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)])))
    } catch {
      return screenToolResult({ ok: false, status: 'unavailable' })
    } finally {
      stopProgress?.()
    }
  })
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Screen sharing unavailable\n')
  process.exitCode = 1
})
