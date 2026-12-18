import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { DESKTOP_SERVER, HOST_DESKTOP_SERVER, type DesktopCommand } from '@zumibot/shared/desktop'
import { callSignalOnly, type CallSignal } from '../ipc/bridgeSignal'
import type { DesktopIpcClient } from './desktopIpc'
import { desktopToolsFor, desktopToolCommand, desktopToolResult } from './desktopTools'

const DESKTOP_ACTION_OPS = new Set<DesktopCommand['op']>(['click', 'drag', 'scroll', 'move', 'type', 'key', 'launch', 'focus'])

/** One desktop surface's tools over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function desktopMcpServer(
  ipc: Pick<DesktopIpcClient, 'run'>,
  surface: 'own' | 'host',
  signalOf: CallSignal = callSignalOnly
): Server {
  const server = new Server(
    { name: surface === 'host' ? HOST_DESKTOP_SERVER : DESKTOP_SERVER, version: '1.0.0' },
    { capabilities: { tools: {} } }
  )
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
      return desktopToolResult(await ipc.run(command, signalOf(extra)))
    } catch {
      return desktopToolResult({ ok: false, code: 'unavailable', message: 'Desktop request is invalid, cancelled, or unavailable' })
    } finally {
      if (progress) clearInterval(progress)
    }
  })
  return server
}
