import { bool } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type DiagnosticsHandlerDeps = Pick<HandlerDeps, 'diagnostics'>

/** The diagnostics:* RPC methods: Settings › Diagnostics. */
export function createDiagnosticsHandlers(d: DiagnosticsHandlerDeps): AreaHandlers {
  return {
    'diagnostics:report': async () => d.diagnostics.report(),
    // Optional over the socket: null means a cached answer is fine.
    'diagnostics:servers': async (refresh) =>
      d.diagnostics.servers(refresh === undefined || refresh === null ? false : bool(refresh, 'refresh')),
    'diagnostics:markChecked': async () => d.diagnostics.markChecked()
  }
}
