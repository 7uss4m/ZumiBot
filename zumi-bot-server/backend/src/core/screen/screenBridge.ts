import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { ScreenIpcClient } from './screenIpc'
import { screenMcpServer } from './screenMcp'

/**
 * The stdio bridge, for engines and contained runs that start one. It holds one capability and can name no chat of its own.
 * Claude runs get screenMcp.ts over HTTP (core/ipc/bridgeHttp.ts).
 */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_SCREEN_CAPABILITY,
    path = process.env.ZUMIBOT_SCREEN_IPC
  // Keep the capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_SCREEN_CAPABILITY
  delete process.env.ZUMIBOT_SCREEN_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Screen sharing unavailable')
  const ipc = await ScreenIpcClient.connect(path, token)
  const lifetime = new AbortController()
  // The SDK's signal fires when the CLI cancels the call; the IPC passes that on so the card is withdrawn. The bridge's end
  // (lifetime) and a reply that cannot be written (the transport's signal) end it too.
  const server = screenMcpServer(ipc, (extra) => AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)]))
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
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Screen sharing unavailable\n')
  process.exitCode = 1
})
