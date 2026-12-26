import type { Handlers } from './handlers/deps'
import type { ConnHandlers } from './hub'

// The owner-only guard (docs/architecture/website-embed.md): a website visitor's chat is an ordinary stored chat tagged
// `meta.embed`, so every RPC method that takes a chat id refuses it here, unless it is on EMBED_ALLOWED. The guard wraps the
// map the hub serves (app.ts); internal callers of the unwrapped handlers (channels, Night Shift) are not users' RPC.

export const EMBED_REFUSED = 'Not available in a website chat'

/** Where a method keeps its chat id: argument `arg` (after the connection, for a connection method), or its `prop` property (`scope.chatId`: one level in). */
export interface ChatArg {
  arg: number
  prop?: 'chatId' | 'scope.chatId'
}

const first: ChatArg = { arg: 0 }
const second: ChatArg = { arg: 1 }
const inFirst: ChatArg = { arg: 0, prop: 'chatId' }
const inSecond: ChatArg = { arg: 1, prop: 'chatId' }
const inScope: ChatArg = { arg: 0, prop: 'scope.chatId' }

const firstOf = (...methods: string[]): [string, ChatArg][] => methods.map((m) => [m, first])

/** Every method that takes a chat id, and where. Each refuses a website chat unless it is on EMBED_ALLOWED. */
export const CHAT_ARG: Readonly<Record<string, ChatArg>> = Object.freeze(
  Object.fromEntries([
    ...firstOf(
      'chats:setMembers',
      'teleport:options',
      'teleport:check',
      'teleport:move',
      'teleport:bringBack',
      'teleport:cancel',
      'teleport:unlock',
      'chats:setRole',
      'chats:items',
      'chats:send',
      'chats:edit',
      'chats:resend',
      'chats:switchVersion',
      'chats:fork',
      'chats:outline',
      'chats:branchTree',
      'chats:branchItems',
      'chats:showBranch',
      'chats:summarizeRoom',
      'chats:cancelSummary',
      'chats:cloneRoom',
      'chats:summarizeChat',
      'chats:continueChat',
      'chats:continueOn',
      'chats:compact',
      'chats:setModel',
      'chats:setPermissionMode',
      'chats:allowBlocked',
      'chats:setEffort',
      'chats:setCheck',
      'chats:stopGoal',
      'chats:cancelResume',
      'chats:continueNow',
      'chats:later',
      'chats:laterCancel',
      'chats:laterNow',
      'chats:sendTask',
      'chats:dropTask',
      'chats:answer',
      'chats:answerQuestions',
      'chats:answerPlan',
      'chats:answerPeerReply',
      'chats:stop',
      'chats:handBack',
      'chats:pause',
      'chats:resume',
      'chats:rename',
      'chats:renameWithAi',
      'chats:react',
      'chats:markUnread',
      'chats:catchUp',
      'chats:rewrite',
      'chats:archive',
      'chats:setMuted',
      'chats:gitStatus',
      'chats:gitChanges',
      'chats:gitDiff',
      'chats:gitStage',
      'chats:gitUnstage',
      'chats:gitDiscard',
      'chats:gitCommit',
      'chats:gitCommitMessage',
      'chats:tour',
      'chats:tourStart',
      'chats:tourCancel',
      'chats:remove',
      'autopilot:start',
      'btw:ask',
      'btw:follow',
      'btw:list',
      'btw:stop',
      'btw:again',
      'screen:answer',
      'tab:answer',
      'input:answer',
      'vault:answer',
      'dispatch:list',
      'dispatch:get',
      'xray:get',
      'lineage:files',
      'lineage:file',
      'files:list',
      'files:restore',
      'files:revertPreview',
      'files:revert',
      'media:resolve',
      'ratings:list',
      'ratings:set',
      'whiteboard:get',
      'whiteboard:save',
      'whiteboard:apply',
      'shares:create',
      'shares:list',
      'processes:list',
      'processes:logs',
      'processes:stop',
      'processes:restart',
      'processes:forget',
      'processes:run',
      'picks:list',
      'picks:reshoot',
      'picks:replace',
      'github:draftPr',
      'github:createPr',
      'github:refreshPr',
      'github:sendCheck',
      'terminal:list',
      'terminal:open',
      'terminal:run', // the last two are connection methods: the id follows the connection
      'channels:link',
      'channels:unlink',
      'todos:list',
      'workflows:runFromChat'
    ),
    ['todos:add', second],
    ['attempts:keep', second],
    ['notify:presence', second], // (connection, device, chat, ...)
    ['todos:create', inFirst],
    ['miniapps:pin', inFirst],
    ['miniapps:update', inSecond],
    ['miniapps:readFile', inFirst],
    ['miniapps:sendPrompt', inFirst],
    ['miniapps:runWorkflow', inFirst],
    ['miniapps:confirmAsk', inFirst],
    ['miniapps:ask', inFirst],
    // A guest invite for a website visitor's chat would hand the visitor's words to someone else; invites:list takes the scope itself.
    ['invites:create', inScope],
    ['invites:list', inFirst]
  ])
)

/**
 * What the owner may still do in a website chat: read it, mark it unread, mute it, rename it, archive it, delete it, stop a
 * running turn, hand it back to its agent, and open it (presence marks it read). `chats:send` is not here: on a website chat it
 * is routed to the owner's reply (`EmbedHuman.ownerSend`), never to the handler that would start an agent turn.
 */
export const EMBED_ALLOWED: ReadonlySet<string> = new Set([
  'chats:items',
  'chats:stop',
  'chats:handBack',
  'chats:rename',
  'chats:archive',
  'chats:setMuted',
  'chats:markUnread',
  'chats:remove',
  'notify:presence'
])

/** Areas where no method takes a chat id. A new area must be put here or in CHAT_ARG/NO_CHAT_METHODS (the test fails until it is). */
export const NO_CHAT_AREAS: ReadonlySet<string> = new Set([
  'agents',
  'app',
  'approvals',
  'attachments',
  'audit',
  'liveVoice',
  'autoskill',
  'backup',
  'browsers',
  'desktops',
  'connectors',
  'coach',
  'diagnostics',
  'embeds',
  'extensions',
  'fs',
  'inbox',
  'isolation',
  'jev',
  'local',
  'memory',
  'nightShift',
  'packs',
  'peers',
  'proof',
  'recordings',
  'remembering',
  'reminders',
  'routines',
  'sections',
  'sidebar',
  'twin',
  'update',
  'usage',
  'voice',
  'webpick',
  'welcome',
  'wrapped'
])

const verbs = (area: string, ...v: string[]): string[] => v.map((x) => `${area}:${x}`)

/** The methods of the other areas that take no chat id (the rest of those areas are in CHAT_ARG). */
export const NO_CHAT_METHODS: ReadonlySet<string> = new Set([
  ...verbs('chats', 'list', 'create', 'createVoice', 'createGroup', 'turnCosts', 'turnEtas', 'pending', 'search', 'conflicts'),
  ...verbs('autopilot', 'list', 'answerSpec', 'answerPlan', 'control', 'dismissReport', 'readSpec', 'saveSpec'),
  ...verbs('vault', 'status', 'keyFile', 'list', 'reveal', 'save', 'delete', 'removeApproval', 'reset'),
  ...verbs('processes', 'counts'),
  ...verbs('previews', 'list', 'enter', 'makePublic', 'revoke', 'qr'),
  ...verbs('terminal', 'availability', 'setEnabled', 'counts', 'attach', 'detach', 'input', 'resize', 'close'),
  ...verbs(
    'channels',
    'status',
    'setToken',
    'removeToken',
    'setRun',
    'setSharedCards',
    'setNotify',
    'setQuietHours',
    'pairStart',
    'pairCancel',
    'unpair',
    'setAgents'
  ),
  ...verbs(
    'todos',
    'board',
    'assignees',
    'check',
    'remove',
    'restore',
    'edit',
    'assign',
    'answer',
    'reply',
    'move',
    'setFolder',
    'setPriority',
    'setParent',
    'setNightAttempts',
    'comment',
    'editComment',
    'deleteComment'
  ),
  ...verbs('attempts', 'start', 'cancel'),
  ...verbs(
    'workflows',
    'list',
    'getRun',
    'save',
    'remove',
    'history',
    'version',
    'duplicate',
    'setEnabled',
    'run',
    'stop',
    'continueCap',
    'retry',
    'approve',
    'testStep',
    'checkMail',
    'draftWebhook',
    'dropDraft',
    'webhook',
    'newSecret',
    'approvals'
  ),
  ...verbs(
    'miniapps',
    'list',
    'remove',
    'getState',
    'setState',
    'getData',
    'setData',
    'setRefresh',
    'refreshNow',
    'reportError',
    'reviewShare',
    'share',
    'shares',
    'revokeShare',
    'resumeShare',
    'resumeData'
  ),
  ...verbs('shares', 'revoke'),
  ...verbs('invites', 'revoke'),
  ...verbs('github', 'state'),
  ...verbs(
    'notify',
    'status',
    'enable',
    'refresh',
    'disable',
    'remove',
    'setPrefs',
    'setFollowsQuiet',
    'quietHours',
    'setQuietHours',
    'test',
    'state'
  )
])

/** Methods that name a chat but are deliberately not guarded, and why. Each is the owner's own read or note, steering no agent. */
export const UNGUARDED_CHAT_REFS: Readonly<Record<string, string>> = Object.freeze({
  'reminders:add': "the owner's own reminder about a message; it fires a notice to the owner",
  'reminders:edit': "the owner's own reminder about a message",
  'usage:query': 'the owner reads what a chat cost'
})

type IsEmbed = (chatId: string) => boolean | Promise<boolean>

/** The owner's reply in a website chat (HumanMode.ownerSend): what `chats:send` becomes there. */
export interface EmbedHuman {
  ownerSend(chatId: string, text: string): Promise<void>
}

type Route = (args: unknown[]) => Promise<unknown>

/**
 * `chats:send(chatId, text, attachmentIds, replyTo, messageId, command, steer, picks)` on a website chat: the owner answers as Support
 * team. Plain text only, so a file, a quote, a `/` command or a picked element is refused, not dropped quietly.
 */
const ownerReply =
  (human: EmbedHuman): Route =>
  async (args) => {
    const [chatId, text, files, replyTo, , command, , picks] = args
    const some = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null)
    if (typeof text !== 'string') throw new TypeError('text must be a string')
    if (some(files) || some(replyTo) || some(command) || some(picks)) throw new Error(EMBED_REFUSED)
    await human.ownerSend(chatId as string, text)
    return 'sent'
  }

export function chatIdOf(args: unknown[], at: ChatArg): string | null {
  const v = args[at.arg]
  if (at.prop === undefined) return typeof v === 'string' ? v : null
  let at1: unknown = v
  for (const key of at.prop.split('.')) {
    if (typeof at1 !== 'object' || at1 === null) return null
    at1 = (at1 as Record<string, unknown>)[key]
  }
  return typeof at1 === 'string' ? at1 : null
}

/**
 * The same functions, with each method that takes a chat id refusing a website chat first (EMBED_REFUSED), unless allowed.
 * An id that is no string or names no chat passes through: the handler refuses it as before. `isEmbed` rejecting rejects the
 * call, so a store that cannot answer never lets one through.
 */
function guard<F extends (...args: never[]) => Promise<unknown>>(
  fns: Record<string, F>,
  isEmbed: IsEmbed,
  /** Arguments to skip: a connection method's first argument is the connection. */
  skip: number,
  /** Methods that do something else on a website chat instead of being refused (their arguments after `skip`). */
  routes: Readonly<Record<string, Route>> = {}
): Record<string, F> {
  const out: Record<string, F> = {}
  for (const [name, fn] of Object.entries(fns)) {
    const at = Object.hasOwn(CHAT_ARG, name) ? CHAT_ARG[name] : undefined
    if (!at || EMBED_ALLOWED.has(name)) {
      out[name] = fn
      continue
    }
    const wrapped = async (...args: unknown[]): Promise<unknown> => {
      const id = chatIdOf(args.slice(skip), at)
      if (id !== null && (await isEmbed(id))) {
        const route = Object.hasOwn(routes, name) ? routes[name] : undefined
        if (!route) throw new Error(EMBED_REFUSED)
        return route(args.slice(skip))
      }
      return (fn as unknown as (...a: unknown[]) => Promise<unknown>)(...args)
    }
    out[name] = wrapped as unknown as F
  }
  return out
}

export const guardEmbedChats = (handlers: Handlers, isEmbed: IsEmbed, human?: EmbedHuman): Handlers =>
  guard(handlers, isEmbed, 0, human ? { 'chats:send': ownerReply(human) } : {})

/** For the methods that get the connection first (`terminal:open`, `notify:presence`). */
export const guardEmbedConn = (handlers: ConnHandlers, isEmbed: IsEmbed): ConnHandlers => guard(handlers, isEmbed, 1)
