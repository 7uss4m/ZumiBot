import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { ASK_SERVER, ASK_SIDE_NAME } from '@zumibot/shared/agentAsk'
import type { AskIpcClient } from './askIpc'
import { askTools, parseAskCall, parseSideCall } from './askTools'

/** The ask tools over one authenticated IPC client, for the bridge process and the server's HTTP route alike. */
export function askMcpServer(ipc: Pick<AskIpcClient, 'run' | 'side'>): Server {
  const server = new Server({ name: ASK_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: askTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      const { name } = request.params,
        args = request.params.arguments ?? {}
      // The SDK's signal fires when the CLI cancels the call; the IPC passes that on to the asked agent.
      const text =
        name === ASK_SIDE_NAME
          ? await ipc.side(parseSideCall(name, args), extra.signal)
          : await ipc.run(parseAskCall(name, args), extra.signal)
      return { content: [{ type: 'text' as const, text }] }
    } catch (error) {
      // The messages are the service's plain sentences or ours; never an I/O detail (the IPC filters those).
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Agents unavailable' }] }
    }
  })
  return server
}
