import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { AskIpcClient } from './askIpc'
import { askMcpServer } from './askMcp'

/**
 * The stdio bridge, for engines and contained runs that start one. It holds one capability and can name no chat of its own.
 * Claude runs get the same tools from the server over HTTP (core/ipc/bridgeHttp.ts).
 */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_ASKS_CAPABILITY,
    path = process.env.ZUMIBOT_ASKS_IPC
  // Keep the capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_ASKS_CAPABILITY
  delete process.env.ZUMIBOT_ASKS_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Agents unavailable')
  const ipc = await AskIpcClient.connect(path, token)
  const server = askMcpServer(ipc)
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    ipc.close()
    void server.close()
    process.stdin.pause()
  }
  server.onclose = shutdown
  process.stdin.once('end', shutdown)
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  await server.connect(new StdioServerTransport())
}
void main().catch(() => {
  process.stderr.write('Agents unavailable\n')
  process.exitCode = 1
})
