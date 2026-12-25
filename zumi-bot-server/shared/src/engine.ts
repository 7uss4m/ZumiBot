import type { AgentSummary, ChatMeta } from './types'

export type Engine = 'claude' | 'codex' | 'agy' | 'ollama' | 'grok' | 'acp' | 'ag-ui' | 'local'

/** Every engine but Claude: an agent's `provider:` value and a session's engine mark, where absent means Claude. */
export type Provider = Exclude<Engine, 'claude'>

/**
 * Each engine's name as the UI and fixed texts say it. A Record, so a new engine must name itself here, and `ENGINES` (its keys)
 * reaches every list that offers or checks each engine.
 */
export const ENGINE_LABEL: Record<Engine, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
  ollama: 'Ollama (Local)',
  grok: 'Grok',
  acp: 'ACP',
  'ag-ui': 'AG-UI',
  local: 'Local'
}
export const ENGINES = Object.keys(ENGINE_LABEL) as Engine[]

/** For the default of an exhaustive `switch (engine)`: a new engine fails typecheck there until that place decides. */
export function assertNever(x: never): never {
  throw new Error(`No case for engine ${String(x)}`)
}

const PROVIDERS: Record<Provider, true> = { codex: true, agy: true, ollama: true, grok: true, acp: true, 'ag-ui': true, local: true }

/**
 * The engines a Claude agent's single chat can move onto in place (Continue on…, usage-limit-waits.md): native CLIs that run
 * the agent file's body as their instructions and reseed from the chat's history. ACP and AG-UI need an agent's own launch
 * or endpoint, and Local needs a model of its own (and its chats never leave it), so they are never one. A new native engine joins once its turn does both.
 */
export const SWITCH_ENGINES = ['codex', 'agy', 'grok'] as const satisfies readonly Provider[]
export type SwitchEngine = (typeof SWITCH_ENGINES)[number]
export const isSwitchEngine = (v: unknown): v is SwitchEngine => typeof v === 'string' && (SWITCH_ENGINES as readonly string[]).includes(v)

/** The engine an agent file's `provider:` names. Strict: "Codex", "codex " and `claude` are no provider (= Claude). */
export function parseProvider(v: unknown): Provider | null {
  return typeof v === 'string' && Object.hasOwn(PROVIDERS, v) ? (v as Provider) : null
}

/** The mark a session of this engine is stored with (`ChatMeta.sessionEngine`, a stamp's `engine`): none for Claude. */
export const sessionMark = (engine: Engine): Provider | undefined => (engine === 'claude' ? undefined : engine)
/** The engine a stored mark names. Kept raw, so a mark this build does not know never reads as Claude's own session. */
export const markEngine = (mark: Provider | undefined): Engine => mark ?? 'claude'
/** The `provider:` value Agent Studio writes for an engine: none for Claude, whose absence is the key. */
export const providerOf = (engine: Engine): Provider | null => (engine === 'claude' ? null : engine)

/** What an installed CLI reports on this machine: whether it runs, and the models it offers. */
export interface CliInfo {
  found: boolean
  models: string[]
}

/** What the Codex CLI reports on this machine: whether it runs, and the models it offers. */
export type CodexInfo = CliInfo

/** What the Antigravity CLI (`agy`) reports on this machine: whether it runs, and the models it offers. */
export type AgyInfo = CliInfo

/** What the local Ollama server reports on this machine: whether it is reachable, and the pulled models it offers. */
export type OllamaInfo = CliInfo

/** What the Grok Build CLI (`grok`) reports on this machine: whether it runs, and the models it offers. */
export type GrokInfo = CliInfo

/** The features an engine supports; the UI and the handlers read these instead of testing the engine's name. */
export interface EngineCaps {
  pause: boolean
  btw: boolean
  compact: boolean
  rewind: boolean
  files: boolean
  desktop: boolean
  vaultKeys: boolean
  rooms: boolean
  questions: boolean
  plan: boolean
  memory: boolean
  keepWarm: boolean
  dispatch: boolean
  /** A message sent while a reply runs goes into that reply (mid-turn-messages.md); without it, it queues. */
  steer: boolean
  processes: boolean
  /** Edit and Resend on a user message, and the version switcher. */
  resend: boolean
  /** Fork from a message. */
  fork: boolean
  /** Every turn can be measured in USD for spend-cap enforcement. */
  cost: boolean
  /** The model picker. */
  models: boolean
  /** Runs outside this machine. */
  remote: boolean
  /** ZumiBot's own MCP bridges: to-dos, vault list, ask, browser, screen, recall and mini-apps. */
  bridges: boolean
  /**
   * Sandboxed isolation (governance.md 2.3): ZumiBot can hold the run inside an OS sandbox. Off, an agent set to it has its runs
   * refused with `isolationRefusal`, never run as Off, and Agent Studio does not offer it.
   */
  isolation: boolean
  /** Container isolation (governance.md 2.4), the same way. */
  container: boolean
}

const CLAUDE_CAPS: EngineCaps = {
  pause: true,
  btw: true,
  compact: true,
  rewind: true,
  files: true,
  desktop: true,
  vaultKeys: true,
  rooms: true,
  questions: true,
  plan: true,
  memory: true,
  keepWarm: true,
  dispatch: true,
  steer: true,
  processes: true,
  resend: true,
  fork: true,
  cost: true,
  models: true,
  remote: false,
  bridges: true,
  isolation: true,
  container: true
}
// vaultKeys: a Codex run's API keys ride only beside the vault guard's hook, which the runner proves trusted before any thread.
// pause: the pause hook rides beside it, trusted the same way.
// plan: Codex's plan collaboration mode in a read-only sandbox; the runner holds the turn's end until the plan card is answered.
// memory: ZumiBot's own memory tools (`zumibot_memory`), bound to the agent's folder by the server; the same for agy, grok and acp.
// dispatch: a main run turns on Codex subagents (multi_agent); each child is an Agent dispatch, ended with the process on Stop.
// processes & desktop: enforced server-side inside processIpc / desktopIpc (ApprovalCard blocks execution before running).
// rooms: a member runs on its own agent's engine through the same turn as a single chat; the moderator stays Claude.
// isolation: Codex's own OS sandbox under a profile ZumiBot writes per run (codexSandbox.ts). No container: the auth proxy that keeps
// the sign-in outside one speaks only to Anthropic's API, so Codex's login would have to go in, where the agent could read it.
const CODEX_CAPS: EngineCaps = {
  pause: true,
  btw: true,
  compact: true,
  rewind: true,
  files: true,
  desktop: true,
  vaultKeys: true,
  rooms: true,
  questions: true,
  plan: true,
  memory: true,
  keepWarm: false,
  dispatch: true,
  steer: true,
  processes: true,
  resend: true,
  fork: true,
  cost: true,
  models: true,
  remote: false,
  bridges: true,
  isolation: true,
  container: false
}
// Native Antigravity CLI (`agy acp`): exact diffs (files), rooms, form elicitation (questions), native model selection
// (`agy models` + configOptions), read-only seeded side questions (`btw`: non-writing `plan` mode, every permission
// rejected, no bridges; refused in Turbo `auto` mode), Compact by a summary turn under the same guard (the mode must be confirmed),
// and ZumiBot's MCP bridges whose guards ZumiBot enforces server-side (mini-apps writes, process starts, desktop actions).
// No rewind at a point in ACP v1, so Edit, Resend and Fork start a new session seeded with the visible history (as AG-UI's do);
// no guard beside the agent, so no vault keys; no USD cost, so no spend caps; no isolation (the sandbox/container hold the Claude CLI).
const AGY_CAPS: EngineCaps = {
  pause: true,
  btw: true,
  compact: true,
  rewind: false,
  files: true,
  desktop: true,
  vaultKeys: false,
  rooms: true,
  questions: true,
  plan: false,
  memory: true,
  keepWarm: false,
  dispatch: false,
  steer: false,
  processes: true,
  resend: true,
  fork: true,
  cost: false,
  models: true,
  remote: false,
  bridges: true,
  isolation: false,
  container: false
}
// Local Ollama server (`/api/chat` with streaming + built-in file/shell tool loop). Runs 100% locally at $0 cost,
// supports rooms and model picking from pulled Ollama models. No USD cost, no Claude-only hooks/bridges/isolation.
const OLLAMA_CAPS: EngineCaps = {
  pause: false,
  steer: false,
  btw: false,
  compact: false,
  rewind: false,
  files: true,
  desktop: false,
  vaultKeys: false,
  rooms: true,
  questions: false,
  plan: false,
  memory: false,
  keepWarm: false,
  dispatch: false,
  processes: false,
  resend: false,
  fork: false,
  cost: false,
  models: true,
  remote: false,
  bridges: false,
  isolation: false,
  container: false
}
// Grok Build CLI (`grok agent stdio`) speaks the same ACP as agy, so it gets the same caps: same gaps, same reasons.
// But its plan is a request of its own (`_x.ai/exit_plan_mode`) that waits for an answer, so it has the plan card, and it reports
// its subagents (their start, their work under their own session, their end), so they are dispatches. A guard hook of ZumiBot's, confirmed before
// each prompt, stands beside every turn, so it gets the agent's vault keys.
const GROK_CAPS: EngineCaps = {
  pause: true,
  btw: true,
  compact: true,
  rewind: false,
  files: true,
  desktop: true,
  vaultKeys: true,
  rooms: true,
  questions: true,
  plan: true,
  memory: true,
  keepWarm: false,
  dispatch: true,
  steer: false,
  processes: true,
  resend: true,
  fork: true,
  cost: false,
  models: true,
  remote: false,
  bridges: true,
  isolation: false,
  container: false
}
// See docs/architecture/protocol-engines.md, Capability table. In short: exact diffs (files), one prompt per member turn (rooms),
// stable form elicitation (questions), read-only seeded side questions (`btw`: new session put in a non-writing mode when
// advertised, every permission rejected, no bridges; refused when the session stays in an auto-write mode), Compact by a summary turn under the same guard (the mode must be confirmed),
// and ZumiBot's MCP bridges whose guards ZumiBot enforces server-side (stdio `mcpServers`; mini-apps writes, process starts, desktop actions).
// No rewind at a point in stable v1, so Edit, Resend and Fork reseed a new session from the visible history; no guard beside
// the agent, so no vault keys as env (only its own `authEnv`); a cost that may be in any currency, so no spend caps. No isolation:
// the sandbox and the container hold the Claude CLI, never an ACP agent's process tree.
const ACP_CAPS: EngineCaps = {
  pause: true,
  btw: true,
  compact: true,
  rewind: false,
  files: true,
  desktop: true,
  vaultKeys: false,
  rooms: true,
  questions: true,
  plan: false,
  memory: true,
  keepWarm: false,
  dispatch: false,
  steer: false,
  processes: true,
  resend: true,
  fork: true,
  cost: false,
  // The chat picker lists models the session advertised and the runner sets one of them. Agent Studio has no static list.
  models: true,
  remote: false,
  bridges: true,
  isolation: false,
  container: false
}
// See docs/architecture/protocol-engines.md, Capability table. A remote agent gets nothing local (no files, keys, bridges,
// desktop or rooms) and no side questions. Pause aborts ZumiBot's run; the remote host may keep work it already started. `btw` stays off because AG-UI tools run on the remote server before ZumiBot
// sees them and the protocol has no read-only mode, hook or permission intercept to stop them. Compact stays off for the same reason. Its plumbing, run by tests only, sends one turn
// with the history asking for a dense summary (every interrupt cancelled), stores the summary, and starts a new thread on the
// next turn seeded from that summary plus later messages. Every run sends the visible history, so a rewind is a new thread with
// the visible items: Edit, Resend and Fork stay on. Interrupts with a schema are question cards. Usage is optional. No isolation:
// its tools run on its own server, which no sandbox or container here can hold.
const AGUI_CAPS: EngineCaps = {
  pause: true,
  btw: false,
  compact: false,
  rewind: false,
  files: false,
  desktop: false,
  vaultKeys: false,
  rooms: false,
  questions: true,
  plan: false,
  memory: false,
  keepWarm: false,
  dispatch: false,
  steer: false,
  processes: false,
  resend: true,
  fork: true,
  cost: false,
  models: false,
  remote: true,
  bridges: false,
  isolation: false,
  container: false
}

// See docs/architecture/local-models.md. The Claude CLI on a model of this machine. Everything that would hand its text to a hosted
// model, or another agent, is off; `bridges` is only the to-do tools of a card's own chat. No cost: the CLI's figure is invented.
const LOCAL_CAPS: EngineCaps = {
  pause: true,
  btw: false,
  compact: true,
  rewind: true,
  files: true,
  desktop: false,
  vaultKeys: false,
  rooms: false,
  questions: false,
  plan: false,
  memory: false,
  keepWarm: false,
  dispatch: false,
  steer: true,
  processes: false,
  resend: true,
  fork: true,
  cost: false,
  models: true,
  remote: false,
  bridges: true,
  isolation: false,
  container: false
}

// The features whose buttons or pickers an engine's missing cap takes away, in the order a user meets them. Plan mode and the
// like are left out: nothing visible goes missing in a chat that never had them.
const FEATURE_LABELS: readonly [keyof EngineCaps, string][] = [
  ['resend', 'Edit and Resend'],
  ['fork', 'Fork'],
  ['pause', 'Pause'],
  ['btw', 'Side questions'],
  ['compact', 'Compact'],
  ['models', 'The model picker'],
  ['cost', 'Spend caps'],
  ['bridges', "ZumiBot's to-do, vault, ask and browser tools"]
]

/** What an engine can't do that its sibling engines can, named as the buttons and menus are (a chat's "i", Agent Studio's Test). */
export const missingFeatures = (caps: EngineCaps): string[] => FEATURE_LABELS.filter(([cap]) => !caps[cap]).map(([, label]) => label)

/**
 * A per-engine table read with an engine name that may come from stored data (a mark a newer build wrote, a corrupt file):
 * a name no engine has gets `fallback`, never an `Object.prototype` member such as `toString`.
 */
export function byEngine<T>(table: Readonly<Record<Engine, T>>, engine: string, fallback: T): T {
  return Object.hasOwn(table, engine) ? table[engine as Engine] : fallback
}

const CAPS: Record<Engine, EngineCaps> = {
  claude: CLAUDE_CAPS,
  codex: CODEX_CAPS,
  agy: AGY_CAPS,
  ollama: OLLAMA_CAPS,
  grok: GROK_CAPS,
  acp: ACP_CAPS,
  'ag-ui': AGUI_CAPS,
  local: LOCAL_CAPS
}

// An unknown name keeps what it always got (Claude's), so stored data this build does not know changes nothing here.
export function engineCaps(engine: Engine): EngineCaps {
  return { ...byEngine(CAPS, engine, CLAUDE_CAPS) }
}

export function engineOfAgent(a: Pick<AgentSummary, 'provider'> | undefined): Engine {
  return parseProvider(a?.provider) ?? 'claude'
}

/** Whether an agent runs outside this machine (the `remote` cap): never an ask target, and never picked for the user. */
export const isRemoteAgent = (a: Pick<AgentSummary, 'provider'> | undefined, caps: (e: Engine) => EngineCaps = engineCaps): boolean =>
  caps(engineOfAgent(a)).remote

export const isLocalAgent = (a: Pick<AgentSummary, 'provider'> | undefined): boolean => engineOfAgent(a) === 'local'

/**
 * Whether only the user may start this agent's chats: a remote agent would take the text off this machine, and a Local one's
 * chat is private, so nothing it says can go back to an agent, a routine, a voice request or another server.
 */
export const isUserOnlyAgent = (a: Pick<AgentSummary, 'provider'> | undefined, caps: (e: Engine) => EngineCaps = engineCaps): boolean =>
  isRemoteAgent(a, caps) || isLocalAgent(a)

/**
 * The engine a chat's agent runs on. In a room, `member`'s own agent's; the room itself (its moderator, the CLI it needs to
 * route a message) is Claude's. A single chat ignores `member`.
 */
export function chatEngine(
  chat: Pick<ChatMeta, 'agentName' | 'group'> & { engine?: ChatMeta['engine'] },
  agents: readonly AgentSummary[],
  member?: string
): Engine {
  if (chat.group) return member === undefined ? 'claude' : engineOfAgent(agents.find((a) => a.name === member))
  return withChatEngine(chat, engineOfAgent(agents.find((a) => a.name === chat.agentName)))
}

/**
 * The engine a single chat runs on, given its agent's: a chat moved by Continue on… runs its Claude agent on that engine. Only
 * over Claude: an agent that moved to another engine since runs there, as every chat of it does. A room ignores it.
 */
export function withChatEngine(chat: Pick<ChatMeta, 'group'> & { engine?: ChatMeta['engine'] }, agentEngine: Engine): Engine {
  return !chat.group && chat.engine !== undefined && agentEngine === 'claude' ? chat.engine : agentEngine
}

// `btw`, `compact` and `pause` are what a Codex chat says while that cap is off (a later probe failed); all of them are fixed text, never CLI output.
export const CODEX_REFUSALS = {
  btw: 'Side questions are not available for Codex agents yet.',
  compact: 'Compact is not available for Codex agents yet.',
  pause: 'Pause is not available for Codex agents yet.',
  resend: 'Edit, Resend and switching versions are not available for Codex agents yet.',
  fork: 'Fork is not available for Codex agents yet.',
  room: (name: string) => `${name} runs on Codex, and Codex agents can't join a room yet.`,
  notFound: 'Codex CLI not found. Install it and run `codex login` on this machine.',
  signedOut: 'Codex is not signed in on this machine. Run `codex login` in a terminal.',
  /** A side run's fork found no thread; the caller then seeds a new one, so it shows only if that is ever skipped. */
  threadGone: 'The Codex thread to answer from is gone.',
  /** A cut run whose thread/fork answered with the thread it was asked to fork (Claude's FORK_IGNORED, for Codex). */
  forkIgnored: (version: string | undefined) =>
    `Codex${version ? ` ${version}` : ''} did not fork the thread, so this reply was stopped before it could change an earlier version's memory. Edit, Resend, Fork and switching versions need an update for this Codex version.`
}

/** What an Antigravity (`agy`) chat says for a cap its engine lacks or CLI failure: fixed text, never CLI output. */
export const AGY_REFUSALS = {
  btw: 'Side questions are not available for Antigravity agents yet.',
  compact: 'Compact is not available for Antigravity agents yet.',
  pause: 'Pause is not available for Antigravity agents yet.',
  resend: 'Edit, Resend and switching versions are not available for Antigravity agents yet.',
  fork: 'Fork is not available for Antigravity agents yet.',
  room: (name: string) => `${name} runs on Antigravity, and Antigravity agents can't join a room yet.`,
  notFound: 'Antigravity CLI (`agy`) not found. Install it and run `agy` to sign in on this machine.',
  signedOut: 'Antigravity CLI (`agy`) is not signed in on this machine. Run `agy` in a terminal to sign in.',
  modelFailed: (model: string) => `Antigravity could not switch to model ${model}.`
}

/** What a local Ollama chat says for a cap its engine lacks or server failure: fixed text. */
export const OLLAMA_REFUSALS = {
  btw: 'Side questions are not available for Ollama agents yet.',
  compact: 'Compact is not available for Ollama agents yet.',
  pause: 'Pause is not available for Ollama agents yet.',
  resend: 'Edit, Resend and switching versions are not available for Ollama agents yet.',
  fork: 'Fork is not available for Ollama agents yet.',
  room: (name: string) => `${name} runs on Ollama, and Ollama agents can't join a room yet.`,
  notFound: 'Ollama server is not reachable. Start Ollama in Settings › Local AI.',
  noModel: 'No Ollama model is selected or installed. Pull a model in Settings › Local AI.'
}

/** What a Grok (`grok`) chat says for a cap its engine lacks or CLI failure: fixed text, never CLI output. */
export const GROK_REFUSALS = {
  btw: 'Side questions are not available for Grok agents yet.',
  compact: 'Compact is not available for Grok agents yet.',
  pause: 'Pause is not available for Grok agents yet.',
  resend: 'Edit, Resend and switching versions are not available for Grok agents yet.',
  fork: 'Fork is not available for Grok agents yet.',
  room: (name: string) => `${name} runs on Grok, and Grok agents can't join a room yet.`,
  notFound: 'Grok Build CLI (`grok`) not found. Install it and run `grok login` on this machine.',
  signedOut: 'Grok Build CLI (`grok`) is not signed in on this machine. Run `grok login` in a terminal.',
  modelFailed: (model: string) => `Grok could not switch to model ${model}.`,
  hooks: "Grok didn't confirm ZumiBot's guard, so nothing was run. Update Grok, or check that its hooks are not turned off."
}

/** What an ACP chat says for a cap its engine lacks: fixed text, never agent output. */
export const ACP_REFUSALS = {
  btw: 'Side questions are not available for ACP agents.',
  compact: 'Compact is not available for ACP agents.',
  pause: 'Pause is not available for ACP agents.',
  resend: 'Edit, Resend and switching versions are not available for ACP agents.',
  fork: 'Fork is not available for ACP agents.',
  room: (name: string) => `${name} runs on an ACP agent, and it can't join a room.`
}

/** What a remote (AG-UI) agent's chat says for a cap its engine lacks: fixed text, never server output. */
export const AGUI_REFUSALS = {
  btw: 'Side questions are not available for remote agents.',
  compact: 'Compact is not available for remote agents.',
  pause: 'Pause is not available for remote agents.',
  resend: 'Edit, Resend and switching versions are not available for remote agents.', // never while its `resend` is on
  fork: 'Fork is not available for remote agents.', // never while its `fork` is on
  room: (name: string) => `${name} is a remote agent, and it can't join a room.`
}

/** What a Local agent's chat says for a cap its engine lacks: fixed text, never model output. */
export const LOCAL_REFUSALS = {
  btw: 'Side questions are not available for Local agents.',
  compact: 'Compact is not available for Local agents.', // never while its `compact` is on; the same for the three below
  pause: 'Pause is not available for Local agents.',
  resend: 'Edit, Resend and switching versions are not available for Local agents.',
  fork: 'Fork is not available for Local agents.',
  room: (name: string) => `${name} runs on a local model, and it can't join a room.`,
  userOnly: (name: string) => `${name} runs on a local model, so only you can start its chats.`,
  card: 'Choose Chat and simple cards for this agent in Agent Studio first.'
}

/** Why a room refuses a member whose engine has no `rooms` (a later probe turned it off): fixed text per engine. */
export function roomRefusal(engine: Engine, member: string): string {
  switch (engine) {
    case 'claude':
      return `${member} can't join a room.` // never today: Claude rooms are always on
    case 'codex':
      return CODEX_REFUSALS.room(member)
    case 'agy':
      return AGY_REFUSALS.room(member) // never while AGY rooms are on
    case 'ollama':
      return OLLAMA_REFUSALS.room(member) // never while Ollama rooms are on
    case 'grok':
      return GROK_REFUSALS.room(member) // never while Grok rooms are on
    case 'acp':
      return ACP_REFUSALS.room(member) // never while ACP rooms are on
    case 'ag-ui':
      return AGUI_REFUSALS.room(member)
    case 'local':
      return LOCAL_REFUSALS.room(member)
    default:
      return assertNever(engine)
  }
}

/** The caps a handler or service refuses a request for with a fixed sentence when the chat's engine lacks them. */
export type RefusedCap = 'btw' | 'compact' | 'pause' | 'resend' | 'fork'

// Never shown today: Claude has every cap. Here so a probe that turns one off has a sentence that names no other engine.
const CLAUDE_REFUSALS: Record<RefusedCap, string> = {
  btw: 'Side questions are not available for this agent.',
  compact: 'Compact is not available for this agent.',
  pause: 'Pause is not available for this agent.',
  resend: 'Edit, Resend and switching versions are not available for this agent.',
  fork: 'Fork is not available for this agent.'
}

/** Why a request is refused on an engine without that cap: fixed text per engine, never CLI output. */
export function capRefusal(engine: Engine, cap: RefusedCap): string {
  switch (engine) {
    case 'claude':
      return CLAUDE_REFUSALS[cap]
    case 'codex':
      return CODEX_REFUSALS[cap]
    case 'agy':
      return AGY_REFUSALS[cap]
    case 'ollama':
      return OLLAMA_REFUSALS[cap]
    case 'grok':
      return GROK_REFUSALS[cap]
    case 'acp':
      return ACP_REFUSALS[cap]
    case 'ag-ui':
      return AGUI_REFUSALS[cap]
    case 'local':
      return LOCAL_REFUSALS[cap]
    default:
      return assertNever(engine)
  }
}

/**
 * Why a spend cap is refused for an agent whose engine has no `cost`: the
 * agent's name is the caller's own, never agent output. Fixed text per engine.
 */
export function spendCapRefusal(engine: Engine, agent: string): string {
  switch (engine) {
    case 'claude':
      return `${agent} reports no cost, so a spend cap can't hold for it.` // never today: Claude reports one
    case 'codex':
      return `${agent} runs on Codex, which reports no cost here, so a spend cap can't hold for it.` // never today
    case 'agy':
      return `${agent} runs on Antigravity, which may omit billable usage, so a spend cap can't hold for it.`
    case 'ollama':
      return `${agent} runs locally on Ollama at $0 cost, so a spend cap does not apply.`
    case 'grok':
      return `${agent} runs on Grok, which may omit billable usage, so a spend cap can't hold for it.`
    case 'acp':
      return `${agent} is an ACP agent that may omit billable usage, so a spend cap can't hold for it.`
    case 'ag-ui':
      return `${agent} runs on a remote server that may omit billable usage, so a spend cap can't hold for it.`
    case 'local':
      return `${agent} runs on a local model, which has no cost, so a spend cap can't hold for it.`
    default:
      return assertNever(engine)
  }
}

/** A run's spend cap that could not be checked against its agents' engines (a lookup failed): the run is refused, never run uncapped. */
export const SPEND_CAP_UNCHECKED = "The spend cap could not be checked against this run's agents, so the run did not start."

/** Why an agent whose engine has no `bridges` (ZumiBot's own to-do, vault, ask and browser tools) can't be given a card. */
export function bridgeRefusal(engine: Engine, agent: string): string {
  switch (engine) {
    case 'claude':
      return `${agent} gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.` // never today
    case 'codex':
      return `${agent} runs on Codex, which gets none of ZumiBot's to-do, vault, ask or browser tools here, so it can't be given cards.` // never today
    case 'agy':
      return `${agent} runs on Antigravity and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.` // never today
    case 'ollama':
      return `${agent} runs on Ollama and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.`
    case 'grok':
      return `${agent} runs on Grok and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.` // never today
    case 'acp':
      return `${agent} is an ACP agent and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.` // never today
    case 'ag-ui':
      return `${agent} is a remote agent and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.`
    case 'local':
      return `${agent} runs on a local model and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards.` // never while its `bridges` is on
    default:
      return assertNever(engine)
  }
}

/**
 * Why `/todo`, or a command that makes to-dos, is refused for an agent without `bridges`: its request asks for ZumiBot's
 * to-do tools, which that agent does not have. Fixed text per engine.
 */
export function todoRefusal(engine: Engine, agent: string): string {
  const tail = "gets none of ZumiBot's to-do tools, so /todo and commands that make to-dos can't be used with it."
  switch (engine) {
    case 'claude':
      return `${agent} ${tail}` // never today
    case 'codex':
      return `${agent} runs on Codex, which ${tail}` // never today
    case 'agy':
      return `${agent} runs on Antigravity and ${tail}` // never today
    case 'ollama':
      return `${agent} runs on Ollama and ${tail}`
    case 'grok':
      return `${agent} runs on Grok and ${tail}` // never today
    case 'acp':
      return `${agent} is an ACP agent and ${tail}` // never today
    case 'ag-ui':
      return `${agent} is a remote agent and ${tail}`
    case 'local':
      return `${agent} runs on a local model and ${tail}`
    default:
      return assertNever(engine)
  }
}

/** Why an isolation level is refused for an agent whose engine has no `isolation`; `null` is Agent Studio's reason for both. */
export function isolationRefusal(engine: Engine, level: 'sandbox' | 'container' | null): string {
  switch (engine) {
    case 'claude':
      return level === null
        ? 'Isolation is not available for this agent.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for this agent.` // never today
    case 'codex':
      return level === null
        ? "Containers are not available for Codex agents: Codex's sign-in would have to go in, where the agent could read it."
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for Codex agents, so the run was not started. Choose another Isolation level for this agent in Agent Studio to run it.`
    case 'agy':
      return level === null
        ? 'Isolation is not available for Antigravity agents yet.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for Antigravity agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    case 'ollama':
      return level === null
        ? 'Isolation is not available for Ollama agents yet.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for Ollama agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    case 'grok':
      return level === null
        ? 'Isolation is not available for Grok agents yet.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for Grok agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    case 'acp':
      return level === null
        ? "Isolation is not available for ACP agents: ZumiBot can't sandbox or contain an ACP agent's own processes."
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for ACP agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    case 'ag-ui':
      return level === null
        ? 'Isolation is not available for remote agents: their tools run on their own server, outside this machine.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for remote agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    case 'local':
      return level === null
        ? 'Isolation is not available for Local agents yet.'
        : `${level === 'sandbox' ? 'Sandboxed' : 'Container'} isolation is not available for Local agents, so the run was not started. Set this agent's Isolation to Off in Agent Studio to run it.`
    default:
      return assertNever(engine)
  }
}

/**
 * Why a comment that mentions an agent without `bridges` is refused: the agent would answer in a chat for the card, which
 * relies on ZumiBot's to-do tools. Fixed text per engine; the agent's name is the user's own.
 */
export function commentAskRefusal(engine: Engine, agent: string): string {
  const tail = "gets none of ZumiBot's to-do tools, so it can't answer comments on a card."
  switch (engine) {
    case 'claude':
      return `${agent} ${tail}` // never today
    case 'codex':
      return `${agent} runs on Codex, which ${tail}` // never today
    case 'agy':
      return `${agent} runs on Antigravity and ${tail}` // never today
    case 'ollama':
      return `${agent} runs on Ollama and ${tail}`
    case 'grok':
      return `${agent} runs on Grok and ${tail}` // never today
    case 'acp':
      return `${agent} is an ACP agent and ${tail}` // never today
    case 'ag-ui':
      return `${agent} is a remote agent and ${tail}`
    case 'local':
      return `${agent} runs on a local model and ${tail}`
    default:
      return assertNever(engine)
  }
}

/**
 * The `unguarded` notice: codex (or `engine`) never confirmed ZumiBot's hooks, so a turn runs without them (see ChatService). It names only
 * what that run lost: the vault guard, the agent's API keys (granted ones only, and they ride only beside the guard) and the
 * pause hook, after which a Pause lands only when the reply ends. `member` is a room member's display name. Fixed text.
 */
export function unguardedNoticeText(o: { vault: boolean; keys: boolean; pause: boolean; member?: string; engine?: Engine }): string {
  const reply = o.member === undefined ? 'this reply' : `${o.member}'s reply`
  const lost = [...(o.vault ? ['the vault guard'] : []), ...(o.vault && o.keys ? ["the agent's API keys"] : [])]
  const head = `${ENGINE_LABEL[o.engine ?? 'codex']} didn't confirm ZumiBot's hooks, so`
  if (lost.length)
    return `${head} ${reply} runs without ${lost.join(' or ')}${o.pause ? ', and Pause takes effect only when it ends' : ''}.`
  return o.pause ? `${head} Pause takes effect only when ${reply} ends.` : `${head} ${reply} runs without them.`
}
