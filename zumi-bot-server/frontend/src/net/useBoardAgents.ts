import { useEffect, useMemo, useState } from 'react'
import type { HubAssignee, HubView } from '@zumibot/shared/hub'
import type { AgentSummary } from '@zumibot/shared/types'
import { api } from '../api'
import { hubBoardNote, nightAgents, withRemoteAssignees, workflowAgents, type BoardAgent } from '../state/boardAgents'

// Asked again this often while the app is open: an agent added on the other server shows without a reload.
const REFRESH_MS = 5 * 60_000

/**
 * The board's agents (this server's plus the other servers' a card may go to) and the hub's state line. Read on connect,
 * whenever Settings › Peers changes, and every few minutes; a failure keeps the last list.
 */
export function useBoardAgents(
  agents: AgentSummary[],
  connected: boolean
): { agents: BoardAgent[]; workflowAgents: BoardAgent[]; nightAgents: BoardAgent[]; hubNote: string | null; hubAway: boolean } {
  const [remote, setRemote] = useState<HubAssignee[]>([])
  const [hub, setHub] = useState<HubView | null>(null)
  useEffect(() => {
    if (!connected) return
    let live = true
    const load = (): void => {
      api.todos.assignees().then(
        (r) => live && setRemote(r),
        () => undefined
      )
      api.peers.list().then(
        (v) => live && setHub(v.hub ?? null),
        () => undefined
      )
    }
    load()
    const off = api.peers.onChanged((v) => {
      setHub(v.hub ?? null)
      api.todos.assignees().then(
        (r) => live && setRemote(r),
        () => undefined
      )
    })
    const t = setInterval(load, REFRESH_MS)
    return () => {
      live = false
      off()
      clearInterval(t)
    }
  }, [connected])
  const merged = useMemo(() => withRemoteAssignees(agents, remote), [agents, remote])
  const forWorkflows = useMemo(() => workflowAgents(merged, hub), [merged, hub])
  const forNight = useMemo(() => nightAgents(merged, hub), [merged, hub])
  return {
    agents: merged,
    workflowAgents: forWorkflows,
    nightAgents: forNight,
    hubNote: hubBoardNote(hub),
    hubAway: hub?.state === 'unreachable'
  }
}
