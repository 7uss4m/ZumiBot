// An agent with computer use gets both desktops in one turn: its own (zumibot_desktop) and, in Local mode, the user's
// screen ("My computer", zumibot_computer). The chat service sees one plan and one turn; this joins the two.
import type { DesktopHandoff, DesktopOwner } from '@zumibot/shared/desktop'
import type { ChatServiceDeps } from '../chat/chatService'
import { desktopUnavailablePrompt, hostUnavailablePrompt } from './desktopPrompt'
import type { DesktopTurn, DesktopTurnOptions } from './desktopIpc'

type Turns = NonNullable<ChatServiceDeps['desktopTurns']>
// Profile ids are UUIDs, so the joined key splits back unambiguously; it only travels from plan() to create().
const SEP = '+'

/** `missing` is why My computer cannot run here, told to an agent that gets only its own desktop. */
export function combineDesktopTurns(own: Turns, host: Turns, missing: () => Promise<readonly string[]> = async () => []): Turns {
  return {
    async plan(agent, chatId) {
      const a = await own.plan(agent, chatId)
      // Both follow the agent's computerUse switch, so 'off' from either is 'off'.
      if (a === 'off') return 'off'
      const b = await host.plan(agent, chatId).catch(() => 'unavailable' as const)
      const ownId = typeof a === 'object' ? a.profileId : ''
      const hostId = typeof b === 'object' ? b.profileId : ''
      if (!ownId && !hostId) return 'unavailable'
      return { profileId: `${ownId}${SEP}${hostId}` }
    },
    async create(owner: DesktopOwner, onHandoff: (handoff: DesktopHandoff) => Promise<void>, o?: DesktopTurnOptions): Promise<DesktopTurn> {
      const at = owner.profileId.indexOf(SEP)
      // A plain id is a plan from before both existed: only the agent's own desktop.
      if (at < 0) return own.create(owner, onHandoff, o)
      const ownId = owner.profileId.slice(0, at),
        hostId = owner.profileId.slice(at + 1)
      const hostPrompt = hostId ? '' : hostUnavailablePrompt(await missing())
      const parts: DesktopTurn[] = []
      try {
        if (ownId) parts.push(await own.create({ ...owner, profileId: ownId }, onHandoff, o))
        if (hostId) parts.push(await host.create({ ...owner, profileId: hostId }, onHandoff, o))
      } catch (error) {
        await Promise.allSettled(parts.map((p) => p.dispose()))
        throw error
      }
      if (parts.length === 1 && !ownId) {
        // The user's screen without the agent's own desktop: say so, so the agent does not reach for zumibot_desktop.
        return { ...parts[0], prompt: [desktopUnavailablePrompt, parts[0].prompt].join('\n\n') }
      }
      if (!hostId) return { ...parts[0], prompt: [parts[0].prompt, hostPrompt].join('\n\n') }
      return joinTurns(parts)
    }
  }
}

function joinTurns(parts: DesktopTurn[]): DesktopTurn {
  if (parts.length === 1) return parts[0]
  return {
    // Two --mcp-config and two --settings: claudeRunner merges every --settings into one, and the ask rules are the same set.
    args: parts.flatMap((p) => p.args),
    mcp: parts[0].mcp,
    servers: parts.flatMap((p) => p.servers ?? [p.mcp]),
    env: Object.assign({}, ...parts.map((p) => p.env)) as NodeJS.ProcessEnv,
    prompt: parts.map((p) => p.prompt).join('\n\n'),
    async dispose() {
      const results = await Promise.allSettled(parts.map((p) => p.dispose()))
      for (const r of results) if (r.status === 'rejected') throw r.reason
    }
  }
}
