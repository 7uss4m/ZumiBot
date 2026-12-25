import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { AUTOMATIONS_SERVER } from '@zumibot/shared/automations'
import type { AutomationIpcClient } from './automationIpc'
import { automationTools, parseAutomationCall } from './automationTools'

/** Zumi Bot's routine and workflow tools over one authenticated IPC client, for the bridge process and the HTTP route alike. */
export function automationMcpServer(ipc: Pick<AutomationIpcClient, 'run'>): Server {
  const server = new Server({ name: AUTOMATIONS_SERVER, version: '1.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: automationTools }))
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const call = parseAutomationCall(request.params.name, request.params.arguments ?? {})
      return { content: [{ type: 'text' as const, text: await ipc.run(call) }] }
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Routines and workflows unavailable' }]
      }
    }
  })
  return server
}
