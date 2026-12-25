import type { RpcEvent } from '@zumibot/shared/rpc'
import type { Config } from '../config'
import type { BridgeHttp } from '../core/ipc/bridgeHttp'
import type { Undo } from './undo'

/** What every wire* function gets: fixed paths, the output line, the hub's sends and the cleanup stack. */
// The close code sent to every socket at shutdown.
export const GOING_AWAY = 1001

export interface WiringContext {
  config: Config
  dataDir: string
  // $HOME first, else the OS's: every path ZumiBot joins from the home folder (docs/architecture/install.md).
  home: string
  // CLAUDE_CONFIG_DIR, else home/.claude.
  claudeDir: string
  // The vault key's folder.
  keyDir: string
  // Startup lines meant for the operator (stdout in production); faults go to console.error.
  out(line: string): void
  // Through the hub, which is built after most services: a send before it exists throws, as it always has.
  broadcast(e: RpcEvent): void
  sendTo(connId: string, e: RpcEvent): boolean
  now(): number
  // VPS mode checks a socket's session key; Local mode lets every socket in (the local secret was checked at the gate).
  sessionValid(key: string): Promise<boolean>
  // A browser or desktop close that could not be confirmed keeps the data lock: their processes may still use the data dir.
  cleanupFailed: { browser(): void; desktop(): void }
  undo: Undo
  // ZumiBot's bridges served in this process to Claude runs (core/ipc/bridgeHttp.ts); a test server may go without.
  bridgeHttp?: BridgeHttp
}
