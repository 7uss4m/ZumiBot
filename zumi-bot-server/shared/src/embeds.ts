// Website embeds (see the website embed design spec): types, limits and input rules shared by the server and the page.
import { SPEND_CAP_MAX, capUsd, parseSpendCap } from './spendCaps'

/** One website embed, stored in embeds.json. */
export interface Embed {
  id: string // internal id
  publicKey: string // 'pk_' + 22 url-safe random chars; in the script tag; rotatable
  name: string // shown in the sidebar and settings
  agent: string // a Claude agent name; renamed with the agent
  folder: string // absolute, must exist; the only thing the agent can read
  origins: string[] // exact origins; 1..20; https only (http://localhost only under a dev hook)
  enabled: boolean
  greeting?: string // first bubble text, client-side, never sent to the agent
  title?: string // bubble header, default the agent's display name
  color?: string // accent, #rrggbb
  dailyCapUsd: number // required, parseSpendCap rules
  visitorDailyCapUsd: number // default 0.50
  visitorDailyMessages: number // default 30
  createdAt: number
  agentMissing?: true // the agent was deleted: the embed is off until another agent is chosen
}

/** What an editor sends: the owner's fields, without what the server assigns. */
export type EmbedInput = Omit<Embed, 'id' | 'publicKey' | 'createdAt' | 'agentMissing'>

/** One line of a visitor's chat as the widget shows it. */
export interface VisitorItem {
  id: string
  role: 'visitor' | 'agent' | 'support'
  text: string
  at: number
}

/** What the widget's `config` call gets: the look, and whether the assistant is taking messages (not tripped by a cap). */
export interface EmbedPublicConfig {
  title: string
  greeting?: string
  /** Always a #rrggbb: the embed's own color, else its agent's, else the default (embedLook.ts `resolveAccent`). */
  accent: string
  /** The widget's soft surfaces, text and icon in a light and a dark theme (embedLook.ts `embedTones`): all #rrggbb. */
  tint: string
  ink: string
  glyph: string
  tintDark: string
  inkDark: string
  glyphDark: string
  open: boolean
}

/** What Settings › Website lists: an embed, the tag to paste, and today's spend. */
export type EmbedView = Embed & {
  scriptTag: string
  spentTodayUsd: number
  trippedToday: boolean // the day cap stopped it; it opens again by itself tomorrow
  /** The folder holds a symlink (checked to a bounded size): `Grep` and `Glob` can follow it out of the folder. Absent: none seen. */
  linkedFolder?: true
}

/** A reason visitors may not reach the embed as the owner expects; shown, never blocking. */
export type EmbedWarning = 'tailnet' | 'internalTls' | 'noProxyIp'

/** Where this server can host embeds: `local` cannot (visitors cannot reach it). */
export interface EmbedHostStatus {
  mode: 'vps' | 'local'
  origin: string | null
  warnings: EmbedWarning[]
}

/** The line the owner pastes into their page. */
export const embedScriptTag = (origin: string, publicKey: string): string =>
  `<script src="${origin}/embed.js" data-embed="${publicKey}" async></script>`

export const EMBED_DEFAULTS = {
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30,
  ipWindowMs: 600_000,
  ipMax: 20,
  textMax: 2000,
  bodyMax: 8192,
  turnMs: 120_000,
  running: 3,
  waiting: 20,
  chatQueue: 3,
  idleMs: 30 * 86_400_000,
  historyPage: 50
} as const

/** What a visitor reads (and what the agent is told when it asks for a tool). Exact copy: tests and the widget match it. */
export const EMBED_COPY = {
  cap: "The assistant isn't available right now. Please try again later.",
  busy: "We're busy right now, please try again in a minute.",
  timeout: 'Sorry, that took too long.',
  error: 'Sorry, something went wrong. Please try again.',
  humanAsked: "We've let the team know.",
  denied: 'Not available here'
} as const

const PUBLIC_KEY = /^pk_[A-Za-z0-9_-]{22}$/
const VISITOR_ID = /^[A-Za-z0-9_-]{22}$/

export const isPublicKey = (s: unknown): s is string => typeof s === 'string' && PUBLIC_KEY.test(s)
export const isVisitorId = (s: unknown): s is string => typeof s === 'string' && VISITOR_ID.test(s)
/** All a log may show of a key or visitor id. */
export const shortId = (s: string): string => s.slice(0, 4)

const ORIGINS_MAX = 20
const NAME_MAX = 80
const TITLE_MAX = 80
const GREETING_MAX = 500
const MESSAGES_MAX = 100_000
const COLOR = /^#[0-9a-fA-F]{6}$/
// POSIX or Windows absolute; the server checks the folder exists, this side has no filesystem.
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/

/** Exact origin only: normalised by URL, https, or http://localhost:<port> when the dev hook is on. */
function originOk(o: unknown, httpLocalhost: boolean): o is string {
  if (typeof o !== 'string') return false
  let u: URL
  try {
    u = new URL(o)
  } catch {
    return false
  }
  if (u.origin !== o) return false
  if (u.protocol === 'https:') return true
  return httpLocalhost && u.protocol === 'http:' && u.hostname === 'localhost' && u.port !== ''
}

// The messages are what Settings › Website shows beside a field (the page checks with this same function), so they read as
// UI copy, not as API field names.
function text(v: unknown, label: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string') throw new Error(`The ${label} must be text`)
  const t = v.trim()
  if (t.length > max) throw new Error(`The ${label} is longer than ${max} characters`)
  return t === '' ? undefined : t
}

function required(v: unknown, label: string, max: number, ask: string): string {
  const t = text(v, label, max)
  if (!t) throw new Error(ask)
  return t
}

const CAP_ASK = `above $0 and up to ${capUsd(SPEND_CAP_MAX)}`

/** Checks an embed an editor sends. Throws an Error naming the bad field. */
export function parseEmbedInput(raw: unknown, o: { httpLocalhost: boolean }): EmbedInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The embed must be an object')
  const r = raw as Record<string, unknown>

  const name = required(r.name, 'name', NAME_MAX, 'Enter a name')
  const agent = required(r.agent, 'agent', 200, 'Choose an agent')
  const folder = required(r.folder, 'folder', 4096, "Enter the folder's full path")
  if (!ABSOLUTE.test(folder)) throw new Error('The folder must be a full path, like /srv/docs')

  if (!Array.isArray(r.origins) || r.origins.length < 1 || r.origins.length > ORIGINS_MAX)
    throw new Error(`Add 1 to ${ORIGINS_MAX} allowed sites`)
  if (!r.origins.every((x) => originOk(x, o.httpLocalhost)))
    throw new Error('Allowed sites must be exact https addresses like https://example.com')
  const origins = [...new Set(r.origins as string[])]

  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') throw new Error('On must be true or false')

  const dailyCapUsd = parseSpendCap(r.dailyCapUsd)
  if (dailyCapUsd === null) throw new Error(`Enter a daily spend cap ${CAP_ASK}`)
  let visitorDailyCapUsd: number = EMBED_DEFAULTS.visitorDailyCapUsd
  if (r.visitorDailyCapUsd !== undefined) {
    const c = parseSpendCap(r.visitorDailyCapUsd)
    if (c === null) throw new Error(`Enter a per-visitor daily cap ${CAP_ASK}`)
    visitorDailyCapUsd = c
  }
  let visitorDailyMessages: number = EMBED_DEFAULTS.visitorDailyMessages
  if (r.visitorDailyMessages !== undefined) {
    const m = r.visitorDailyMessages
    if (typeof m !== 'number' || !Number.isInteger(m) || m < 1 || m > MESSAGES_MAX)
      throw new Error(`Enter a whole number of messages from 1 to ${MESSAGES_MAX.toLocaleString('en-US')}`)
    visitorDailyMessages = m
  }

  const greeting = text(r.greeting, 'greeting', GREETING_MAX)
  const title = text(r.title, 'title', TITLE_MAX)
  const color = text(r.color, 'color', 7)
  if (color !== undefined && !COLOR.test(color)) throw new Error('The color must look like #3b82f6')

  return {
    name,
    agent,
    folder,
    origins,
    enabled: r.enabled ?? true,
    ...(greeting !== undefined ? { greeting } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(color !== undefined ? { color } : {}),
    dailyCapUsd,
    visitorDailyCapUsd,
    visitorDailyMessages
  }
}
