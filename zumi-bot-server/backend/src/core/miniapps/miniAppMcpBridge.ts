import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { MiniAppIpcClient } from './miniAppIpc'
import { MINIAPP_READONLY_REFUSAL, MINIAPP_SERVER, miniAppReadTools, miniAppTools, parseMiniAppCall } from './miniAppTools'

/** Child stdio MCP server for `zumibot_miniapps`; holds one turn capability and proxies calls over line IPC. */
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
  const server = new Server({ name: MINIAPP_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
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
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: readOnly ? miniAppReadTools : miniAppTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseMiniAppCall(request.params.name, request.params.arguments ?? {})
      if (readOnly && (call.op === 'miniapps_set_data' || call.op === 'miniapps_update')) {
        throw new Error(MINIAPP_READONLY_REFUSAL)
      }
      return { content: [{ type: 'text' as const, text: await ipc.run(call) }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Mini-apps unavailable' }] }
    }
  })
  await server.connect(new StdioServerTransport())
}

void main().catch(() => {
  process.stderr.write('Mini-apps unavailable\n')
  process.exitCode = 1
})
