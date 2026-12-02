import {
  EXT_TEXT,
  isReservedServerName,
  isServerName,
  type HookFile,
  type HookInput,
  type HookPosition,
  type McpScope,
  type McpServerInput
} from '@zumibot/shared/extensions'
import { NAME_PATTERN } from '@zumibot/shared/frontmatter'
import { bool, extFolder, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ExtensionsHandlerDeps = Pick<HandlerDeps, 'agents' | 'extensions'>

// ---- extensions:* arguments. The service builds every path from these: the three settings files, the two skill roots and the
// folder's `.mcp.json`, so a folder and a name are all a caller can steer. ----

const isPlainObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function extScope(v: unknown): McpScope {
  if (v !== 'user' && v !== 'local' && v !== 'project') throw new TypeError('scope must be user, local or project')
  return v
}

function skillScope(v: unknown): 'user' | 'project' {
  if (v !== 'user' && v !== 'project') throw new TypeError('scope must be user or project')
  return v
}

function hookFile(v: unknown): HookFile {
  if (v !== 'user' && v !== 'project' && v !== 'local') throw new TypeError('file must be user, project or local')
  return v
}

function serverName(v: unknown): string {
  if (typeof v !== 'string' || !isServerName(v)) throw new Error(EXT_TEXT.badName)
  return v
}

// A name being written: ZumiBot's bridges own `zumibot_*` (the run drops such a server, by the same rule).
function newServerName(v: unknown): string {
  const name = serverName(v)
  if (isReservedServerName(name)) throw new Error(EXT_TEXT.reservedName)
  return name
}

// A skill on disk is its folder name, so only the folder-name pattern can reach a path.
function skillName(v: unknown): string {
  if (typeof v !== 'string' || v.length > 100 || !NAME_PATTERN.test(v)) throw new Error(EXT_TEXT.badSkillName)
  return v
}

// `setSkill` names any skill the CLI lists (`caveman:compress`, a claude.ai one): only a key in settings.json, never a path or argv.
const SKILL_KEY = /^[A-Za-z0-9][A-Za-z0-9_.:@ -]{0,199}$/

function skillKey(v: unknown): string {
  if (typeof v !== 'string' || !SKILL_KEY.test(v)) throw new Error(EXT_TEXT.badSkillName)
  return v
}

// An id from `claude plugin list`, which goes into argv: no leading `-`.
const PLUGIN_ID = /^[A-Za-z0-9_.:@+/-]{1,200}$/

function pluginId(v: unknown): string {
  if (typeof v !== 'string' || !PLUGIN_ID.test(v) || v.startsWith('-')) throw new TypeError('id must be a plugin id')
  return v
}

const STAMP_MAX = 128

function optStamp(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  const s = str(v, 'stamp')
  if (s.length > STAMP_MAX) throw new TypeError('stamp is too long')
  return s
}

const SERVER_KEYS = new Set(['type', 'command', 'args', 'env', 'url', 'headers'])

const SERVER_TEXT_MAX = 10_000

const SERVER_LIST_MAX = 200

/** A form's server: the six keys the CLI format has, each of its type; env and header values are text, or null to keep the stored one. */
function serverInput(v: unknown): McpServerInput {
  const bad = (): Error => new Error(EXT_TEXT.badServer)
  if (!isPlainObj(v) || Object.keys(v).some((k) => !SERVER_KEYS.has(k))) throw bad()
  const text = (x: unknown): string => {
    if (typeof x !== 'string' || x.length > SERVER_TEXT_MAX) throw bad()
    return x
  }
  const values = (x: unknown): Record<string, string | null> => {
    if (!isPlainObj(x) || Object.keys(x).length > SERVER_LIST_MAX) throw bad()
    const out: Record<string, string | null> = {}
    // The names the form takes (`rowsError`): one per key of an object, so never twice.
    for (const [k, value] of Object.entries(x)) {
      if (k.trim() === '' || k.length > 200 || /[=\r\n\0]/.test(k)) throw bad()
      // An own property, so a `__proto__` name stays a name.
      Object.defineProperty(out, k, { value: value === null ? null : text(value), enumerable: true, writable: true, configurable: true })
    }
    return out
  }
  const out: McpServerInput = {}
  const set = (k: string): boolean => v[k] !== undefined && v[k] !== null
  if (set('type')) {
    if (v.type !== 'stdio' && v.type !== 'http' && v.type !== 'sse') throw bad()
    out.type = v.type
  }
  if (set('command')) out.command = text(v.command)
  if (set('args')) {
    if (!Array.isArray(v.args) || v.args.length > SERVER_LIST_MAX) throw bad()
    out.args = v.args.map(text)
  }
  if (set('env')) out.env = values(v.env)
  if (set('url')) out.url = text(v.url)
  if (set('headers')) out.headers = values(v.headers)
  if (out.command === undefined && out.url === undefined) throw bad()
  return out
}

// PascalCase, as the CLI's events are; this also keeps `__proto__` out of the `hooks` block.
const HOOK_EVENT = /^[A-Za-z][A-Za-z0-9]{0,63}$/

function hookEvent(v: unknown): string {
  if (typeof v !== 'string' || !HOOK_EVENT.test(v)) throw new TypeError('event must be a hook event name')
  return v
}

function hookPosition(v: unknown): HookPosition {
  const index = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0
  if (!isPlainObj(v) || !index(v.group) || !index(v.hook)) throw new TypeError('at must be {group, hook}')
  return { group: v.group, hook: v.hook }
}

function hookInput(v: unknown): HookInput {
  if (!isPlainObj(v)) throw new TypeError('hook must be an object')
  const matcher = v.matcher === undefined || v.matcher === null ? '' : str(v.matcher, 'matcher')
  const command = str(v.command, 'command')
  if (matcher.length > 1000) throw new TypeError('matcher is too long')
  if (command.trim() === '' || command.length > 20_000) throw new TypeError('command must be 1 to 20000 characters')
  const out: HookInput = { event: hookEvent(v.event), matcher, command }
  if (v.timeout !== undefined && v.timeout !== null) {
    if (typeof v.timeout !== 'number' || !Number.isFinite(v.timeout) || v.timeout <= 0)
      throw new TypeError('timeout must be a positive number')
    out.timeout = v.timeout
  }
  if (v.at !== undefined && v.at !== null) out.at = hookPosition(v.at)
  return out
}

const SKILL_DESCRIPTION_MAX = 5_000

const SKILL_BODY_MAX = 500_000

function skillInput(v: unknown): { name: string; description: string; body: string; stamp?: string } {
  if (!isPlainObj(v)) throw new TypeError('skill must be an object')
  const name = skillName(v.name)
  const description = str(v.description, 'description')
  const body = str(v.body, 'body')
  if (description.length > SKILL_DESCRIPTION_MAX) throw new TypeError(`description is longer than ${SKILL_DESCRIPTION_MAX} characters`)
  if (body.length > SKILL_BODY_MAX) throw new TypeError(`body is longer than ${SKILL_BODY_MAX} characters`)
  const stamp = optStamp(v.stamp)
  return { name, description, body, ...(stamp === undefined ? {} : { stamp }) }
}

/** The extensions:* RPC methods: servers, plugins, skills and hooks. */
export function createExtensionsHandlers(d: ExtensionsHandlerDeps): AreaHandlers {
  const { agents } = d
  return {
    // Optional arguments arrive as null over the socket. Zumi Bot may be looked at (view only); nothing else takes an agent.
    'extensions:loadout': async (folder, agent, refresh) => {
      const f = await extFolder(folder)
      let name: string | null = null
      if (agent !== undefined && agent !== null) {
        if (typeof agent !== 'string' || !(await agents.list()).some((a) => a.name === agent && a.error === null))
          throw new Error(EXT_TEXT.notFound)
        name = agent
      }
      return d.extensions.loadout(f, name, refresh === undefined || refresh === null ? false : bool(refresh, 'refresh'))
    },
    'extensions:server': async (folder, scope, name) => d.extensions.server(await extFolder(folder), extScope(scope), serverName(name)),
    'extensions:saveServer': async (folder, scope, name, input, prevName, stamp) => {
      const f = await extFolder(folder)
      const s = extScope(scope)
      const n = newServerName(name)
      const before = prevName === undefined || prevName === null ? undefined : serverName(prevName)
      return d.extensions.saveServer(f, s, n, serverInput(input), before, optStamp(stamp))
    },
    'extensions:removeServer': async (folder, scope, name) =>
      d.extensions.removeServer(await extFolder(folder), extScope(scope), serverName(name)),
    'extensions:setPlugin': async (id, enabled) => d.extensions.setPlugin(pluginId(id), bool(enabled, 'enabled')),
    'extensions:skill': async (scope, folder, name) => {
      const s = skillScope(scope)
      return d.extensions.skill(s, await extFolder(folder), skillName(name))
    },
    'extensions:saveSkill': async (scope, folder, input) => {
      const s = skillScope(scope)
      return d.extensions.saveSkill(s, await extFolder(folder), skillInput(input))
    },
    'extensions:removeSkill': async (scope, folder, name) => {
      const s = skillScope(scope)
      return d.extensions.removeSkill(s, await extFolder(folder), skillName(name))
    },
    'extensions:setSkill': async (name, on) => d.extensions.setSkill(skillKey(name), bool(on, 'on')),
    'extensions:saveHook': async (file, folder, input, stamp) => {
      const which = hookFile(file)
      const f = await extFolder(folder)
      const hook = hookInput(input)
      const s = optStamp(stamp) ?? null
      // A place in the file is only good for the text the page read, so an edit carries that file's stamp; an add only appends.
      if (hook.at && s === null) throw new TypeError('stamp is required to edit a hook')
      return d.extensions.saveHook(which, f, hook, s)
    },
    'extensions:removeHook': async (file, folder, event, at, stamp) => {
      const which = hookFile(file)
      const f = await extFolder(folder)
      const s = optStamp(stamp)
      if (s === undefined) throw new TypeError('stamp is required to remove a hook')
      return d.extensions.removeHook(which, f, hookEvent(event), hookPosition(at), s)
    }
  }
}
