import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { TAB_SERVER, tabFailureText } from '@zumibot/shared/webTab'
import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { TabIpcClient, UNAVAILABLE } from './tabIpc'
import { tabToolCommand, tabTools, type TabAnswer } from './tabTools'

/** Only this child entry imports the SDK. It holds one capability and can name no chat of its own. */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_TAB_CAPABILITY,
    path = process.env.ZUMIBOT_TAB_IPC
  // Keep the capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_TAB_CAPABILITY
  delete process.env.ZUMIBOT_TAB_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Tab access unavailable')
  const ipc = await TabIpcClient.connect(path, token)
  const server = new Server({ name: TAB_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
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
    'Tab transport closed'
  )
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tabTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const reply = (answer: TabAnswer) => ({
      ...(answer.ok ? {} : { isError: true }),
      content: [{ type: 'text' as const, text: answer.text }]
    })
    const command = tabToolCommand(request.params.name, request.params.arguments ?? {})
    if (!command) return reply({ ok: false, text: tabFailureText('invalid') })
    // The first call waits for the user's click, longer than the client's idle timeout.
    const progressToken = extra._meta?.progressToken
    let progress = 0
    const timer =
      progressToken === undefined
        ? undefined
        : setInterval(() => {
            const params = { progressToken, progress: ++progress, message: 'Waiting for the tab' }
            void extra.sendNotification({ method: 'notifications/progress', params }).catch(() => {})
          }, 30000)
    timer?.unref()
    try {
      return reply(await ipc.run(command, AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)])))
    } catch {
      return reply(UNAVAILABLE)
    } finally {
      clearInterval(timer)
    }
  })
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Tab access unavailable\n')
  process.exitCode = 1
})
