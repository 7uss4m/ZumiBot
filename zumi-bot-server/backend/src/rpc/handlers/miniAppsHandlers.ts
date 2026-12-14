import {
  isMiniAppRefreshEvery,
  MINIAPP_ASK_PROMPT_MAX,
  type MiniAppFormat,
  type MiniAppPinInput,
  type MiniAppRefreshEvery,
  type MiniAppTrust,
  type MiniAppUpdateInput
} from '@zumibot/shared/miniApps'
import type { MiniAppShareTheme } from '@zumibot/shared/miniAppShare'
import { isShareTtl } from '@zumibot/shared/share'
import { TRIGGER_BODY_MAX } from '@zumibot/shared/workflows'
import { bool, finite, str, strMax, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type MiniAppsHandlerDeps = Pick<
  HandlerDeps,
  'miniAppStore' | 'miniAppBridge' | 'miniAppRefresh' | 'miniAppsChanged' | 'miniAppDataChanged' | 'miniAppShare'
> & {
  chats?: Pick<HandlerDeps['chats'], 'get' | 'loadItems'>
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const VALID_FORMATS = new Set<MiniAppFormat>(['html', 'jsx', 'tsx'])

function safeId(v: unknown, what: string): string {
  const s = str(v, what)
  if (!SAFE_ID.test(s)) throw new TypeError(`${what} must be a valid mini-app id`)
  return s
}

function optSafeId(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined
  return safeId(v, what)
}

function plainObject(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError(`${what} must be an object`)
  return v as Record<string, unknown>
}

function optNullableStr(v: unknown, what: string): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  return str(v, what)
}

function parseFormat(v: unknown): MiniAppFormat {
  const f = str(v, 'format')
  if (!VALID_FORMATS.has(f as MiniAppFormat)) throw new TypeError("format must be 'html', 'jsx', or 'tsx'")
  return f as MiniAppFormat
}

function parseTrust(v: unknown): MiniAppTrust {
  const o = plainObject(v, 'trust')
  const out: MiniAppTrust = {}
  if (o.sendPromptChatIds !== undefined) out.sendPromptChatIds = strings(o.sendPromptChatIds, 'trust.sendPromptChatIds')
  if (o.runWorkflowIds !== undefined) out.runWorkflowIds = strings(o.runWorkflowIds, 'trust.runWorkflowIds')
  if (o.askChatIds !== undefined) out.askChatIds = strings(o.askChatIds, 'trust.askChatIds')
  return out
}

function parsePinInput(raw: unknown): MiniAppPinInput {
  const o = plainObject(raw, 'input')
  const chatId = optNullableStr(o.chatId, 'chatId')
  const messageId = optNullableStr(o.messageId, 'messageId')
  const cwd = optNullableStr(o.cwd, 'cwd')
  return {
    title: str(o.title, 'title'),
    format: parseFormat(o.format),
    code: str(o.code, 'code'),
    ...(chatId !== undefined ? { chatId } : {}),
    ...(messageId !== undefined ? { messageId } : {}),
    ...(cwd !== undefined ? { cwd } : {})
  }
}

function parseUpdateInput(raw: unknown): MiniAppUpdateInput {
  const o = plainObject(raw, 'patch')
  const out: MiniAppUpdateInput = {}
  if (o.title !== undefined) out.title = str(o.title, 'title')
  if (o.format !== undefined) out.format = parseFormat(o.format)
  if (o.code !== undefined) out.code = str(o.code, 'code')
  if (o.chatId !== undefined) out.chatId = o.chatId === null ? null : str(o.chatId, 'chatId')
  if (o.messageId !== undefined) out.messageId = o.messageId === null ? null : str(o.messageId, 'messageId')
  if (o.cwd !== undefined) out.cwd = o.cwd === null ? null : str(o.cwd, 'cwd')
  if (o.trust !== undefined) out.trust = parseTrust(o.trust)
  if (o.lastOpenedAt !== undefined) out.lastOpenedAt = o.lastOpenedAt === null ? null : finite(o.lastOpenedAt, 'lastOpenedAt')
  return out
}

function storeOf(d: MiniAppsHandlerDeps): NonNullable<HandlerDeps['miniAppStore']> {
  if (!d.miniAppStore) throw new Error('Mini-apps are not available')
  return d.miniAppStore
}

function bridgeOf(d: MiniAppsHandlerDeps): NonNullable<HandlerDeps['miniAppBridge']> {
  if (!d.miniAppBridge) throw new Error('Mini-apps are not available')
  return d.miniAppBridge
}

function refreshOf(d: MiniAppsHandlerDeps): NonNullable<HandlerDeps['miniAppRefresh']> {
  if (!d.miniAppRefresh) throw new Error('Mini-app refresh is not available')
  return d.miniAppRefresh
}

const THEME_TOKENS_MAX = 400
const THEME_TOKEN_CHARS = 400

function shareOf(d: MiniAppsHandlerDeps): NonNullable<HandlerDeps['miniAppShare']> {
  if (!d.miniAppShare) throw new Error('Sharing apps is not available')
  return d.miniAppShare
}

function parseTheme(v: unknown): MiniAppShareTheme {
  const o = plainObject(v, 'theme')
  const raw = plainObject(o.tokens, 'theme.tokens')
  const entries = Object.entries(raw)
  if (entries.length > THEME_TOKENS_MAX) throw new TypeError('theme.tokens has too many entries')
  const tokens: Record<string, string> = {}
  for (const [k, val] of entries) {
    if (k.length > 100 || typeof val !== 'string' || val.length > THEME_TOKEN_CHARS)
      throw new TypeError('theme.tokens must map names to short strings')
    tokens[k] = val
  }
  return { tokens, dark: bool(o.dark, 'theme.dark') }
}

function parseShareOptions(v: unknown): { reviewId: string; ttl: import('@zumibot/shared/share').ShareTtl; theme: MiniAppShareTheme } {
  const o = plainObject(v, 'options')
  if (!isShareTtl(o.ttl)) throw new TypeError('ttl must be 1h, 1d, 7d or 30d')
  return { reviewId: str(o.reviewId, 'reviewId'), ttl: o.ttl, theme: parseTheme(o.theme) }
}

function parseRefreshEvery(v: unknown): MiniAppRefreshEvery | null {
  if (v === null) return null
  if (!isMiniAppRefreshEvery(v)) throw new TypeError("every must be '15m', '1h', '6h', 'daily', or null")
  return v
}

/** The miniapps:* RPC methods: pinned Mini-Apps CRUD, per-app state, and bridge actions. */
export function createMiniAppsHandlers(d: MiniAppsHandlerDeps): AreaHandlers {
  return {
    'miniapps:list': async () => {
      const list = await storeOf(d).list()
      return d.miniAppRefresh?.reconcileList ? d.miniAppRefresh.reconcileList(list) : list
    },
    'miniapps:pin': async (raw) => {
      const parsed = parsePinInput(raw)
      // Derive `createdBy` authoritatively on the server so clients cannot spoof creator ownership.
      let createdBy = parsed.createdBy
      if (parsed.chatId && d.chats) {
        const chat = await d.chats.get(parsed.chatId)
        if (chat) {
          if (!chat.group) {
            createdBy = { chatId: chat.id, agent: chat.agentName }
          } else if (parsed.messageId) {
            const items = await d.chats.loadItems(chat.id)
            const msg = items.find((item) => item.id === parsed.messageId)
            const author = msg && 'agent' in msg && typeof msg.agent === 'string' && msg.agent ? msg.agent : null
            if (author) createdBy = { chatId: chat.id, agent: author }
          }
        }
      }
      const app = await storeOf(d).pin({ ...parsed, ...(createdBy ? { createdBy } : {}) })
      d.miniAppsChanged?.()
      return app
    },
    'miniapps:update': async (id, patch) => {
      const appId = safeId(id, 'id')
      const parsed = parseUpdateInput(patch)
      const updated = await storeOf(d).update(appId, parsed)
      if (!updated) throw new Error('Mini-app not found')
      d.miniAppsChanged?.()
      return updated
    },
    'miniapps:remove': async (id) => {
      const appId = safeId(id, 'id')
      const existing = await storeOf(d).get(appId)
      // Links and their documents go before the record does.
      await d.miniAppShare?.revokeApp(appId)
      if (existing) await d.miniAppRefresh?.cleanupForRemovedApp(existing)
      const removed = await storeOf(d).remove(appId)
      if (removed) d.miniAppsChanged?.()
    },
    'miniapps:getState': async (id) => {
      const state = await storeOf(d).getState(safeId(id, 'id'))
      return state && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : {}
    },
    'miniapps:setState': (id, state) => storeOf(d).setState(safeId(id, 'id'), plainObject(state, 'state')),
    'miniapps:getData': (id) => storeOf(d).getData(safeId(id, 'id')),
    'miniapps:setData': async (id, value) => {
      const appId = safeId(id, 'id')
      if (value === undefined) throw new TypeError('data must be JSON-serializable or null')
      const feed = await storeOf(d).setData(appId, value)
      d.miniAppDataChanged?.({ id: appId, updatedAt: feed ? feed.updatedAt : null })
      return feed
    },
    'miniapps:readFile': (raw) => {
      const o = plainObject(raw, 'request')
      const appId = optSafeId(o.appId, 'appId')
      const chatId = o.chatId === undefined || o.chatId === null ? undefined : str(o.chatId, 'chatId')
      const path = str(o.path, 'path')
      return bridgeOf(d).readFile({
        ...(appId !== undefined ? { appId } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        path
      })
    },
    'miniapps:sendPrompt': (raw) => {
      const o = plainObject(raw, 'request')
      const appId = optSafeId(o.appId, 'appId')
      const chatId = str(o.chatId, 'chatId')
      if (!chatId.trim()) throw new TypeError('chatId must not be empty')
      const prompt = str(o.prompt, 'prompt')
      if (!prompt.trim()) throw new TypeError('prompt must not be empty')
      const trusted = bool(o.trusted, 'trusted')
      return bridgeOf(d).sendPrompt({
        ...(appId !== undefined ? { appId } : {}),
        chatId,
        prompt,
        trusted
      })
    },
    'miniapps:runWorkflow': (raw) => {
      const o = plainObject(raw, 'request')
      const appId = optSafeId(o.appId, 'appId')
      const workflow = str(o.workflow, 'workflow')
      if (!workflow.trim()) throw new TypeError('workflow must not be empty')
      const input = o.input === undefined || o.input === null ? undefined : strMax(o.input, 'input', TRIGGER_BODY_MAX)
      const trusted = bool(o.trusted, 'trusted')
      return bridgeOf(d).runWorkflow({
        ...(appId !== undefined ? { appId } : {}),
        workflow,
        ...(input !== undefined ? { input } : {}),
        trusted
      })
    },
    'miniapps:confirmAsk': (raw) => {
      const o = plainObject(raw, 'request')
      const appId = optSafeId(o.appId, 'appId')
      const chatId = o.chatId === undefined || o.chatId === null ? undefined : str(o.chatId, 'chatId')
      const prompt = strMax(o.prompt, 'prompt', MINIAPP_ASK_PROMPT_MAX)
      if (!prompt.trim()) throw new TypeError('prompt must not be empty')
      return bridgeOf(d).confirmAsk({
        ...(appId !== undefined ? { appId } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        prompt
      })
    },
    'miniapps:ask': (raw) => {
      const o = plainObject(raw, 'request')
      const appId = optSafeId(o.appId, 'appId')
      const chatId = o.chatId === undefined || o.chatId === null ? undefined : str(o.chatId, 'chatId')
      const prompt = strMax(o.prompt, 'prompt', MINIAPP_ASK_PROMPT_MAX)
      if (!prompt.trim()) throw new TypeError('prompt must not be empty')
      const trusted = bool(o.trusted, 'trusted')
      const confirmToken = o.confirmToken === undefined || o.confirmToken === null ? undefined : str(o.confirmToken, 'confirmToken')
      return bridgeOf(d).ask({
        ...(appId !== undefined ? { appId } : {}),
        ...(chatId !== undefined ? { chatId } : {}),
        prompt,
        trusted,
        ...(confirmToken !== undefined ? { confirmToken } : {})
      })
    },
    'miniapps:setRefresh': (id, every, timeZone) => {
      const appId = safeId(id, 'id')
      const cadence = parseRefreshEvery(every)
      const tz = timeZone === undefined || timeZone === null ? undefined : str(timeZone, 'timeZone')
      return refreshOf(d).setRefresh(appId, cadence, tz)
    },
    'miniapps:refreshNow': (id) => refreshOf(d).refreshNow(safeId(id, 'id')),
    'miniapps:reviewShare': (id) => shareOf(d).reviewShare(safeId(id, 'id')),
    'miniapps:share': (id, o) => {
      const { reviewId, ttl, theme } = parseShareOptions(o)
      return shareOf(d).share(safeId(id, 'id'), { reviewId, ttl, theme })
    },
    'miniapps:shares': async (id) => shareOf(d).list(safeId(id, 'id')),
    'miniapps:revokeShare': (linkId) => shareOf(d).revoke(str(linkId, 'linkId')),
    'miniapps:resumeShare': (linkId, o) => {
      const opts = plainObject(o, 'options')
      return shareOf(d).resumeShare(str(linkId, 'linkId'), { reviewId: str(opts.reviewId, 'reviewId'), theme: parseTheme(opts.theme) })
    },
    'miniapps:resumeData': (id) => shareOf(d).resumeData(safeId(id, 'id')),
    'miniapps:reportError': async (id, message) => {
      const appId = safeId(id, 'id')
      if (message !== null && typeof message !== 'string') throw new TypeError('message must be a string or null')
      // Capped by the store; a widget that throws in a loop still writes only when the text changes.
      return storeOf(d).setError(appId, message)
    }
  }
}
