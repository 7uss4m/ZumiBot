import { CONTACT_FIELDS, listView, type VaultInput } from '@zumibot/shared/vault'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { createRevealLimiter } from '../../core/vault/revealLimiter'
import { totpAt } from '../../auth/totp'
import { str, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type VaultHandlerDeps = Pick<HandlerDeps, 'agents' | 'vault' | 'vaultApprovals'>

// The vault's input comes from RPC JSON, so every field is checked here and only known keys are copied over:
// the store trusts shapes, and a client must never set `approved` or an id of its own choosing. Errors name the
// field, never its value (most of them are secrets).
function vaultInput(v: unknown): VaultInput {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('item must be an object')
  const o = v as Record<string, unknown>
  const optional = (x: unknown, what: string): string | undefined => (x === undefined ? undefined : str(x, what))
  const base = {
    ...(o['id'] === undefined ? {} : { id: str(o['id'], 'id') }),
    name: str(o['name'], 'name'),
    agents: strings(o['agents'], 'agents')
  }
  switch (o['kind']) {
    case 'login': {
      const totp = o['totp']
      if (totp !== undefined && totp !== null && typeof totp !== 'string') throw new TypeError('totp must be a string or null')
      return {
        ...base,
        kind: 'login',
        sites: strings(o['sites'], 'sites'),
        username: str(o['username'], 'username'),
        workflows: o['workflows'] === true,
        ...(o['password'] === undefined ? {} : { password: str(o['password'], 'password') }),
        ...(totp === undefined ? {} : { totp })
      }
    }
    case 'card': {
      const number = optional(o['number'], 'number')
      const expiry = optional(o['expiry'], 'expiry')
      const cvc = optional(o['cvc'], 'cvc')
      return {
        ...base,
        kind: 'card',
        holder: str(o['holder'], 'holder'),
        ...(number === undefined ? {} : { number }),
        ...(expiry === undefined ? {} : { expiry }),
        ...(cvc === undefined ? {} : { cvc })
      }
    }
    case 'contact': {
      const fields = Object.fromEntries(CONTACT_FIELDS.map((f) => [f, str(o[f], f)])) as Record<(typeof CONTACT_FIELDS)[number], string>
      return { ...base, kind: 'contact', ...fields }
    }
    case 'apiKey': {
      // Trimmed: a pasted key with a trailing space or newline would reach the env as is, and the literal scrub would then
      // miss the bare token wherever a command prints it.
      const value = optional(o['value'], 'value')?.trim()
      return {
        ...base,
        kind: 'apiKey',
        env: str(o['env'], 'env'),
        description: str(o['description'], 'description'),
        workflows: o['workflows'] === true,
        ...(value === undefined ? {} : { value })
      }
    }
    default:
      throw new TypeError('kind must be login, card, contact or apiKey')
  }
}

function finiteOrNone(v: unknown, what: string): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${what} must be a number`)
  return v
}

const VAULT_REVEAL_FIELDS = ['password', 'totp', 'code', 'number', 'expiry', 'cvc', 'value'] as const

type VaultRevealField = (typeof VAULT_REVEAL_FIELDS)[number]

function revealField(v: unknown): VaultRevealField {
  if (!(VAULT_REVEAL_FIELDS as readonly unknown[]).includes(v)) throw new TypeError('field is not a secret field')
  return v as VaultRevealField
}

function secretOf(item: NonNullable<ReturnType<HandlerDeps['vault']['get']>>, field: VaultRevealField): string {
  switch (item.kind) {
    case 'login':
      if (field === 'password') return item.password
      if (field === 'totp' || field === 'code') {
        if (item.totp === null) throw new Error('This login has no 2FA secret.')
        return field === 'totp' ? item.totp : totpAt(item.totp, Date.now())
      }
      break
    case 'card':
      if (field === 'number' || field === 'expiry' || field === 'cvc') return item[field]
      break
    case 'apiKey':
      if (field === 'value') return item.value
      break
  }
  throw new Error('This item has no such field.')
}

/** The vault:* RPC methods: the encrypted vault and its approvals. */
export function createVaultHandlers(d: VaultHandlerDeps): AreaHandlers {
  const { agents } = d
  const reveals = createRevealLimiter()
  return {
    'vault:status': async () => d.vault.status(),
    'vault:keyFile': async () => d.vault.keyFile(),
    'vault:list': async () => d.vault.list().map(listView),
    'vault:reveal': async (id, field) => {
      const itemId = str(id, 'id')
      const f = revealField(field)
      // Counted before the lookup, so probing ids costs the same as reading.
      if (!reveals.take()) throw new Error('Too many reveals. Wait a minute.')
      const item = d.vault.get(itemId)
      if (!item) throw new Error('Item not found.')
      return secretOf(item, f)
    },
    'vault:save': async (input, updatedAt) => {
      const clean = vaultInput(input)
      const at = finiteOrNone(updatedAt, 'updatedAt')
      // The client picks the agents, so the server checks each one is loadable and never Zumi Bot. The check runs inside the
      // save, after the store took its mark: an agent renamed or deleted while the folder is read is replayed onto the grant.
      return listView(
        await d.vault.save(clean, at, async () => {
          const loadable = new Set((await agents.list()).filter((a) => a.error === null && a.name !== ZUMI_BOT_NAME).map((a) => a.name))
          if (clean.agents.some((a) => !loadable.has(a))) throw new Error('Only working agents (not Zumi Bot) can use vault items.')
        })
      )
    },
    'vault:delete': async (id) => d.vault.delete(str(id, 'id')),
    'vault:removeApproval': async (id, site, frameSite) =>
      d.vault.removeApproval(str(id, 'id'), str(site, 'site'), str(frameSite, 'frameSite')),
    // Only a request pending for this very chat can be answered, whatever ids the caller names: VaultApprovals holds the live
    // ones and checks both. Not the stored items: ChatService pushes a card before its save lands, so a quick click would miss it.
    'vault:answer': async (chatId, requestId, decision) => {
      const id = str(chatId, 'chatId'),
        request = str(requestId, 'requestId')
      if (decision !== 'allow' && decision !== 'deny') throw new TypeError('decision must be allow or deny')
      return d.vaultApprovals.answer(id, request, decision)
    },
    'vault:reset': async () => {
      // Only for a vault that cannot be read: a click on a healthy one must never move it aside.
      const status = d.vault.status()
      if (status !== 'keyMissing' && status !== 'keyMismatch') throw new Error('The vault is fine; nothing to reset.')
      await d.vault.reset()
    }
  }
}
