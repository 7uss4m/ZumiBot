import { describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, type HubView } from '@zumibot/shared/hub'
import type { AgentSummary } from '@zumibot/shared/types'
import { givableAgents } from '../src/state/todoCard'
import { hubBoardNote, isRemoteAssignee, withRemoteAssignees } from '../src/state/boardAgents'
import { HUB_MODULE_ROWS, hubCandidates, hubStateText } from '../src/state/peersForm'

const agent = (name: string): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false
})
const hub = (o: Partial<HubView> = {}): HubView => ({
  peerId: 'p',
  label: 'office',
  modules: { ...HUB_MODULES_DEFAULT },
  state: 'ok',
  you: 'laptop',
  ...o
})

describe('withRemoteAssignees', () => {
  it("adds the other servers' agents as givable entries with their folder, a local name winning", () => {
    const out = withRemoteAssignees(
      [agent('coder')],
      [
        { name: 'reviewer@office', color: 'blue', icon: null, folder: '/srv/app' },
        { name: 'coder', color: null, icon: null, folder: null }
      ]
    )
    expect(out.map((a) => a.name)).toEqual(['coder', 'reviewer@office'])
    expect(out[1]).toMatchObject({ remoteFolder: '/srv/app', color: 'blue', error: null })
    expect(givableAgents(out).map((a) => a.name)).toContain('reviewer@office')
  })
  it('keeps the same list when there is nothing remote', () => {
    const list = [agent('coder')]
    expect(withRemoteAssignees(list, [])).toBe(list)
  })
  it('tells a remote assignee by its @', () => {
    expect(isRemoteAssignee('reviewer@office')).toBe(true)
    expect(isRemoteAssignee('coder')).toBe(false)
    expect(isRemoteAssignee(null)).toBe(false)
  })
})

describe('hub lines', () => {
  it('says nothing while the hub serves the board or none is set', () => {
    expect(hubBoardNote(hub())).toBeNull()
    expect(hubBoardNote(hub({ peerId: null, state: 'off' }))).toBeNull()
    expect(hubBoardNote(hub({ state: 'unreachable', modules: { ...HUB_MODULES_DEFAULT, board: false } }))).toBeNull()
    expect(hubBoardNote(null)).toBeNull()
  })
  it('names the hub when it does not answer as it should', () => {
    expect(hubBoardNote(hub({ state: 'unreachable' }))).toContain('Hub (office) is unreachable')
    expect(hubBoardNote(hub({ state: 'revoked' }))).toContain('removed this server')
    expect(hubStateText('notMine', 'office')).toContain("doesn't hold this server as yours")
    expect(hubStateText('ok', 'office')).toBe('')
  })
  it('offers only paired servers marked mine as the hub, and only the board as served', () => {
    const view = {
      serverId: 'x',
      ownerAllowed: false,
      inbound: [],
      invites: [],
      outbound: [
        { id: 'a', label: 'office', url: 'https://a', mine: true, agents: [], agentsAt: null, state: 'ok' as const },
        { id: 'b', label: 'friend', url: 'https://b', mine: false, agents: [], agentsAt: null, state: 'ok' as const }
      ]
    }
    expect(hubCandidates(view).map((p) => p.label)).toEqual(['office'])
    expect(hubCandidates(null)).toEqual([])
    expect(HUB_MODULE_ROWS.filter((r) => r.ready).map((r) => r.key)).toEqual(['board', 'workflows', 'routines', 'apps'])
  })
})
