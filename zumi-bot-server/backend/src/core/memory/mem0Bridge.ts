import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { mem0McpServer, resolveUserId, type Mem0BridgeConfig } from './mem0Tools'

/** The stdio bridge, for engines and contained runs that start one; Claude runs get mem0Tools.ts over HTTP (mem0Http.ts). */
async function main(): Promise<void> {
  const cfg: Mem0BridgeConfig = {
    baseUrl: (process.env['ZUMIBOT_MEMORY_URL'] ?? 'http://127.0.0.1:8888').trim(),
    token: (process.env['ZUMIBOT_MEMORY_TOKEN'] ?? '').trim(),
    cfClientId: (process.env['ZUMIBOT_MEMORY_CF_CLIENT_ID'] ?? '').trim(),
    cfClientSecret: (process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET'] ?? '').trim(),
    userId: resolveUserId(process.env['ZUMIBOT_MEMORY_USER_ID']),
    defaultAgent: (process.env['ZUMIBOT_AGENT_NAME'] ?? '').trim(),
    defaultIncludeShared: process.env['ZUMIBOT_MEMORY_INCLUDE_SHARED'] !== '0'
  }
  delete process.env['ZUMIBOT_MEMORY_TOKEN']
  delete process.env['ZUMIBOT_MEMORY_CF_CLIENT_SECRET']
  delete process.env['ELECTRON_RUN_AS_NODE']

  const server = mem0McpServer(cfg)
  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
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
  process.stderr.write('Mem0 MCP server unavailable\n')
  process.exitCode = 1
})
