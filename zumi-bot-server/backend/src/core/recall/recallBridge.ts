import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { RecallIpcClient } from './recallIpc'
import { recallMcpServer } from './recallMcp'

/**
 * The stdio bridge, for engines and contained runs that start one. It holds one capability and can name no chat or agent of its own.
 * Claude runs get the same tools from the server over HTTP (core/ipc/bridgeHttp.ts).
 */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_RECALL_CAPABILITY,
    path = process.env.ZUMIBOT_RECALL_IPC
  // Keep the capability and Electron child mode out of any descendants.
  delete process.env.ZUMIBOT_RECALL_CAPABILITY
  delete process.env.ZUMIBOT_RECALL_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Recall unavailable')
  const ipc = await RecallIpcClient.connect(path, token)
  const server = recallMcpServer(ipc)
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
  process.stderr.write('Recall unavailable\n')
  process.exitCode = 1
})
