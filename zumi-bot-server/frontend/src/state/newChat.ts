import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { COUNCIL_MIN_MEMBERS, councilRefusal, sameEngineWarning } from '@zumibot/shared/council'
import type { ChatMode, Effort } from '@zumibot/shared/chatRun'
import { GROUP_MIN_MEMBERS, type AgentRename, AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { sidebarFolder } from '@zumibot/shared/worktree'
import { isScratchFolder } from '@zumibot/shared/scratch'
import type { NewChatFolder } from './sidebarTree'

/** What the no-chat-open screen holds until it is sent: nothing is picked up front. */
export interface NewChatDraft {
  agentName: string | null
  cwd: string | null
  text: string
  mode: 'single' | 'group'
  members: string[] // group mode: the agents picked so far
  role: string // group mode: the group's role text; '' = none
  council: boolean // group mode: a council room (every message runs answers, critiques and one final answer)
  model?: string // single mode: a model picked here by hand; absent = the agent's own (Default)
  permissionMode?: ChatMode // single mode: the new chat's own mode; absent = the server's (Auto)
  effort?: Effort // single mode: the new chat's own effort; absent = Medium
}

export const emptyNewChatDraft: NewChatDraft = {
  agentName: null,
  cwd: null,
  text: '',
  mode: 'single',
  members: [],
  role: '',
  council: false
}

/** Folders of past chats, most recently used first; built-in agents run in a fixed folder, so theirs are left out. */
export function recentFolders(agents: readonly AgentSummary[], chats: readonly ChatMeta[], limit = 8): string[] {
  const builtIn = new Set(agents.filter((a) => a.builtIn).map((a) => a.name))
  const seen = new Set<string>()
  for (const c of [...chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    // A scratch chat's folder is its own; offering it would put a new chat in someone else's scratch.
    if (builtIn.has(c.agentName) || isScratchFolder(c.cwd)) continue
    seen.add(sidebarFolder(c))
    if (seen.size === limit) break
  }
  return [...seen]
}

/** Where Send starts the chat, or null while something is missing. */
export function newChatTarget(draft: NewChatDraft, agents: readonly AgentSummary[]): { agentName: string; folder: NewChatFolder } | null {
  const agent = agents.find((a) => a.name === draft.agentName && a.error === null)
  if (!agent) return null
  // Main answers a built-in agent's "last folder" with its fixed one.
  if (agent.builtIn) return { agentName: agent.name, folder: 'last' }
  // No folder picked: the chat runs in a scratch folder of its own.
  return { agentName: agent.name, folder: draft.cwd === null ? 'none' : { cwd: draft.cwd } }
}

/** Shown for a typed `/run-workflow` on the new-chat screen: a workflow starts from a chat, and no chat is made for it. */
export const NEW_CHAT_RUN_WORKFLOW_NOTICE = 'Open a chat first'
/** Shown for a typed `/later` on the new-chat screen: it sends into a chat, and there is none yet. */
export const NEW_CHAT_LATER_NOTICE = 'Start the chat first, then use /later in it'

/** The folder a path sits in, shown next to its name in the folder menu. */
export const parentPath = (cwd: string): string => cwd.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/'

export function renameDraftAgent(draft: NewChatDraft, renamed: readonly AgentRename[]): NewChatDraft {
  const rn = (n: string): string => renamed.find((r) => r.from === n)?.to ?? n
  const agentName = draft.agentName === null ? null : rn(draft.agentName)
  const members = draft.members.map(rn)
  const same = agentName === draft.agentName && members.every((m, i) => m === draft.members[i])
  return same ? draft : { ...draft, agentName, members }
}

type GroupTarget = { members: string[]; cwd: string | null; role: string; mode?: 'council' }

// The plain room's target: what a council needs on top is checked after it.
function roomTarget(draft: NewChatDraft, agents: readonly AgentSummary[]): GroupTarget | null {
  if (draft.mode !== 'group') return null
  const members = [...new Set(draft.members)]
  if (members.length < GROUP_MIN_MEMBERS) return null
  if (!members.every((m) => m !== ZUMI_BOT_NAME && agents.some((a) => a.name === m))) return null
  return { members, cwd: draft.cwd, role: draft.role }
}

/** Where Send starts the group, or null while something is missing (for a council, also while its members are refused). */
export function newGroupTarget(draft: NewChatDraft, agents: readonly AgentSummary[]): GroupTarget | null {
  const target = roomTarget(draft, agents)
  if (target === null || !draft.council) return target
  return councilRefusal(target.members, agents) === null ? { ...target, mode: 'council' } : null
}

/** Why Send is disabled in group mode, or null when the group can start. */
export function groupBlockedReason(draft: NewChatDraft, agents: readonly AgentSummary[]): string | null {
  const target = roomTarget(draft, agents)
  if (target === null) return 'Pick at least 2 agents first'
  return draft.council ? councilRefusal(target.members, agents) : null
}

/**
 * The line under the new-group form for the Council switch: a refusal (an error), else the same-engine warning. Too few
 * members is not an error here (Send's own reason covers it); too many, and a member whose engine has no rooms, are.
 */
export function councilNoteFor(
  on: boolean,
  members: readonly string[],
  agents: readonly AgentSummary[]
): { kind: 'error' | 'warning'; text: string } | null {
  if (!on || members.length === 0) return null
  // Repeats a lone pick up to the minimum so only its engine is judged, not the count.
  const judged =
    members.length < COUNCIL_MIN_MEMBERS ? Array.from({ length: COUNCIL_MIN_MEMBERS }, (_, i) => members[i % members.length]) : members
  const refusal = councilRefusal(judged, agents)
  if (refusal !== null) return { kind: 'error', text: refusal }
  const warning = sameEngineWarning(members, agents)
  return warning === null ? null : { kind: 'warning', text: warning }
}
