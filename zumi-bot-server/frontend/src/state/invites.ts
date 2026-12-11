import { guestName, GUEST_NAME_MAX, type InviteCreate, type InviteScope, type InviteView } from '@zumibot/shared/invite'
import type { ShareTtl } from '@zumibot/shared/share'
import { capUsd, parseSpendCap, SPEND_CAP_MAX } from '@zumibot/shared/spendCaps'
import type { ChatMeta } from '@zumibot/shared/types'

export const CAP_ERROR = 'Spend cap must be a number above 0'
export const LOCAL_MODE_TEXT = 'Invites need a server reachable from the internet (VPS mode)'

export interface InviteInput {
  scope: InviteScope
  name: string
  ttl: ShareTtl
  cap: string
  allowPlans: boolean
}

function nameError(name: string): string | null {
  const t = name.trim()
  if (t === '') return 'Enter a name for the guest'
  if (t.length > GUEST_NAME_MAX) return `The name can be at most ${GUEST_NAME_MAX} characters`
  try {
    guestName(name) // the server's own rule, so a name the form takes is one the server takes
    return null
  } catch {
    return 'The name has characters that are not allowed'
  }
}

/** The form's fields as the call wants them, or the error to show: an empty cap is no cap, anything else must be an amount. */
export function inviteForm(i: InviteInput): { ok: true; value: InviteCreate } | { ok: false; error: string } {
  const bad = nameError(i.name)
  if (bad !== null) return { ok: false, error: bad }
  let spendCapUsd: number | null = null
  if (i.cap.trim() !== '') {
    spendCapUsd = parseSpendCap(i.cap)
    if (spendCapUsd === null) {
      // parseSpendCap says null for both a non-amount and one past the maximum; only the second has its own text.
      const n = Number(i.cap.trim().replace(/^\$/, ''))
      const over = Number.isFinite(n) && n > SPEND_CAP_MAX
      return { ok: false, error: over ? `Spend cap can be at most $${SPEND_CAP_MAX.toLocaleString('en-US')}` : CAP_ERROR }
    }
  }
  return { ok: true, value: { scope: i.scope, guestName: guestName(i.name), ttl: i.ttl, spendCapUsd, allowPlans: i.allowPlans } }
}

const sameScope = (a: InviteScope, b: InviteScope): boolean =>
  a.kind === 'chat' ? b.kind === 'chat' && a.chatId === b.chatId : b.kind === 'agent' && a.agent === b.agent

/** The invites of exactly this scope. */
export const invitesFor = (list: readonly InviteView[], scope: InviteScope): InviteView[] => list.filter((i) => sameScope(i.scope, scope))

/** "$1.20 of $5.00", or "$1.20, no cap". */
export const spentLabel = (v: Pick<InviteView, 'spentUsd' | 'spendCapUsd'>): string =>
  v.spendCapUsd === null ? `${capUsd(v.spentUsd)}, no cap` : `${capUsd(v.spentUsd)} of ${capUsd(v.spendCapUsd)}`

/** The live invites that cover a chat: one for this chat, or the agent invite that made it. */
export const coveringInvites = (chat: Pick<ChatMeta, 'id' | 'invite'>, live: readonly InviteView[]): InviteView[] =>
  live.filter((i) => (i.scope.kind === 'chat' ? i.scope.chatId === chat.id : chat.invite === i.id))

/**
 * The header chip: names the guest of each live invite covering the chat. A chat an agent invite made keeps a plainer
 * mark once that invite has ended. Null: not shared.
 */
export function sharedChip(chat: Pick<ChatMeta, 'id' | 'invite'>, live: readonly InviteView[]): string | null {
  const covering = coveringInvites(chat, live)
  if (covering.length === 0) return chat.invite === undefined ? null : 'Guest chat'
  return covering.length === 1 ? `Shared with ${covering[0].guestName}` : `Shared with ${covering[0].guestName} +${covering.length - 1}`
}

/** The label on a guest's message. */
export const guestBadge = (name: string): string => `${name} (guest)`

/** Whether Esc or a click outside may close the invite dialog: not while the one-time link shows, which is never shown again. */
export const dialogDismissible = (madeUrl: string | null): boolean => madeUrl === null
