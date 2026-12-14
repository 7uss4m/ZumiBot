import { ROUTINE_NAME_MAX, type RoutineInput, type Schedule } from './routines'

/** Supported Mini-App source formats inside ```` ```miniapp ```` code fences. */
export type MiniAppFormat = 'html' | 'jsx' | 'tsx'

/** Supported automatic refresh cadences for a pinned Mini-App's quiet routine. */
export type MiniAppRefreshEvery = '15m' | '1h' | '6h' | 'daily'

/** Quiet routine binding stored on a pinned Mini-App when automatic refresh is enabled. */
export interface MiniAppRefresh {
  routineId: string
  every: MiniAppRefreshEvery
}

export const MINIAPP_REFRESH_OPTIONS: readonly MiniAppRefreshEvery[] = ['15m', '1h', '6h', 'daily']

/** Scoped bridge permissions granted to a pinned Mini-App. */
export interface MiniAppTrust {
  sendPromptChatIds?: string[]
  runWorkflowIds?: string[]
  askChatIds?: string[]
}

/** Originating chat and agent recorded at pin time so only the creator owns automatic `miniapps_set_data`. */
export interface MiniAppCreator {
  chatId: string
  agent: string
}

/** A Mini-App pinned by the user and stored in `<dataDir>/miniapps.json`. */
export interface PinnedMiniApp {
  id: string
  title: string
  format: MiniAppFormat
  code: string
  chatId: string | null
  messageId: string | null
  cwd: string | null
  createdBy?: MiniAppCreator
  // On a hub (docs/architecture/hub.md): the label of the paired server whose chat `chatId` is; absent, this server's.
  peer?: string
  trust: MiniAppTrust
  refresh?: MiniAppRefresh
  // What a refresh run does to rebuild the data feed, written by the agent (`miniapps_set_refresh`).
  refreshHow?: string
  // The widget's last runtime or compile error, reported by an open view; cleared when the code changes.
  lastError?: MiniAppError
  createdAt: number
  updatedAt: number
  lastOpenedAt: number | null
}

export interface MiniAppError {
  message: string
  at: number
}

/** Input accepted when pinning a new Mini-App. */
export interface MiniAppPinInput {
  title: string
  format: MiniAppFormat
  code: string
  chatId?: string | null
  messageId?: string | null
  cwd?: string | null
  createdBy?: MiniAppCreator
  peer?: string
}

/** Fields accepted when updating an existing pinned Mini-App. */
export interface MiniAppUpdateInput {
  title?: string
  format?: MiniAppFormat
  code?: string
  chatId?: string | null
  messageId?: string | null
  cwd?: string | null
  trust?: MiniAppTrust
  refresh?: MiniAppRefresh | null
  refreshHow?: string | null
  lastOpenedAt?: number | null
}

/** Scoped UTF-8 file read outcome returned by `miniapps:readFile`. */
export type MiniAppReadFileResult = { ok: true; content: string; size: number; name: string } | { ok: false; error: string }

/** Result returned after a confirmed/trusted `zumi.sendPrompt` submission. */
export interface MiniAppSendPromptResult {
  chatId: string
  messageId: string
}

/** Data feed payload persisted by agents/routines for a pinned Mini-App (`miniapps-data/<id>.json`). */
export interface MiniAppDataFeed {
  value: unknown
  updatedAt: number
}

/** Event payload broadcast when a pinned Mini-App's data feed changes or is cleared. */
export interface MiniAppDataChanged {
  id: string
  updatedAt: number | null
}

/** Result returned after a confirmed/trusted `zumi.runWorkflow` start. */
export interface MiniAppRunWorkflowResult {
  runId: string
  workflowId: string
}

/** Result returned after a confirmed/trusted `zumi.ask` side question. */
export interface MiniAppAskResult {
  answer: string
}

// The page every mini-app iframe loads: a srcdoc frame would inherit the app page's `script-src 'self'` and run no script.
/** One app a turn changed, as it is named now. */
export interface MiniAppTouched {
  id: string
  title: string
}

/**
 * What a turn did to the pinned Mini-Apps, shown under its reply. An app sits in one list only, the first that fits:
 * created, then edited (code or title), then data (feed written or cleared), then refresh (schedule set or turned off).
 */
export interface MiniAppTouch {
  created: MiniAppTouched[]
  edited: MiniAppTouched[]
  data: MiniAppTouched[]
  refresh: (MiniAppTouched & { every: MiniAppRefreshEvery | null })[]
}

export type MiniAppTouchKind = 'created' | 'edited' | 'data' | 'refresh'

const TOUCH_ORDER: readonly MiniAppTouchKind[] = ['created', 'edited', 'data', 'refresh']

export const emptyMiniAppTouch = (): MiniAppTouch => ({ created: [], edited: [], data: [], refresh: [] })

/**
 * Adds one change to `t` in place. A later change to an app already listed under an earlier kind only renames it there
 * (an app made this turn and then fed is "created"); a later kind's entry moves up when an earlier kind comes after it.
 */
export function addMiniAppTouch(t: MiniAppTouch, kind: MiniAppTouchKind, app: MiniAppTouched, every?: MiniAppRefreshEvery | null): void {
  const rank = TOUCH_ORDER.indexOf(kind)
  const at = TOUCH_ORDER.findIndex((k) => t[k].some((a) => a.id === app.id))
  if (at >= 0 && at <= rank) {
    const k = TOUCH_ORDER[at]!
    if (k === 'refresh') t.refresh = t.refresh.map((a) => (a.id === app.id ? { ...app, every: every ?? null } : a))
    else t[k] = t[k].map((a) => (a.id === app.id ? { ...a, title: app.title } : a))
    return
  }
  if (at >= 0) {
    const k = TOUCH_ORDER[at]!
    if (k === 'refresh') t.refresh = t.refresh.filter((a) => a.id !== app.id)
    else t[k] = t[k].filter((a) => a.id !== app.id)
  }
  if (kind === 'refresh') t.refresh.push({ ...app, every: every ?? null })
  else t[kind].push({ ...app })
}

export const miniAppTouchEmpty = (t: MiniAppTouch): boolean => t.created.length + t.edited.length + t.data.length + t.refresh.length === 0

export const MINIAPP_FRAME_PATH = '/miniapp-frame'
/** postMessage channel between the app page and a mini-app frame (bootstrap and running widget). */
export const MINIAPP_CHANNEL = 'zumibot-miniapp'
export const MINIAPP_CODE_MAX = 200 * 1024
export const MINIAPP_STATE_MAX = 256 * 1024
export const MINIAPP_DATA_MAX = 512 * 1024
export const MINIAPP_FILE_MAX = 5 * 1024 * 1024
export const MINIAPP_APPS_MAX = 100
export const MINIAPP_TITLE_MAX = 100
export const MINIAPP_ASK_PROMPT_MAX = 4000
export const MINIAPP_ASK_ANSWER_MAX = 64 * 1024
export const MINIAPP_ASK_TIMEOUT_MS = 3 * 60 * 1000
export const MINIAPP_REFRESH_HOW_MAX = 2000
export const MINIAPP_ERROR_MAX = 2000

/** MCP server and tool names exposed to agents for pinned Mini-App inspection and live updates. */
export const MINIAPP_SERVER = 'zumibot_miniapps'
export const MINIAPP_TOOL_PREFIX = `mcp__${MINIAPP_SERVER}__`
export const MINIAPP_LIST_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_list`
export const MINIAPP_GET_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_get`
export const MINIAPP_SET_DATA_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_set_data`
export const MINIAPP_UPDATE_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_update`
export const MINIAPP_CREATE_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_create`
export const MINIAPP_SET_REFRESH_TOOL = `${MINIAPP_TOOL_PREFIX}miniapps_set_refresh`
export const MINIAPP_READ_TOOLS: readonly string[] = [MINIAPP_LIST_TOOL, MINIAPP_GET_TOOL]
export const MINIAPP_TOOLS: readonly string[] = [
  MINIAPP_LIST_TOOL,
  MINIAPP_GET_TOOL,
  MINIAPP_CREATE_TOOL,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_UPDATE_TOOL,
  MINIAPP_SET_REFRESH_TOOL
]
export const MINIAPP_PROBE_REFUSAL = 'Not available in a scheduled check'

const WRITE_TOOL_RE = /^(Write|Edit|MultiEdit|NotebookEdit|Bash|ApplyPatch)(?:\(|$)|^\*$/

/**
 * Appends built-in Mini-App MCP tools to an agent's explicit `tools:` list (once each).
 * Narrow/read-only tool lists without a write tool only receive `miniapps_list` and `miniapps_get`.
 */
export function withMiniAppTools(tools: string[] | null): string[] | null {
  if (tools === null) return null
  const hasWriteTool = tools.some((t) => WRITE_TOOL_RE.test(t.trim()))
  const toAdd = hasWriteTool ? MINIAPP_TOOLS : MINIAPP_READ_TOOLS
  return [...tools.filter((t) => !toAdd.includes(t)), ...toAdd]
}

/** The new app's id from a `miniapps_create` tool result (`{"ok":true,"id":...}`), or null. */
export function createdMiniAppId(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as { ok?: unknown; id?: unknown }
    return parsed.ok === true && typeof parsed.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(parsed.id) ? parsed.id : null
  } catch {
    return null
  }
}

/** True for Mini-App agent tools that must always prompt with an approval card and never be remembered (new code, a new schedule). */
export const isMiniAppConfirmOnly = (toolName: string): boolean => toolName === MINIAPP_UPDATE_TOOL || toolName === MINIAPP_SET_REFRESH_TOOL

const MINIAPP_LANG_RE = /^miniapp(?:\s+([\s\S]*))?$/
const SECRET_DIRS = new Set(['.git', '.ssh', '.gnupg'])
const SECRET_EXACT = new Set(['.env', '.npmrc', '.netrc', '.pypirc', '.dockercfg'])
const SECRET_EXTS = ['.pem', '.key', '.p12', '.pfx']
const SECRET_PREFIXES = ['id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa', 'credentials']

function clampTitle(raw: string): string | null {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (!trimmed) return null
  return trimmed.length > MINIAPP_TITLE_MAX ? trimmed.slice(0, MINIAPP_TITLE_MAX) : trimmed
}

/** Parses a fenced block info string such as `miniapp html title="Sales CSV Explorer"`. */
export function parseMiniAppInfo(info: string): { format: MiniAppFormat; title: string | null } | null {
  const match = MINIAPP_LANG_RE.exec(info.trim())
  if (!match) return null

  const rest = (match[1] ?? '').trim()
  let format: MiniAppFormat = 'html'
  let title: string | null = null

  if (rest) {
    const formatMatch = /^(html|jsx|tsx)(?=\s|$)/i.exec(rest)
    if (formatMatch) {
      format = formatMatch[1]!.toLowerCase() as MiniAppFormat
    }
    const afterFormat = formatMatch ? rest.slice(formatMatch[0].length).trim() : rest
    const titleMatch = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(afterFormat)
    if (titleMatch) {
      title = clampTitle(titleMatch[1] ?? titleMatch[2] ?? titleMatch[3] ?? '')
    }
  }

  return { format, title }
}

/** Extracts and trims `<title>...</title>` text from HTML, returning null when absent or blank. */
export function extractHtmlTitle(html: string): string | null {
  const match = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i.exec(html)
  if (!match) return null
  return clampTitle(match[1]!)
}

/** Returns true when a relative path points into `.git`/secret directories or matches secret/key file patterns. */
export function isSecretPath(relPath: string): boolean {
  const parts = relPath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.')
  if (parts.length === 0) return false
  for (const seg of parts) {
    if (SECRET_DIRS.has(seg.toLowerCase())) return true
  }
  const base = parts[parts.length - 1]!.toLowerCase()
  if (SECRET_EXACT.has(base) || base.startsWith('.env.')) return true
  if (SECRET_EXTS.some((ext) => base.endsWith(ext))) return true
  if (SECRET_PREFIXES.some((prefix) => base.startsWith(prefix))) return true
  return false
}

/** Returns true when `trust` allows `sendPrompt` for `chatId`. */
export function hasTrustedChat(trust: MiniAppTrust, chatId: string): boolean {
  return trust.sendPromptChatIds?.includes(chatId) ?? false
}

/** Returns true when `trust` allows `runWorkflow` for `workflowId`. */
export function hasTrustedWorkflow(trust: MiniAppTrust, workflowId: string): boolean {
  return trust.runWorkflowIds?.includes(workflowId) ?? false
}

/** Returns true when `trust` allows `ask` for `chatId`. */
export function hasTrustedAskChat(trust: MiniAppTrust, chatId: string): boolean {
  return trust.askChatIds?.includes(chatId) ?? false
}

function grantTrustId(existing: readonly string[] | undefined, id: string): string[] {
  if (!existing) return [id]
  return existing.includes(id) ? [...existing] : [...existing, id]
}

function revokeTrustId(existing: readonly string[] | undefined, id: string): string[] | undefined {
  if (!existing) return undefined
  const next = existing.filter((item) => item !== id)
  return next.length > 0 ? next : undefined
}

/** Returns a copy of `trust` with `chatId` granted for `sendPrompt`. */
export function grantTrustedChat(trust: MiniAppTrust, chatId: string): MiniAppTrust {
  return { ...trust, sendPromptChatIds: grantTrustId(trust.sendPromptChatIds, chatId) }
}

/** Returns a copy of `trust` with `workflowId` granted for `runWorkflow`. */
export function grantTrustedWorkflow(trust: MiniAppTrust, workflowId: string): MiniAppTrust {
  return { ...trust, runWorkflowIds: grantTrustId(trust.runWorkflowIds, workflowId) }
}

/** Returns a copy of `trust` with `chatId` granted for `ask`. */
export function grantTrustedAskChat(trust: MiniAppTrust, chatId: string): MiniAppTrust {
  return { ...trust, askChatIds: grantTrustId(trust.askChatIds, chatId) }
}

/** Returns a copy of `trust` with `chatId` removed from `sendPromptChatIds`. */
export function revokeTrustedChat(trust: MiniAppTrust, chatId: string): MiniAppTrust {
  const nextIds = revokeTrustId(trust.sendPromptChatIds, chatId)
  const out: MiniAppTrust = { ...trust }
  if (nextIds) out.sendPromptChatIds = nextIds
  else delete out.sendPromptChatIds
  return out
}

/** Returns a copy of `trust` with `workflowId` removed from `runWorkflowIds`. */
export function revokeTrustedWorkflow(trust: MiniAppTrust, workflowId: string): MiniAppTrust {
  const nextIds = revokeTrustId(trust.runWorkflowIds, workflowId)
  const out: MiniAppTrust = { ...trust }
  if (nextIds) out.runWorkflowIds = nextIds
  else delete out.runWorkflowIds
  return out
}

/** Returns a copy of `trust` with `chatId` removed from `askChatIds`. */
export function revokeTrustedAskChat(trust: MiniAppTrust, chatId: string): MiniAppTrust {
  const nextIds = revokeTrustId(trust.askChatIds, chatId)
  const out: MiniAppTrust = { ...trust }
  if (nextIds) out.askChatIds = nextIds
  else delete out.askChatIds
  return out
}

/** Truncates `text` so its UTF-8 encoding does not exceed `maxBytes`, never splitting a code point. */
export function capUtf8Bytes(text: string, maxBytes: number): string {
  const enc = new TextEncoder()
  if (enc.encode(text).length <= maxBytes) return text
  let bytes = 0
  let end = 0
  for (const ch of text) {
    const len = enc.encode(ch).length
    if (bytes + len > maxBytes) break
    bytes += len
    end += ch.length
  }
  return text.slice(0, end)
}

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

export function isMiniAppRefreshEvery(v: unknown): v is MiniAppRefreshEvery {
  return v === '15m' || v === '1h' || v === '6h' || v === 'daily'
}

/** Maps a Mini-App refresh cadence to its routine `Schedule`. */
export function refreshEveryToSchedule(every: MiniAppRefreshEvery): Schedule {
  switch (every) {
    case '15m':
      return { freq: 'custom', cron: '*/15 * * * *' }
    case '1h':
      return { freq: 'hourly', minute: 0, days: [...ALL_DAYS] }
    case '6h':
      return { freq: 'custom', cron: '0 */6 * * *' }
    case 'daily':
      return { freq: 'daily', time: '09:00', days: [...ALL_DAYS] }
  }
}

/** Inverse mapping from a routine `Schedule` back to a Mini-App refresh cadence, or null if unrelated. */
export function scheduleToRefreshEvery(schedule: Schedule): MiniAppRefreshEvery | null {
  if (schedule.freq === 'custom') {
    const cron = schedule.cron.trim()
    if (cron === '*/15 * * * *') return '15m'
    if (cron === '0 */6 * * *') return '6h'
    return null
  }
  if (schedule.freq === 'hourly' && schedule.minute === 0 && schedule.days.length === 7) return '1h'
  if (schedule.freq === 'daily' && schedule.time === '09:00' && schedule.days.length === 7) return 'daily'
  return null
}

/** Builds a quiet `RoutineInput` bound to `app.chatId` whose prompt asks the source agent to update `miniapps_set_data`. */
export function buildMiniAppRefreshRoutineInput(o: {
  app: Pick<PinnedMiniApp, 'id' | 'title' | 'chatId' | 'refresh' | 'refreshHow' | 'peer'>
  every: MiniAppRefreshEvery
  timeZone: string
}): RoutineInput {
  if (!o.app.chatId) throw new Error('Refresh requires a source chat')
  const rawName = `Refresh ${o.app.title}`.trim()
  const name = rawName.length > ROUTINE_NAME_MAX ? rawName.slice(0, ROUTINE_NAME_MAX) : rawName
  const how = o.app.refreshHow?.trim()
  const prompt = [
    `Refresh the live data feed for the pinned Mini-App "${o.app.title}" (id: ${o.app.id}).`,
    how ? `How: ${how}` : 'Gather the latest data the app shows (miniapps_get gives its code and current feed).',
    `Then call miniapps_set_data with id "${o.app.id}" and the full JSON payload, in the same shape as the current feed.`,
    'When the data feed is updated, end quietly with WATCH: same.'
  ].join(' ')
  return {
    id: o.app.refresh?.routineId ?? null,
    name,
    enabled: true,
    timeZone: o.timeZone || 'UTC',
    trigger: { kind: 'schedule', schedule: refreshEveryToSchedule(o.every) },
    // A paired server's chat: the hub times the routine and that server runs it (hub routines).
    target: { kind: 'chat', chatId: o.app.chatId, ...(o.app.peer ? { peer: o.app.peer } : {}) },
    prompt,
    command: null,
    limitPolicy: 'skip',
    missedPolicy: 'skip',
    sessionPolicy: 'continue',
    quiet: true,
    endsAt: null
  }
}
