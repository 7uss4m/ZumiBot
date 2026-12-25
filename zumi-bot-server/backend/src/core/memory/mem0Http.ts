import { randomBytes } from 'node:crypto'
import type { BridgeHttp } from '../ipc/bridgeHttp'
import { mem0McpServer, type Mem0BridgeConfig } from './mem0Tools'

export const MEM0_CAPABILITY_ENV = 'ZUMIBOT_MEM0_CAPABILITY'

export interface Mem0Http {
  url: string
  /** A token for one turn's config; the route serves it until `revoke`. */
  issue(cfg: Mem0BridgeConfig): { token: string; revoke(): void }
}

/**
 * The `mem0` server for Claude runs, in this process. It has no IPC of its own: the token names the turn's config, which stays
 * here, so a Claude run's env holds the token instead of the Mem0 key (a contained run's stdio fallback still needs the key).
 */
export function serveMem0Http(http: BridgeHttp): Mem0Http {
  const configs = new Map<string, Mem0BridgeConfig>()
  const url = http.register('mem0', async (token) => {
    const cfg = configs.get(token)
    if (!cfg) throw new Error('Mem0 unavailable')
    return { server: mem0McpServer(cfg), close: () => {} }
  })
  return {
    url,
    issue(cfg) {
      const token = randomBytes(32).toString('hex')
      configs.set(token, { ...cfg })
      return { token, revoke: () => void configs.delete(token) }
    }
  }
}
