import { MINIAPP_CREATE_TOOL } from '@zumibot/shared/miniApps'

/** One server-side approval request raised by a ZumiBot MCP bridge IPC server before executing a gated action. */
export interface BridgeApprovalRequest {
  toolName: string
  input: Record<string, unknown>
  signal: AbortSignal
}

export type BridgeApprovalVerdict = { allow: true } | { allow: false; reason: string }

/** Blocks a gated bridge call inside the IPC server until the user (or a remembered rule) decides. */
export type BridgeApprove = (req: BridgeApprovalRequest) => Promise<BridgeApprovalVerdict>

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, v]) => [key, stable(v)])
    )
  }
  return value
}

/**
 * Canonical key matching a CLI permission-request input to the parsed IPC call input so a Claude approval
 * is credited once without raising a second card in the IPC server.
 */
export function canonicalBridgeKey(toolName: string, input: unknown): string {
  let normalized = input
  if (toolName === MINIAPP_CREATE_TOOL && input !== null && typeof input === 'object' && !Array.isArray(input)) {
    const o = input as Record<string, unknown>
    if (o.data === null) {
      const { data: _drop, ...rest } = o
      normalized = rest
    }
  }
  return JSON.stringify(stable(normalized))
}

/**
 * The chat row a waiting bridge call belongs to, among the open calls of its tool that no other card holds. `sure` when the row can
 * only be this call's: its input is the same, or it is the only one. Only then may the row's end withdraw the card.
 */
export function rowOfCall(
  req: Pick<BridgeApprovalRequest, 'toolName' | 'input'>,
  open: readonly { id: string; name: string; input: unknown }[]
): { id: string; sure: boolean } | null {
  const key = canonicalBridgeKey(req.toolName, req.input)
  const mine = open.filter((t) => t.name === req.toolName || (t.name === 'AcpCall' && isAcpCallOf(req.toolName, t.input)))
  const same = mine.filter((t) => {
    const raw = t.name === 'AcpCall' ? (t.input as { rawInput?: unknown } | null)?.rawInput : t.input
    return canonicalBridgeKey(req.toolName, raw) === key
  })
  const row = same.at(-1) ?? mine.at(-1)
  return row ? { id: row.id, sure: same.length === 1 || mine.length === 1 } : null
}

/**
 * Whether an ACP agent's unclassified call (`AcpCall`) is this bridge tool. Agents title MCP calls their own way, so it looks for
 * the server's name or the tool's own name as a whole word; an unrelated call must never take this one's decision.
 */
export function isAcpCallOf(toolName: string, callInput: unknown): boolean {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(toolName) ?? []
  if (!server || !tool) return false
  const text = JSON.stringify(callInput) ?? ''
  return text.includes(server) || new RegExp(`(?<![A-Za-z0-9_])${tool.replace(/[^A-Za-z0-9_]/g, '\\$&')}(?![A-Za-z0-9_])`).test(text)
}
