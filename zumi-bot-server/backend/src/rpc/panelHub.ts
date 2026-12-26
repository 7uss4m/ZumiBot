import type { WebSocket } from 'ws'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { ChatMeta } from '@zumibot/shared/types'
import type { PickChip } from '@zumibot/shared/picks'
import { parseTabOffer, type TabOffer } from '@zumibot/shared/webTab'
import { isEmbedChat } from '../core/embeds/embedChats'
import { str } from './args'
import { CHAT_ARG, chatIdOf, EMBED_REFUSED } from './embedGuard'
import type { Handlers } from './handlers'
import { createHub, type ConnHandlers } from './hub'

// The side panel's own hub (docs/architecture/chrome-extension.md). A paired browser holds a token that lives for months, so it does
// not get the owner's session: what is not on these lists does not exist for it, a new method included.

const names = (area: string, verbs: string): string[] => verbs.split(' ').map((v) => `${area}:${v}`)

export const PANEL_METHODS: ReadonlySet<string> = new Set([
  // What the page draws itself from.
  ...names('app', 'mode claudeStatus getTheme getAccent getSuggestedReplies lastFolder gitFolder'),
  // The one write to the server's settings: three switches of look and feel, nothing an agent or the machine acts on.
  ...names('app', 'getUiPrefs setUiPrefs'),
  ...names('agents', 'list codexInfo agyInfo grokInfo engineCommands'),
  ...names('sidebar', 'get'),
  // Reading chats and writing in them.
  ...names('chats', 'list items pending search turnEtas turnCosts create send stop pause resume later laterCancel laterNow'),
  ...names('chats', 'sendTask dropTask cancelResume continueNow edit resend switchVersion react markUnread compact'),
  // What an agent waits for, and how it runs.
  ...names('chats', 'answer answerQuestions answerPlan allowBlocked setModel setEffort setPermissionMode'),
  ...names('approvals', 'list suggest'),
  ...names('tab', 'answer'),
  ...names('attachments', 'discard stageRef'),
  ...names('media', 'resolve')
])

/** Presence only: a chat read in the panel is read. The panel is no notification device. */
export const PANEL_CONN_METHODS: ReadonlySet<string> = new Set(['notify:presence'])

export const PANEL_EVENTS: ReadonlySet<RpcEvent['event']> = new Set([
  'chats:push',
  'chats:turnEta',
  'chats:turnCost',
  'agents:changed',
  'sidebar:changed',
  'approvals:changed',
  'app:suggestedReplies',
  'app:uiPrefs'
])

/** What the hub does with the tab beside the panel (core/webtab/). */
export interface PanelTabs {
  offer(chatId: string, messageId: string, tab: TabOffer & { connId: string }): void
  drop(chatId: string, messageId: string): void
  result(connId: string, id: string, result: unknown): boolean
  ended(connId: string, key: string, code: 'stopped' | 'closed' | 'moved'): void
}

/**
 * The methods that need the socket they came on: a message's tab is bound to it, so its commands go to no other browser and no
 * other browser answers them. The owner's hub has none of these.
 */
export function panelTabHandlers(send: Handlers[string] | undefined, tabs: PanelTabs): ConnHandlers {
  return {
    ...(send
      ? {
          'chats:send': async (conn, ...args: unknown[]) => {
            const plain = args.slice(0, 8),
              raw = args[8]
            if (raw === undefined || raw === null) return send(...plain)
            const tab = parseTabOffer(raw)
            if (!tab) throw new Error('Bad tab')
            const chatId = str(args[0], 'chatId'),
              messageId = str(args[4], 'messageId')
            tabs.offer(chatId, messageId, { ...tab, connId: conn.id })
            try {
              return await send(...plain)
            } catch (error) {
              tabs.drop(chatId, messageId)
              throw error
            }
          }
        }
      : {}),
    'webtab:result': async (conn, id, result) => tabs.result(conn.id, str(id, 'id'), result),
    'webtab:ended': async (conn, key, code) => {
      if (code !== 'stopped' && code !== 'closed' && code !== 'moved') throw new TypeError('Bad code')
      tabs.ended(conn.id, str(key, 'key'), code)
    }
  }
}

export const PANEL_TEXT = { folder: 'Open ZumiBot to start a chat in another folder.' }

type Get = (chatId: string) => Promise<ChatMeta | null>

export interface PanelHubDeps {
  /** The owner's handlers, guarded for website chats as the main hub's are. */
  handlers: Handlers
  connHandlers: ConnHandlers
  chat: Get
  lastFolders(): Promise<Record<string, string>>
  record(chatId: string, element: unknown): Promise<PickChip>
  discard(chatId: string, ids: unknown): Promise<void>
  /** Whether the browser is still paired. */
  isValid(browserId: string): Promise<boolean>
  onDisconnect?(connId: string): void
  tabs?: PanelTabs
  pingMs?: number
  closeGraceMs?: number
}

export function panelHandlers(d: Pick<PanelHubDeps, 'handlers' | 'chat' | 'lastFolders' | 'record' | 'discard'>): Handlers {
  const out: Handlers = {}
  for (const name of PANEL_METHODS) {
    const fn = Object.hasOwn(d.handlers, name) ? d.handlers[name] : undefined
    if (!fn) continue
    const at = Object.hasOwn(CHAT_ARG, name) ? CHAT_ARG[name] : undefined
    // Stricter than the owner's guard: a website visitor's chat is not here at all.
    out[name] = at
      ? async (...args) => {
          const id = chatIdOf(args, at)
          if (id !== null && isEmbedChat(await d.chat(id))) throw new Error(EMBED_REFUSED)
          return fn(...args)
        }
      : fn
  }
  // A path from a paired browser could point an agent at any folder: only one the owner chose for that agent, or a fresh one.
  const known = async (cwd: unknown, agent?: string): Promise<boolean> => {
    const folders = await d.lastFolders()
    return agent === undefined ? Object.values(folders).includes(cwd as string) : Object.hasOwn(folders, agent) && folders[agent] === cwd
  }
  const { 'chats:create': create, 'app:gitFolder': gitFolder, 'chats:list': list } = out
  if (create)
    out['chats:create'] = async (agent, cwd) => {
      if (cwd !== null && !(await known(cwd, str(agent, 'agentName')))) throw new Error(PANEL_TEXT.folder)
      return create(agent, cwd)
    }
  if (gitFolder)
    out['app:gitFolder'] = async (cwd) => {
      if (!(await known(cwd))) throw new Error(PANEL_TEXT.folder)
      return gitFolder(cwd)
    }
  if (list) out['chats:list'] = async () => ((await list()) as ChatMeta[]).filter((c) => !isEmbedChat(c))
  out['webpick:record'] = (chatId, element) => d.record(str(chatId, 'chatId'), element)
  out['webpick:discard'] = (chatId, ids) => d.discard(str(chatId, 'chatId'), ids)
  return out
}

export interface PanelHub {
  attach(ws: WebSocket, browserId: string): void
  /** The owner's event, for the panels: dropped unless listed, and for a website visitor's chat. */
  broadcast(e: RpcEvent): void
  /** One panel's socket; false when it is gone. */
  sendTo(connId: string, e: RpcEvent): boolean
  closeBrowser(browserId: string): void
  drain(): void
  closeAll(code: number): void
  dispose(): void
}

export function createPanelHub(d: PanelHubDeps): PanelHub {
  const conn: ConnHandlers = {}
  for (const name of PANEL_CONN_METHODS) if (Object.hasOwn(d.connHandlers, name)) conn[name] = d.connHandlers[name]!
  const handlers = panelHandlers(d)
  if (d.tabs) Object.assign(conn, panelTabHandlers(handlers['chats:send'], d.tabs))
  const hub = createHub(handlers, {
    pingMs: d.pingMs,
    closeGraceMs: d.closeGraceMs,
    isValid: d.isValid,
    connHandlers: conn,
    onDisconnect: d.onDisconnect
  })
  // Whose chat it is never changes, so it is asked once. In order: the items feed counts what it sends.
  const website = new Map<string, boolean>()
  let tail: Promise<void> = Promise.resolve()

  return {
    attach: (ws, browserId) => void hub.attach(ws, browserId),
    broadcast(e) {
      if (hub.size() === 0 || !PANEL_EVENTS.has(e.event)) return
      const chatId = (e.payload as { chatId?: unknown } | null)?.chatId
      tail = tail.then(async () => {
        if (typeof chatId === 'string') {
          let hidden = website.get(chatId)
          if (hidden === undefined) {
            const meta = await d.chat(chatId).catch(() => null)
            hidden = isEmbedChat(meta)
            if (meta) website.set(chatId, hidden)
          }
          if (hidden) return
        }
        hub.broadcast(e)
      })
    },
    sendTo: (connId, e) => hub.sendTo(connId, e),
    closeBrowser: (browserId) => hub.closeSession(browserId),
    drain: () => hub.drain(),
    closeAll: (code) => hub.closeAll(code),
    dispose: () => hub.dispose()
  }
}
