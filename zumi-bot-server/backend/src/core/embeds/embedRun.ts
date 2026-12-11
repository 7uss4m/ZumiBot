import { realpath, stat } from 'node:fs/promises'
import { EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import { FILE_TOOLS_MATCHER, type GuardRoots } from '../isolation/fileGuard'

/** The only tools a website visitor's agent has, held to the embed's folder by the file guard. */
export const EMBED_TOOLS = ['Read', 'Grep', 'Glob'] as const

/**
 * Every built-in tool name of the Claude CLI we know (claude 2.1.329 lists more than its docs do, and the set differs by account).
 * Denied but for EMBED_TOOLS. It cannot be complete, so `--tools` is what really narrows the run, and the server's own deny of
 * every permission request backs both. `npm run probe:embed` fails if a non-allowed tool becomes callable.
 */
export const CLAUDE_TOOLS: readonly string[] = [
  'Agent',
  'Artifact',
  'ArtifactComments',
  'ArtifactData',
  'AskUserQuestion',
  'Bash',
  'BashOutput',
  'CronCreate',
  'CronDelete',
  'CronList',
  'DesignSync',
  'Edit',
  'EnterPlanMode',
  'EnterWorktree',
  'ExitPlanMode',
  'ExitWorktree',
  'Glob',
  'Grep',
  'KillShell',
  'ListAgents',
  'ListMcpResourcesTool',
  'LSP',
  'Monitor',
  'MultiEdit',
  'NotebookEdit',
  'PowerShell',
  'PublishPlugin',
  'PushNotification',
  'Read',
  'ReadMcpResourceTool',
  'RemoteTrigger',
  'ReportFindings',
  'ScheduleWakeup',
  'SendMessage',
  'ShareOnboardingGuide',
  'Skill',
  'SlashCommand',
  'Task',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TaskUpdate',
  'TodoWrite',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Workflow',
  'Write'
]

/** What a visitor's run takes from the agent's file: its words and its model, nothing of its loadout. */
export interface EmbedAgentDefinition {
  description: string
  body: string
  model: string | null
}

/**
 * The `--agents` value: the agent as an inline definition. `--setting-sources ''` hides ~/.claude/agents, so `--agent <name>` finds
 * nothing without it. Only description, prompt and model: no tools, memory, mcpServers, hooks, skills or permissionMode of the file
 * (the flags in embedRunSpec say what the run has). Built here and nowhere else; the probe uses this same function.
 */
export function embedAgentsJson(name: string, def: EmbedAgentDefinition): string {
  return JSON.stringify({
    [name]: { description: def.description, prompt: def.body, ...(def.model ? { model: def.model } : {}) }
  })
}

/** What a visitor's turn runs with instead of the agent's loadout (website-embed spec, "Forced run options"). */
export interface EmbedRunSpec {
  /** The embed's agent as of this turn: ChatService runs it, whatever agent the chat was created under. */
  agent: string
  folder: string // the real path: the turn's cwd and the guard's only read root
  extraArgs: string[]
  /** Added to the CLI's env: no auto memory, so the folder's project memory (~/.claude/projects/<cwd>/memory) never loads. */
  env: Record<string, string>
  disallowedTools: string[]
  appendSystemPrompt: string
  turnMs: number
}

export interface EmbedRunDeps {
  origin: string // the page's site, told to the agent
  guardCommand: (roots: GuardRoots) => string
  allTools: readonly string[]
  /** The agent file as it is now (AgentStore.inlineOf). */
  definition: EmbedAgentDefinition
}

/** Built here and nowhere else; nothing on the chat can change it. `e.folder` must already be a real path (resolveEmbedRun). */
export function embedRunSpec(e: Embed, o: EmbedRunDeps): EmbedRunSpec {
  const allowed: readonly string[] = EMBED_TOOLS
  // No write roots, and `deny` is for write roots only: the guard fails closed outside the one read root.
  const roots: GuardRoots = { read: [e.folder], write: [], deny: [] }
  const settings = {
    hooks: { PreToolUse: [{ matcher: FILE_TOOLS_MATCHER, hooks: [{ type: 'command', command: o.guardCommand(roots) }] }] }
  }
  return {
    agent: e.agent,
    folder: e.folder,
    extraArgs: [
      // Both are lists that end at the next flag, so each is followed by one.
      '--allowedTools',
      ...EMBED_TOOLS,
      // The built-in set itself: without it the CLI still offers tools the deny list below does not name.
      '--tools',
      EMBED_TOOLS.join(','),
      // A visitor's "/name" would otherwise run one of the owner's slash commands or skills, outside any tool permission.
      '--disable-slash-commands',
      // No user, project or local settings, so none of the owner's hooks, rules, plugins, CLAUDE.md or memory reach a public model,
      // and a .claude/settings.json in or above the folder is not read. `--settings` below still loads (acknowledge.ts does the same).
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--mcp-config',
      JSON.stringify({ mcpServers: {} }),
      '--settings',
      JSON.stringify(settings),
      '--agents',
      embedAgentsJson(e.agent, o.definition)
    ],
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    disallowedTools: o.allTools.filter((t) => !allowed.includes(t)),
    appendSystemPrompt: [
      `You are answering a member of the public on ${o.origin}.`,
      'Answer only from the files in your folder; if they do not cover the question, say you do not know.',
      'You can only read files. Never claim to take an action, make a change, or contact anyone.'
    ].join(' '),
    turnMs: EMBED_DEFAULTS.turnMs
  }
}

/**
 * The spec for the embed's real folder, or null when the folder is gone or is not a folder: the stored path may hold `..` or a
 * link, and the guard compares real paths, so the real one is both its root and the turn's cwd.
 */
export async function resolveEmbedRun(e: Embed, o: EmbedRunDeps): Promise<EmbedRunSpec | null> {
  let folder: string
  try {
    folder = await realpath(e.folder)
    if (!(await stat(folder)).isDirectory()) return null
  } catch {
    return null
  }
  return embedRunSpec({ ...e, folder }, o)
}
