import type { HubAssignee, HubView } from '@zumibot/shared/hub'
import type { AgentSummary } from '@zumibot/shared/types'

// Agents of other servers a card here may go to (docs/architecture/hub.md): the hub's (`name@<hub>`) and, on a hub,
// those a server using it offered (`name@<laptop>`). They join the board's agent list as plain entries so the assignee
// menus, faces and the assign form treat them as agents; `remoteFolder` marks them (their folder is on that server).

export type BoardAgent = AgentSummary & { remoteFolder?: string | null }

/** The app's agents plus the remote ones, each name once (a local agent wins), in the board's order. */
export function withRemoteAssignees(agents: readonly AgentSummary[], remote: readonly HubAssignee[]): BoardAgent[] {
  if (remote.length === 0) return agents as BoardAgent[]
  const have = new Set(agents.map((a) => a.name))
  const extra: BoardAgent[] = remote
    .filter((r) => r.name.includes('@') && !have.has(r.name))
    .map((r) => ({
      filePath: '',
      name: r.name,
      description: `An agent on ${r.name.slice(r.name.lastIndexOf('@') + 1)}`,
      color: r.color,
      icon: r.icon,
      error: null,
      builtIn: false,
      remoteFolder: r.folder
    }))
  return [...agents, ...extra]
}

/** Whether an assignee runs on another server: its folder is that server's, never picked from this one's disk. */
export const isRemoteAssignee = (name: string | null | undefined): boolean => typeof name === 'string' && name.includes('@')

/** The line the board shows while its hub does not answer as it should; null when all is well or no hub is set. */
export function hubBoardNote(hub: HubView | undefined | null): string | null {
  if (!hub?.peerId || !hub.modules.board || hub.state === 'ok' || hub.state === 'off') return null
  const l = hub.label ?? 'the hub'
  switch (hub.state) {
    case 'unreachable':
      return `Hub (${l}) is unreachable. This is the board as last read; changes wait until it answers.`
    case 'revoked':
      return `Hub (${l}) removed this server. Pair again in Settings › Peers, or set the hub to None.`
    case 'notMine':
      return `Hub (${l}) doesn't hold this server as yours. Fix it in Settings › Peers there.`
    case 'unsupported':
      return `Hub (${l}) runs a version without the board. Update it.`
  }
}

/**
 * The agents a workflow step may name: the board's, less the hub's own while this server's workflows stay here (they
 * run on this server, which can't start a turn on its hub). Paired servers' offered agents stay (this is their hub).
 */
export function workflowAgents(agents: readonly BoardAgent[], hub: Pick<HubView, 'label' | 'modules'> | null): BoardAgent[] {
  if (!hub?.label || hub.modules.workflows === true) return agents as BoardAgent[]
  const suffix = `@${hub.label}`
  return agents.filter((a) => !a.name.endsWith(suffix))
}

/**
 * The agents Night Shift on this board runs: the hub's own while its Missions (and board) are the hub's, else this
 * server's own. Another server's agent on a card is passed over with `SKIP_HUB_ONLY` (docs/architecture/hub.md).
 */
export function nightAgents<T extends { name: string }>(agents: readonly T[], hub: Pick<HubView, 'label' | 'modules'> | null): T[] {
  if (hub?.label && hub.modules.missions === true && hub.modules.board === true) {
    const suffix = `@${hub.label}`
    return agents.filter((a) => a.name.endsWith(suffix))
  }
  return agents.filter((a) => !isRemoteAssignee(a.name))
}
