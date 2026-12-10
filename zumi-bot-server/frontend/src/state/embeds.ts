// Pure rules for the website embed UI: Settings › Website's form, and how visitor chats sit in the sidebar and the chat view.
import { displayName } from '@zumibot/shared/agentName'
import { isArchived } from '@zumibot/shared/archive'
import { EMBED_DEFAULTS, parseEmbedInput, shortId } from '@zumibot/shared/embeds'
import type { EmbedHostStatus, EmbedInput, EmbedView, EmbedWarning } from '@zumibot/shared/embeds'
import { engineOfAgent } from '@zumibot/shared/engine'
import { capUsd, parseSpendCap } from '@zumibot/shared/spendCaps'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'

type Visitor = Pick<ChatMeta, 'id' | 'embed' | 'updatedAt'>

/** The plain chats, and the website visitors' chats newest activity first: those never share a list. */
export function splitEmbedChats<T extends Visitor>(chats: readonly T[]): { plain: T[]; website: T[] } {
  const plain: T[] = []
  const website: T[] = []
  for (const c of chats) (c.embed ? website : plain).push(c)
  website.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { plain, website }
}

/** What a visitor is called everywhere: the sidebar row, a chat's header, a search hit. */
export const visitorLabel = (embed: { visitorId: string }): string => `Visitor ${shortId(embed.visitorId)}`

export interface WebsiteRow<T> {
  chat: T
  label: string // "Visitor ab12": all of the visitor id a screen may show
  site: string | null // the embed's name; null once the embed is deleted
}

/** The Website section's rows, in the order given, those a search matches (label, site name or title) when there is one. */
export function websiteRows<T extends Pick<ChatMeta, 'embed' | 'title'>>(
  chats: readonly T[],
  names: Readonly<Record<string, string>>,
  query: string
): WebsiteRow<T>[] {
  const q = query.trim().toLowerCase()
  const rows: WebsiteRow<T>[] = []
  for (const chat of chats) {
    if (!chat.embed) continue
    const label = visitorLabel(chat.embed)
    const site = names[chat.embed.embedId] ?? null
    if (q === '' || `${label} ${site ?? ''} ${chat.title}`.toLowerCase().includes(q)) rows.push({ chat, label, site })
  }
  return rows
}

/**
 * A website visitor's chat: not a plain chat, so the page offers none of what the server refuses it (side panels, Export, Edit,
 * commands, pickers; embedGuard.ts). What the owner may do in one is the support bar (`supportBar`): the one place that decision lives.
 */
export const isWebsiteChat = (chat: Pick<ChatMeta, 'embed'>): boolean => chat.embed !== undefined

/** The id the per-chat side panel reads (to-dos, files, processes, ...) may use: none for a chat the server refuses them for. */
export const chatPanelId = (chat: Pick<ChatMeta, 'id' | 'embed'> | null | undefined): string | null =>
  chat && !isWebsiteChat(chat) ? chat.id : null

export const UNARCHIVE_TO_REPLY = 'Unarchive this chat to reply'

export interface SupportBar {
  /** The owner is answering as Support team: no agent turn runs. */
  human: boolean
  /** An archived chat takes no reply (the visitor's page no longer reaches it): the box is left out. */
  archived: boolean
  banner: string
  placeholder: string
  /** The Hand back button's text, or null when the agent is the one answering (nothing to hand back). */
  handBack: string | null
}

/**
 * What the owner sees in place of the composer in a website chat: a plain-text box for the support reply and, while they are the
 * one answering, the way back to the agent. The first reply switches to human mode (the server stops a running turn).
 */
export function supportBar(chat: Pick<ChatMeta, 'embed' | 'agentName' | 'archivedAt' | 'unarchivedAt'>): SupportBar {
  const human = chat.embed?.human !== undefined
  if (isArchived(chat)) return { human, archived: true, banner: `${UNARCHIVE_TO_REPLY}.`, placeholder: '', handBack: null }
  return {
    human,
    archived: false,
    banner: human ? "You're answering. Visitors see your replies as Support team." : 'Visitors see your replies as Support team.',
    placeholder: 'Reply as Support team',
    handBack: human ? `Hand back to ${displayName(chat.agentName)}` : null
  }
}

/**
 * Who a user item in a chat is from, when it is not the owner themselves: a website chat's support reply (the owner's own words
 * to the visitor, which would otherwise look like the visitor's bubble). Null for any other message.
 */
export const userSenderLabel = (item: { by?: 'support' }): string | null => (item.by === 'support' ? 'Support team · you' : null)

/** Why a support reply cannot go (the same rule the server applies, so the owner hears it before pressing Send), or null. */
export function supportReplyProblem(text: string): string | null {
  const t = text.trim()
  if (t === '') return 'Write a message first'
  if (t.length > EMBED_DEFAULTS.textMax) return `Keep it to ${EMBED_DEFAULTS.textMax} characters or fewer`
  return null
}

/** An embed as an editor sends it back: its own fields, without what the server assigns. */
export const inputOf = (e: EmbedInput): EmbedInput => ({
  name: e.name,
  agent: e.agent,
  folder: e.folder,
  origins: e.origins,
  enabled: e.enabled,
  ...(e.greeting !== undefined ? { greeting: e.greeting } : {}),
  ...(e.title !== undefined ? { title: e.title } : {}),
  ...(e.color !== undefined ? { color: e.color } : {}),
  dailyCapUsd: e.dailyCapUsd,
  visitorDailyCapUsd: e.visitorDailyCapUsd,
  visitorDailyMessages: e.visitorDailyMessages
})

export type ArchivedMenuItem = 'unarchive' | 'popout' | 'copyLink' | 'export' | 'delete'

/**
 * The Archived list's row menu. A website chat has no Export: it shares through `shares:create`, which the server refuses for
 * one. (Mute is not in this menu for any chat.)
 */
export const archivedMenuItems = (chat: Pick<ChatMeta, 'embed'>): ArchivedMenuItem[] =>
  isWebsiteChat(chat) ? ['unarchive', 'popout', 'copyLink', 'delete'] : ['unarchive', 'popout', 'copyLink', 'export', 'delete']

/** What the form holds: text for everything an input edits. */
export interface EmbedDraft {
  name: string
  agent: string
  folder: string
  origins: string // one per line
  enabled: boolean
  greeting: string
  title: string
  color: string
  dailyCapUsd: string
  visitorDailyCapUsd: string
  visitorDailyMessages: string
}

export const emptyDraft = (agent: string): EmbedDraft => ({
  name: '',
  agent,
  folder: '',
  origins: '',
  enabled: true,
  greeting: '',
  title: '',
  color: '',
  dailyCapUsd: '',
  visitorDailyCapUsd: EMBED_DEFAULTS.visitorDailyCapUsd.toFixed(2),
  visitorDailyMessages: String(EMBED_DEFAULTS.visitorDailyMessages)
})

export const draftOf = (e: EmbedInput): EmbedDraft => ({
  name: e.name,
  agent: e.agent,
  folder: e.folder,
  origins: e.origins.join('\n'),
  enabled: e.enabled,
  greeting: e.greeting ?? '',
  title: e.title ?? '',
  color: e.color ?? '',
  dailyCapUsd: String(e.dailyCapUsd),
  visitorDailyCapUsd: String(e.visitorDailyCapUsd),
  visitorDailyMessages: String(e.visitorDailyMessages)
})

/** An amount from its text; NaN when unreadable, so the shared check reports it instead of this side hiding it. */
const amount = (s: string): number => parseSpendCap(s) ?? Number.NaN
const count = (s: string): number => Number(s.trim())

/** What the editor sends for a draft: lines to origins, text to numbers, empty optional fields left out. */
export function draftInput(d: EmbedDraft): Partial<EmbedInput> {
  const optional = (k: 'greeting' | 'title' | 'color'): Partial<EmbedInput> => (d[k].trim() === '' ? {} : { [k]: d[k].trim() })
  return {
    name: d.name.trim(),
    agent: d.agent,
    folder: d.folder.trim(),
    origins: d.origins
      .split('\n')
      .map((o) => o.trim())
      .filter((o) => o !== ''),
    enabled: d.enabled,
    ...optional('greeting'),
    ...optional('title'),
    ...optional('color'),
    dailyCapUsd: amount(d.dailyCapUsd),
    // Blank means the default: left out, so the shared rule fills it in.
    ...(d.visitorDailyCapUsd.trim() === '' ? {} : { visitorDailyCapUsd: amount(d.visitorDailyCapUsd) }),
    ...(d.visitorDailyMessages.trim() === '' ? {} : { visitorDailyMessages: count(d.visitorDailyMessages) })
  }
}

// What parseEmbedInput needs the other fields to be, so a probe fails only on the field under test.
const BASE: EmbedInput = {
  name: 'x',
  agent: 'x',
  folder: '/x',
  origins: ['https://x.example'],
  enabled: true,
  dailyCapUsd: 1,
  visitorDailyCapUsd: 1,
  visitorDailyMessages: 1
}

const CHECKED = [
  'name',
  'agent',
  'folder',
  'origins',
  'dailyCapUsd',
  'visitorDailyCapUsd',
  'visitorDailyMessages',
  'greeting',
  'title',
  'color'
] as const

/**
 * One message per bad field, each the one parseEmbedInput throws for it (the rules live there, never copied here): the input
 * is probed one field at a time against a valid base. An `http://localhost` origin passes here; only a server with the dev
 * hook accepts it, and a save the server refuses shows that message.
 */
export function embedFormErrors(input: Partial<EmbedInput>): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const field of CHECKED) {
    try {
      parseEmbedInput({ ...BASE, [field]: input[field] }, { httpLocalhost: true })
    } catch (e) {
      errors[field] = e instanceof Error ? e.message : String(e)
    }
  }
  return errors
}

/** The agents an embed may use: ones that load, run on Claude and are the owner's own (not a built-in one). */
export const agentChoices = (agents: readonly AgentSummary[]): AgentSummary[] =>
  agents.filter((a) => !a.builtIn && a.error === null && engineOfAgent(a) === 'claude')

/** "$0.12 of $5.00 today": a list row's spend against the embed's day cap. */
export const spendLine = (v: Pick<EmbedView, 'spentTodayUsd' | 'dailyCapUsd' | 'trippedToday'>): string =>
  `${capUsd(v.spentTodayUsd)} of ${capUsd(v.dailyCapUsd)} today${v.trippedToday ? ', stopped until tomorrow' : ''}`

/** The note under a list row whose folder holds a symlink, or null. */
export const linkNote = (v: Pick<EmbedView, 'linkedFolder'>): string | null =>
  v.linkedFolder
    ? 'This folder holds a link. Search can follow it out of the folder, so visitors may reach files outside it: remove it.'
    : null

export const LOCAL_NOTE = 'Needs a VPS or Tailscale-served server'

const WARNING_TEXT: Record<EmbedWarning, string> = {
  tailnet: 'This server has a Tailscale address: visitors can reach it only if Tailscale Funnel is on.',
  internalTls: "This server uses an internal certificate: visitors' browsers won't trust it.",
  noProxyIp:
    'Every request reaches this server from one address, so per-visitor IP limits are off. The per-site and server-wide limits still hold.'
}

/** The notes above the list: why Local cannot host an embed, or what may keep visitors from reaching a VPS. */
export const hostNotes = (s: EmbedHostStatus): string[] => (s.mode === 'local' ? [LOCAL_NOTE] : s.warnings.map((w) => WARNING_TEXT[w]))
