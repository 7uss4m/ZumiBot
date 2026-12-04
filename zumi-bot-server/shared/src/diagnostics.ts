import type { ServerSource, ServerStatus } from './extensions'

/** A CLI the server runs: where it was found (null = not found) and the version it reports (null = unknown). */
export interface CliInfo {
  path: string | null
  version: string | null
}

/** Settings › Diagnostics' quick facts: no MCP server is started for these. */
export interface DiagnosticsReport {
  claude: CliInfo
  codex: CliInfo
  dataDir: string
  /** Bytes under the data folder (links not followed); null when it could not be read. */
  dataBytes: number | null
  /** The disk that holds the data folder; null when the system does not say. */
  disk: { free: number; total: number } | null
  serverUptimeSec: number
  hostUptimeSec: number
  /** The Claude Code version `npm run e2e` and `probe:sandbox` were last marked run against on this machine. */
  checkedClaude: string | null
  at: number
}

export interface DiagnosticsServer {
  name: string
  status: ServerStatus
  source: ServerSource
}

/** The MCP servers Claude Code loads in the home folder, as its own probe reports them. */
export interface DiagnosticsServers {
  servers: DiagnosticsServer[]
  /** A fixed sentence when the CLI could not list them; `servers` is empty then. */
  error: string | null
  at: number
}

/** The version in a CLI's `--version` line: `2.1.322 (Claude Code)` and `codex-cli 0.164.0` both give the number. */
export function parseCliVersion(out: string): string | null {
  const m = /\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/.exec(out)
  return m ? m[0] : null
}

/** The e2e suite and the sandbox probe should run again: Claude Code reports a version they were not marked run for. */
export const recheckDue = (r: Pick<DiagnosticsReport, 'claude' | 'checkedClaude'>): boolean =>
  r.claude.version !== null && r.claude.version !== r.checkedClaude
