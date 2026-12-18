import { ACP_ASK_MODE } from '@zumibot/shared/acp'

// ZumiBot's ACP chats ask before acting, so every session is put in the agent's asking mode before its prompt, when the agent
// offers one under that id. See docs/architecture/protocol-engines.md (Modes).

/** The request that puts a session in `ACP_ASK_MODE`: a mode config option when one offers it, else `modes`. */
export type AskSwitch =
  | { method: 'session/set_mode'; params: { modeId: string } }
  | { method: 'session/set_config_option'; params: { configId: string; value: string } }

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

// A select option's values, flat or in groups.
function optionValues(options: unknown): string[] {
  const out: string[] = []
  for (const o of list(options)) {
    const opt = obj(o)
    if (typeof opt?.value === 'string') out.push(opt.value)
    else
      for (const g of list(opt?.options)) {
        const v = obj(g)?.value
        if (typeof v === 'string') out.push(v)
      }
  }
  return out
}

/**
 * How to put the session a start answered (`res`, the answer of session/new, resume or load) in `target` (default `ACP_ASK_MODE`),
 * given every mode it reports now (`current`); null when each of those is that mode already, or no control still off it offers it.
 */
export function askSwitch(res: unknown, current: readonly string[], target = ACP_ASK_MODE): AskSwitch | null {
  if (current.length > 0 && current.every((m) => m === target)) return null
  const r = obj(res)
  // Config options come first: the spec has a client that reads them use them, and the mode methods are to be removed. Agents
  // mirror `modes` in a mode option (the Claude adapter does), one control, so only the one still off the target mode is switched.
  for (const c of list(r?.configOptions)) {
    const opt = obj(c)
    if (opt?.category !== 'mode' || typeof opt.id !== 'string' || opt.id === '' || opt.currentValue === target) continue
    if (optionValues(opt.options).includes(target))
      return { method: 'session/set_config_option', params: { configId: opt.id, value: target } }
  }
  const modes = obj(r?.modes)
  if (modes?.currentModeId !== target && list(modes?.availableModes).some((m) => obj(m)?.id === target)) {
    return { method: 'session/set_mode', params: { modeId: target } }
  }
  return null
}

/**
 * Whether the switch's answer leaves the session in `target` (default `ACP_ASK_MODE`) as far as it says: set_config_option answers
 * with every option's state, so the option it set must read that mode; set_mode answers nothing to check.
 */
export function askHeld(ask: AskSwitch, answer: unknown, target = ACP_ASK_MODE): boolean {
  if (ask.method !== 'session/set_config_option') return true
  const opt = list(obj(answer)?.configOptions)
    .map(obj)
    .find((o) => o?.id === ask.params.configId)
  return typeof opt?.currentValue !== 'string' || opt.currentValue === target
}

const normMode = (id: string): string =>
  id
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, '-')

/**
 * Best non-writing mode id advertised by an ACP agent for a read-only side run: explicit read-only first, then plan,
 * then ask-first (`ACP_ASK_MODE`, where every write asks permission and gets rejected). Null when none of those is offered.
 */
export function readOnlyTarget(available: readonly string[]): string | null {
  const ro = available.find((id) => {
    const n = normMode(id)
    return n === 'read-only' || n === 'readonly'
  })
  if (ro !== undefined) return ro
  const plan = available.find((id) => {
    const n = normMode(id)
    return n === 'plan' || n === 'plan-mode'
  })
  if (plan !== undefined) return plan
  return available.find((id) => id === ACP_ASK_MODE) ?? null
}

/**
 * How to put a side-run session into a non-writing mode (or ask-first `ACP_ASK_MODE` when none is advertised), given the
 * session start response `res`. Returns null when every offered control is already at its target or none offers one.
 */
export function readOnlySwitch(res: unknown): { request: AskSwitch; target: string } | null {
  const r = obj(res)
  for (const c of list(r?.configOptions)) {
    const opt = obj(c)
    if (opt?.category !== 'mode' || typeof opt.id !== 'string' || opt.id === '') continue
    const target = readOnlyTarget(optionValues(opt.options))
    if (target !== null && opt.currentValue !== target)
      return { request: { method: 'session/set_config_option', params: { configId: opt.id, value: target } }, target }
  }
  const modes = obj(r?.modes)
  const avail = list(modes?.availableModes)
    .map((m) => obj(m)?.id)
    .filter((id): id is string => typeof id === 'string')
  const target = readOnlyTarget(avail)
  if (target !== null && modes?.currentModeId !== target) {
    return { request: { method: 'session/set_mode', params: { modeId: target } }, target }
  }
  return null
}
