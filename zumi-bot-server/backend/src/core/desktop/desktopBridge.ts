import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { DESKTOP_SERVER, HOST_DESKTOP_SERVER, type DesktopCommand } from '@zumibot/shared/desktop'
import { BoundedStdioTransport } from '../ipc/stdioTransport'
import { DesktopIpcClient, SURFACE_ENV } from './desktopIpc'
import { desktopToolsFor, desktopToolCommand, desktopToolResult } from './desktopTools'

const DESKTOP_ACTION_OPS = new Set<DesktopCommand['op']>(['click', 'drag', 'scroll', 'move', 'type', 'key', 'launch', 'focus'])

/** Only this child entry imports the SDK. Discovery never starts a desktop. */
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
  const server = new Server(
    { name: surface === 'host' ? HOST_DESKTOP_SERVER : DESKTOP_SERVER, version: '1.0.0' },
    { capabilities: { tools: {} } }
  )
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
    'Desktop transport closed'
  )
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: desktopToolsFor(surface) }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let progress: ReturnType<typeof setInterval> | undefined
    try {
      const command = desktopToolCommand(request.params.name, request.params.arguments ?? {}, surface)
      const progressToken = extra._meta?.progressToken
      // A user wait, an action waiting on a server-side approval card, or on the user's screen a wait for another agent to finish,
      // can outlive the client's idle timeout; progress keeps it alive without exposing the reason.
      if ((command.op === 'requestUserAction' || surface === 'host' || DESKTOP_ACTION_OPS.has(command.op)) && progressToken !== undefined) {
        let count = 0
        progress = setInterval(() => {
          void extra
            .sendNotification({
              method: 'notifications/progress',
              params: {
                progressToken,
                progress: ++count,
                message: command.op === 'requestUserAction' ? 'Waiting for desktop user action' : 'Waiting for the desktop'
              }
            })
            .catch(() => {})
        }, 30000)
        progress.unref()
      }
      return desktopToolResult(await ipc.run(command, AbortSignal.any([lifetime.signal, extra.signal, transport.signal(extra.requestId)])))
    } catch {
      return desktopToolResult({ ok: false, code: 'unavailable', message: 'Desktop request is invalid, cancelled, or unavailable' })
    } finally {
      if (progress) clearInterval(progress)
    }
  })
  await server.connect(transport)
}
void main().catch(() => {
  process.stderr.write('Desktop unavailable\n')
  process.exitCode = 1
})
