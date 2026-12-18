import type { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js'
import type { OpenBridge } from './bridgeHttp'
import type { McpServerSpec } from './mcpSpec'

/**
 * An HTTP route's bridge: `build` over an IPC client that authenticated with the request's own token, exactly as a bridge
 * process does with the token from its env. A token the IPC does not know fails the connect, so no tool is listed or run.
 */
export function ipcBridge<C extends { close(): void }>(
  connect: (token: string) => Promise<C>,
  build: (ipc: NoInfer<C>, token: string) => McpServer
): OpenBridge {
  return async (token) => {
    const ipc = await connect(token)
    try {
      return { server: build(ipc, token), close: () => ipc.close() }
    } catch (err) {
      ipc.close()
      throw err
    }
  }
}

/** The spec's `http` field when the server serves this bridge (`url` from BridgeHttp.register), else nothing. */
export function httpSpec(url: string | undefined, tokenEnv: string): Pick<McpServerSpec, 'http'> {
  return url === undefined ? {} : { http: { url, tokenEnv } }
}
