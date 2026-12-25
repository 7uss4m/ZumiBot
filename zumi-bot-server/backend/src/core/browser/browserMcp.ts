import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { callSignalOnly, type CallSignal } from '../ipc/bridgeSignal'
import type { BrowserIpcClient } from './browserIpc'
import { proofTools, browserTools, browserToolCommand, browserToolResult } from './browserTools'

/** `zumibot_browser` over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function browserMcpServer(ipc: Pick<BrowserIpcClient, 'run'>, signalOf: CallSignal = callSignalOnly, proof = false): Server {
  const server = new Server({ name: 'zumibot_browser', version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: proof ? [...browserTools, ...proofTools] : browserTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    let progress: ReturnType<typeof setInterval> | undefined
    try {
      const command = browserToolCommand(request.params.name, request.params.arguments ?? {})
      // Proof tools (proof-reel.md) work only in a proof turn's bridge.
      if (command.op.startsWith('proof') && !proof)
        return browserToolResult({ ok: false, code: 'proof_off', message: 'Proof tools work only during a proof turn' })
      const progressToken = extra._meta?.progressToken
      if (command.op === 'requestUserAction' && progressToken !== undefined) {
        let count = 0
        progress = setInterval(() => {
          void extra
            .sendNotification({
              method: 'notifications/progress',
              params: { progressToken, progress: ++count, message: 'Waiting for browser user action' }
            })
            .catch(() => {})
        }, 30000)
        progress.unref()
      }
      return browserToolResult(await ipc.run(command, signalOf(extra)))
    } catch {
      return browserToolResult({ ok: false, code: 'unavailable', message: 'Browser request is invalid, cancelled, or unavailable' })
    } finally {
      if (progress) clearInterval(progress)
    }
  })
  return server
}
