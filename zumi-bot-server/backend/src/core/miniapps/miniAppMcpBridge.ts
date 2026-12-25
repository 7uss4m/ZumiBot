import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { MiniAppIpcClient } from './miniAppIpc'
import { miniAppMcpServer } from './miniAppMcp'

/**
 * Child stdio MCP server for `zumibot_miniapps`; holds one turn capability and proxies calls over line IPC. For engines and
 * contained runs that start one; Claude runs get miniAppMcp.ts over HTTP (bridgeHttp.ts).
 */
async function main(): Promise<void> {
  const token = process.env.ZUMIBOT_MINIAPPS_CAPABILITY
  const path = process.env.ZUMIBOT_MINIAPPS_IPC
  const readOnly = process.env.ZUMIBOT_MINIAPPS_READONLY === '1'
  delete process.env.ZUMIBOT_MINIAPPS_CAPABILITY
  delete process.env.ZUMIBOT_MINIAPPS_IPC
  delete process.env.ZUMIBOT_MINIAPPS_READONLY
  delete process.env.ELECTRON_RUN_AS_NODE
  if (!token || !path) throw new Error('Mini-apps unavailable')
  const ipc = await MiniAppIpcClient.connect(path, token)
  const server = miniAppMcpServer(ipc, readOnly)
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
  process.stderr.write('Mini-apps unavailable\n')
  process.exitCode = 1
})
