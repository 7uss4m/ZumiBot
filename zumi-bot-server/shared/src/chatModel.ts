import { assertNever, type Engine } from './engine'
import { looksLikeClaude } from './localModels'

/** The models a command may name, cheapest first. */
export const COMMAND_MODELS = ['haiku', 'sonnet', 'opus'] as const
export type CommandModel = (typeof COMMAND_MODELS)[number]

export const isCommandModel = (v: unknown): v is CommandModel => typeof v === 'string' && (COMMAND_MODELS as readonly string[]).includes(v)

const rank = (m: string | null | undefined): number => (isCommandModel(m) ? COMMAND_MODELS.indexOf(m) : -1)

/**
 * The model a single chat's turn runs on. The prompt cache belongs to one model, so a running session never moves to a
 * cheaper one (it would write the whole context again): a command's model applies when it starts the session, and later
 * only a stronger one switches up. A model the user picked by hand (`byHand`) wins over every command's.
 * `run` undefined runs the agent's own model; `save` sets the chat's model (null clears it).
 */
export function turnModel(o: { chatModel?: string; byHand?: boolean; agentModel: string | null; picked?: CommandModel; fresh: boolean }): {
  run?: string
  save?: string | null
} {
  const keep = o.chatModel !== undefined ? { run: o.chatModel } : {}
  if (!o.picked || (o.byHand && o.chatModel !== undefined)) return keep
  const to = (m: CommandModel) => (m === o.agentModel ? { save: null } : { run: m, save: m })
  if (o.fresh) return to(o.picked)
  const current = o.chatModel ?? o.agentModel
  return rank(current) >= 0 && rank(o.picked) > rank(current) ? to(o.picked) : keep
}

/** A model name as Codex's `model/list` gives one: no spaces or quotes, so it stays a plain JSON-RPC value. */
const CODEX_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/
/** Codex-only model prefixes that must never leak onto Antigravity or Grok when an agent switches engines. */
const CODEX_ONLY_MODEL = /^(gpt-|o[134](?:$|-)|codex-)/i
/** Each native CLI's own model families: a pick made on one must not survive a switch to the other (every turn would fail). */
const GROK_ONLY_MODEL = /^grok-/i
const AGY_ONLY_MODEL = /^gemini-/i

function nativeFits(model: string): boolean {
  return CODEX_MODEL.test(model) && !isCommandModel(model) && model.toLowerCase() !== 'inherit' && !CODEX_ONLY_MODEL.test(model)
}

/**
 * A model id safe to send as a JSON-RPC value. An ACP agent's real list is whatever its session advertises; this only
 * rejects a name that could not be one (spaces, quotes, `inherit`). The turn refuses an id the agent no longer lists.
 */
export const acpModelIdOk = (model: string): boolean => CODEX_MODEL.test(model) && model.toLowerCase() !== 'inherit'

/**
 * Whether a model picked by hand is one a chat on this engine can run: Claude's three, a Codex name that is none of them,
 * or a plain id for an ACP agent (checked against the session when the turn starts) or a Local one (checked against its
 * server then, and never a name Claude Code would take for Anthropic's). A remote agent's model is its server's.
 */
export function modelFits(engine: Engine, model: string): boolean {
  switch (engine) {
    case 'claude':
      return isCommandModel(model)
    case 'codex':
      return CODEX_MODEL.test(model) && !isCommandModel(model)
    case 'agy':
      return nativeFits(model) && !GROK_ONLY_MODEL.test(model)
    case 'ollama':
      return CODEX_MODEL.test(model) && !isCommandModel(model) && model.toLowerCase() !== 'inherit'
    case 'grok':
      return nativeFits(model) && !AGY_ONLY_MODEL.test(model)
    case 'acp':
      return acpModelIdOk(model)
    case 'ag-ui':
      return false
    case 'local':
      return acpModelIdOk(model) && !looksLikeClaude(model)
    default:
      return assertNever(engine)
  }
}

/**
 * The chat's stored model as a turn on this engine takes it; undefined runs the agent's own. Codex has no command models, so
 * it takes only a pick by hand. A pick made while the agent ran on the other engine is ignored, never handed to the wrong CLI.
 */
export function engineChatModel(engine: Engine, chat: { model?: string; modelByHand?: true }): string | undefined {
  const m = chat.model
  if (m === undefined || !modelFits(engine, m)) return undefined
  return engine === 'claude' || chat.modelByHand ? m : undefined
}
