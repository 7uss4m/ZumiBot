import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { BrowserIpcClient } from './browserIpc'
import { browserMcpServer } from './browserMcp'

/**
 * The stdio bridge, for engines and contained runs that start one; Claude runs get browserMcp.ts over HTTP (bridgeHttp.ts).
 * Discovery never requests a browser.
 */
async function main(): Promise<void> {
  const proof = process.env.ZUMIBOT_BROWSER_PROOF === '1'
  delete process.env.ZUMIBOT_BROWSER_PROOF
  const token = process.env.ZUMIBOT_BROWSER_CAPABILITY,
    path = process.env.ZUMIBOT_BROWSER_IPC
  // Keep capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_BROWSER_CAPABILITY
  delete process.env.ZUMIBOT_BROWSER_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Browser unavailable')
  const ipc = await BrowserIpcClient.connect(path, token)
  const lifetime = new AbortController()
  // A call also ends with the bridge (lifetime) and when its reply cannot be written (the transport's signal).
  const server = browserMcpServer(ipc, (extra) => AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)]), proof)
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
      // Node's special stdout can retain a blocked native write after destroy.
      // IPC is already closed and send promises rejected; bound fatal child exit too.
      setTimeout(() => process.exit(1), 100).unref()
    },
    'Browser transport closed'
  )
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Browser unavailable\n')
  process.exitCode = 1
})
