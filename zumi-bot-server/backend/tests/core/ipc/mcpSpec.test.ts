import { describe, expect, it } from 'vitest'
import { claudeMcpConfig, stdioBridgeArgs, type McpServerSpec } from '../../../src/core/ipc/mcpSpec'

const spec: McpServerSpec = {
  name: 'zumibot_todos',
  command: '/usr/bin/node',
  args: ['/dist/todoBridge.mjs'],
  passEnv: ['ZUMIBOT_TODOS_CAPABILITY', 'ZUMIBOT_TODOS_IPC'],
  fixedEnv: { ELECTRON_RUN_AS_NODE: '1' },
  alwaysLoad: true,
  timeoutMs: 5
}
const served: McpServerSpec = { ...spec, http: { url: 'http://127.0.0.1:1/mcp/zumibot_todos', tokenEnv: 'ZUMIBOT_TODOS_CAPABILITY' } }

describe('claudeMcpConfig', () => {
  it('renders a served bridge over http, its token a placeholder the CLI expands, in a fixed key order', () => {
    const json = JSON.stringify(claudeMcpConfig(served))
    expect(json).toBe(
      '{"mcpServers":{"zumibot_todos":{"type":"http","url":"http://127.0.0.1:1/mcp/zumibot_todos","alwaysLoad":true,"timeout":5,' +
        '"headers":{"Authorization":"Bearer ${ZUMIBOT_TODOS_CAPABILITY}"}}}}'
    )
  })

  it('keeps the stdio form for a bridge not served, and when asked for it', () => {
    const stdio = JSON.stringify(claudeMcpConfig(spec))
    expect(stdio).toContain('"type":"stdio"')
    expect(JSON.stringify(claudeMcpConfig(served, { stdio: true }))).toBe(stdio)
  })
})

describe('stdioBridgeArgs', () => {
  it("swaps each served bridge's --mcp-config value for its stdio form and leaves the rest", () => {
    const args = ['--mcp-config', JSON.stringify(claudeMcpConfig(served)), '--settings', '{}', '--mcp-config', '{"mcpServers":{}}']
    expect(stdioBridgeArgs(args, [served])).toEqual([
      '--mcp-config',
      JSON.stringify(claudeMcpConfig(spec)),
      '--settings',
      '{}',
      '--mcp-config',
      '{"mcpServers":{}}'
    ])
    expect(stdioBridgeArgs(args, [])).toEqual(args)
  })
})
