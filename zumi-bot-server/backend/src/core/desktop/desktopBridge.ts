import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { DesktopIpcClient, SURFACE_ENV } from './desktopIpc'
import { desktopMcpServer } from './desktopMcp'

/**
 * The stdio bridge, for engines and contained runs that start one; Claude runs get desktopMcp.ts over HTTP (bridgeHttp.ts).
 * Discovery never starts a desktop.
 */
async function main(): Promise<void> {
  // One entry for both surfaces: "My computer" (the user's screen) is told by a fixed env value, never by the agent.
  const surface = process.env.ZUMIBOT_DESKTOP_SURFACE === 'host' ? 'host' : 'own'
  const names = SURFACE_ENV[surface]
  const token = process.env[names.capability],
    path = process.env[names.ipc]
  // Keep capability and Electron child mode out of any descendants.
  for (const n of [
    ...Object.values(SURFACE_ENV.own),
    ...Object.values(SURFACE_ENV.host),
    'ZUMIBOT_DESKTOP_SURFACE',
    'ELECTRON_RUN_AS_NODE'
  ])
    delete process.env[n]
  if (!token || !path) throw new Error('Desktop unavailable')
  const ipc = await DesktopIpcClient.connect(path, token)
  const lifetime = new AbortController()
  // A call also ends with the bridge (lifetime) and when its reply cannot be written (the transport's signal).
  const server = desktopMcpServer(ipc, surface, (extra) =>
    AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)])
  )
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
    'Desktop transport closed'
  )
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Desktop unavailable\n')
  process.exitCode = 1
})
