/** Scoped invites: let a guest into one chat, room or agent over /guest/ws and reach nothing else. */

import { DISPATCH_TOOLS, HANDBACK_TOOL } from './dispatch'
import { PLAN_TOOL, parsePlan } from './plans'
import { QUESTION_TOOL } from './questions'
import { isShareToken, isShareTtl, SHARE_TTL_MS, type ShareTtl } from './share'
import type { ChatItem, ChatMeta, ChatPush } from './types'

export { isShareTtl, SHARE_TTL_MS, type ShareTtl }

export type InviteScope = { kind: 'chat'; chatId: string } | { kind: 'agent'; agent: string }

export interface Invite {
  id: string
  tokenHash: string
  scope: InviteScope
  guestName: string
  createdAt: number
  expiresAt: number
  spendCapUsd: number | null
  spentUsd: number
  allowPlans: boolean
  revokedAt?: number
}

export interface InviteView extends Omit<Invite, 'tokenHash'> {
  title: string
}

export interface InviteCreate {
  scope: InviteScope
  guestName: string
  ttl: ShareTtl
  spendCapUsd: number | null
  allowPlans: boolean
}

export interface GuestMe {
  guestName: string
  scope: 'chat' | 'agent'
  title: string
  expiresAt: number
  allowPlans: boolean
}

export interface GuestChat {
  id: string
  title: string
  running: boolean
  paused: boolean
  updatedAt: number
}

export type GuestPush =
  | { chatId: string; kind: 'delta'; text: string }
  | { chatId: string; kind: 'items'; items: ChatItem[]; clearStreaming: boolean }
  | { chatId: string; kind: 'waiting'; waiting: boolean }
  | { chatId: string; kind: 'chat'; chat: GuestChat }

export const INVITE_MAX = 50
export const GUEST_CHATS_MAX = 20
export const GUEST_NAME_MAX = 40
export const INVITE_ROUTE = '/invite/'
export const GUEST_PAGE = '/guest'
export const GUEST_WS = '/guest/ws'
export const GUEST_COOKIE = 'cb_guest'
/** Over https the guest cookie takes a __Host- name, so a preview subdomain cannot plant one (see sessionCookieName). */
export const guestCookieName = (secure: boolean): string => (secure ? `__Host-${GUEST_COOKIE}` : GUEST_COOKIE)
export const INVITE_GONE_TEXT = 'This link has expired or was revoked.'

const WAITING_APPROVAL_TEXT = 'Waiting for the owner to approve a step'
const GUEST_ERROR_TEXT = 'Something went wrong.'
// sha256 hex digest: prevents raw tokens or malformed strings in invites.json from validating.
const HASH_RE = /^[0-9a-f]{64}$/
// Control, line/paragraph separators and zero-width characters: they spoof or hide names in the owner's UI.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200d\ufeff]/

function isValidName(v: unknown): v is string {
  if (typeof v !== 'string' || CONTROL.test(v)) return false
  const t = v.trim()
  return t.length >= 1 && t.length <= GUEST_NAME_MAX
}

function isInviteScope(v: unknown): v is InviteScope {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const s = v as Record<string, unknown>
  if (s.kind === 'chat') return typeof s.chatId === 'string' && s.chatId.length > 0
  if (s.kind === 'agent') return typeof s.agent === 'string' && s.agent.length > 0
  return false
}

export function isInvite(v: unknown): v is Invite {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    o.id.length > 0 &&
    typeof o.tokenHash === 'string' &&
    HASH_RE.test(o.tokenHash) &&
    isInviteScope(o.scope) &&
    isValidName(o.guestName) &&
    typeof o.createdAt === 'number' &&
    Number.isFinite(o.createdAt) &&
    typeof o.expiresAt === 'number' &&
    Number.isFinite(o.expiresAt) &&
    (o.spendCapUsd === null || (typeof o.spendCapUsd === 'number' && Number.isFinite(o.spendCapUsd) && o.spendCapUsd >= 0)) &&
    typeof o.spentUsd === 'number' &&
    Number.isFinite(o.spentUsd) &&
    o.spentUsd >= 0 &&
    typeof o.allowPlans === 'boolean' &&
    (o.revokedAt === undefined || (typeof o.revokedAt === 'number' && Number.isFinite(o.revokedAt)))
  )
}

/** The token an /invite/ path names, or null. */
export function parseInvitePath(pathname: string): string | null {
  if (!pathname.startsWith(INVITE_ROUTE)) return null
  const t = pathname.slice(INVITE_ROUTE.length)
  return isShareToken(t) ? t : null
}

export function guestName(v: unknown): string {
  if (!isValidName(v)) throw new TypeError('guestName must be 1-40 characters')
  return v.trim()
}

export function isLive(inv: Invite, now: number): boolean {
  return inv.revokedAt === undefined && inv.expiresAt > now
}

export function inScope(inv: Invite, chat: { id: string; invite?: string }): boolean {
  if (inv.scope.kind === 'chat') return chat.id === inv.scope.chatId
  return chat.invite !== undefined && chat.invite === inv.id
}

// Internal ZumiBot MCP bridges (vault, todos, processes, agents ask/side_question, recall, browser, screen, desktop,
// automations) and subagent dispatch tools belong only to the owner's view.
function isHiddenTool(name: string): boolean {
  return name.startsWith('mcp__zumibot_') || DISPATCH_TOOLS.has(name) || name === HANDBACK_TOOL || name === 'Subagents'
}

/** Strips or drops owner-only data from a ChatItem so nothing sensitive reaches a guest. */
export function forGuest(item: ChatItem): ChatItem | null {
  switch (item.type) {
    case 'user':
      // Owner-side items: process wake-ups (auto), to-do and card asks, workflow messages, run results.
      if (item.run !== undefined || item.auto || item.todo || item.cardAsk !== undefined || item.workflowSent !== undefined) return null
      return {
        type: 'user',
        id: item.id,
        text: item.text,
        ts: item.ts,
        ...(item.guest !== undefined ? { guest: { name: item.guest.name } } : {}),
        ...(item.replyTo !== undefined ? { replyTo: item.replyTo } : {}),
        ...(item.ack !== undefined ? { ack: item.ack } : {})
      }
    case 'assistant':
      return {
        type: 'assistant',
        id: item.id,
        text: item.text,
        ts: item.ts,
        ...(item.agent !== undefined ? { agent: item.agent } : {}),
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.council !== undefined ? { council: item.council } : {})
      }
    case 'thinking': // guests never see the agent's thinking
      return null
    case 'tool':
      if (isHiddenTool(item.name)) return null
      return {
        type: 'tool',
        id: item.id,
        name: item.name,
        input: {},
        result: null,
        isError: item.isError,
        blocked: item.blocked,
        ts: item.ts,
        ...(item.doneTs !== undefined ? { doneTs: item.doneTs } : {}),
        ...(item.agent !== undefined ? { agent: item.agent } : {}),
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.council !== undefined ? { council: item.council } : {})
      }
    case 'notice':
      if (item.kind === 'worktree' || item.kind === 'kept' || item.kind === 'unguarded') return null
      return {
        type: 'notice',
        id: item.id,
        kind: item.kind,
        text: item.text,
        ts: item.ts,
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.council !== undefined ? { council: item.council } : {})
      }
    case 'error':
      return {
        type: 'error',
        id: item.id,
        text: GUEST_ERROR_TEXT,
        ts: item.ts,
        ...(item.agent !== undefined ? { agent: item.agent } : {}),
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.council !== undefined ? { council: item.council } : {})
      }
    case 'approval': {
      if (item.toolName === QUESTION_TOOL) {
        return {
          type: 'approval',
          id: item.id,
          toolUseId: item.toolUseId,
          toolName: item.toolName,
          input: item.input,
          description: item.description,
          reason: item.reason,
          status: item.status,
          ts: item.ts,
          ...(item.answers !== undefined ? { answers: item.answers } : {}),
          ...(item.answeredTs !== undefined ? { answeredTs: item.answeredTs } : {}),
          ...(item.agent !== undefined ? { agent: item.agent } : {}),
          ...(item.turn !== undefined ? { turn: item.turn } : {}),
          ...(item.council !== undefined ? { council: item.council } : {})
        }
      }
      if (item.toolName === PLAN_TOOL) {
        // Strip planFilePath so the host filesystem path never reaches the guest.
        const { plan } = parsePlan(item.input)
        return {
          type: 'approval',
          id: item.id,
          toolUseId: item.toolUseId,
          toolName: item.toolName,
          input: plan !== null ? { plan } : {},
          description: item.description,
          reason: item.reason,
          status: item.status,
          ts: item.ts,
          ...(item.feedback !== undefined ? { feedback: item.feedback } : {}),
          ...(item.answeredTs !== undefined ? { answeredTs: item.answeredTs } : {}),
          ...(item.agent !== undefined ? { agent: item.agent } : {}),
          ...(item.turn !== undefined ? { turn: item.turn } : {}),
          ...(item.council !== undefined ? { council: item.council } : {})
        }
      }
      // Once resolved the waiting notice would be stale, and the card holds nothing a guest may see.
      if (item.status !== 'pending') return null
      return {
        type: 'notice',
        id: item.id,
        kind: 'held',
        text: WAITING_APPROVAL_TEXT,
        ts: item.ts,
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.council !== undefined ? { council: item.council } : {})
      }
    }
    case 'browser-action':
    case 'vault-approval':
    case 'tab-request':
    case 'screen-request':
    case 'input-request':
    case 'previewOffer':
    case 'peerReply':
      return null
    default: {
      const _exhaustive: never = item
      return _exhaustive
    }
  }
}

function toGuestChat(meta: ChatMeta): GuestChat {
  return {
    id: meta.id,
    title: meta.title,
    running: meta.inFlight,
    paused: meta.pause !== undefined,
    updatedAt: meta.updatedAt
  }
}

/** Projects a ChatPush down to what a guest socket is allowed to receive, or null to drop it. */
export function guestPush(p: ChatPush): GuestPush | null {
  switch (p.kind) {
    case 'delta':
      if (p.thought) return null
      return { chatId: p.chatId, kind: 'delta', text: p.text }
    case 'items': {
      const items: ChatItem[] = []
      for (const item of p.items) {
        const safe = forGuest(item)
        if (safe !== null) items.push(safe)
      }
      return {
        chatId: p.chatId,
        kind: 'items',
        items,
        clearStreaming: p.clearStreaming
      }
    }
    case 'approvals':
      return {
        chatId: p.chatId,
        kind: 'waiting',
        waiting: p.pending > 0
      }
    case 'meta':
      return {
        chatId: p.chatId,
        kind: 'chat',
        chat: toGuestChat(p.meta)
      }
    case 'peerAsk':
      return null
    default: {
      const _exhaustive: never = p
      return _exhaustive
    }
  }
}
