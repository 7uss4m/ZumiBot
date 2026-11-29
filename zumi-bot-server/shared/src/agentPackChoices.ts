// Agent packs: the choices a client sends to Install arrive as untyped JSON. `parsePackChoices` rebuilds them field by field
// against the review of the staged pack, so everything after it (installBlockers, withAgentInstall, the install itself) only
// sees booleans, strings and nulls under ids the pack really has. Pure, no `node:` imports.
import type { PackChoices, PackReview } from './agentPackReview'

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

// An agent name is at most 100 characters; room is left so a too-long one is refused with its own sentence, not as a bad shape.
const NAME_CHARS = 200
const PICK_CHARS = 4096

/** The own keys of `v` when it is an object whose every key is in `allowed`; null otherwise (an unknown key, or `__proto__`, refuses). */
function keysIn(v: unknown, allowed: readonly string[]): Obj | null {
  if (!isObj(v)) return null
  const ok = new Set(allowed)
  return Object.keys(v).every((k) => ok.has(k)) ? v : null
}

const own = (o: Obj, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined)

/** A record over `ids` of booleans; an id the client left out is off (every consumer reads a missing entry as unticked). */
function bools(v: unknown, ids: readonly string[]): Record<string, boolean> | null {
  const o = keysIn(v, ids)
  if (!o) return null
  // fromEntries defines each key as data: an id like `__proto__` (a server's name may be one) never reaches a setter.
  const out: [string, boolean][] = []
  for (const id of ids) {
    const x = own(o, id)
    if (x === undefined) continue
    if (typeof x !== 'boolean') return null
    out.push([id, x])
  }
  return Object.fromEntries(out)
}

/** A record over `ids` of a string or null; a missing id is none. */
function picks(v: unknown, ids: readonly string[]): Record<string, string | null> | null {
  const o = keysIn(v, ids)
  if (!o) return null
  const out: [string, string | null][] = []
  for (const id of ids) {
    const x = own(o, id)
    if (x === undefined || x === null) out.push([id, null])
    else if (typeof x === 'string' && x.length <= PICK_CHARS) out.push([id, x])
    else return null
  }
  return Object.fromEntries(out)
}

/**
 * The choices a client sent, rebuilt, or null when any part is malformed: not an object, a field of the wrong type, a string over
 * its cap, or a key that is not an id of this review (an agent, hook, server, skill, workflow, rule, routine, folder, key, ...).
 */
export function parsePackChoices(v: unknown, review: PackReview): PackChoices | null {
  const top = keysIn(v, ['agents', 'skills', 'workflows', 'routines', 'folders', 'keys', 'httpKeys', 'chats', 'emailAccounts'])
  if (!top) return null

  const agentsIn = keysIn(
    top.agents,
    review.agents.map((a) => a.packName)
  )
  const skillsIn = keysIn(
    top.skills,
    review.skills.map((s) => s.name)
  )
  const workflowsIn = keysIn(
    top.workflows,
    review.workflows.map((w) => w.id)
  )
  const routinesIn = keysIn(
    top.routines,
    review.routines.map((r) => r.id)
  )
  if (!agentsIn || !skillsIn || !workflowsIn || !routinesIn) return null

  const agents: PackChoices['agents'] = {}
  for (const a of review.agents) {
    const x = own(agentsIn, a.packName)
    if (x === undefined) continue
    const o = keysIn(x, ['install', 'name', 'hooks', 'servers'])
    if (!o || typeof o.install !== 'boolean' || typeof o.name !== 'string' || o.name.length > NAME_CHARS) return null
    const hooks = bools(
      o.hooks,
      a.hooks.map((h) => h.id)
    )
    const servers = bools(
      o.servers,
      a.servers.map((s) => s.name)
    )
    if (!hooks || !servers) return null
    agents[a.packName] = { install: o.install, name: o.name, hooks, servers }
  }

  const skills: PackChoices['skills'] = {}
  for (const s of review.skills) {
    const x = own(skillsIn, s.name)
    if (x === undefined) continue
    const o = keysIn(x, ['install', 'replace'])
    if (!o || typeof o.install !== 'boolean' || typeof o.replace !== 'boolean') return null
    skills[s.name] = { install: o.install, replace: o.replace }
  }

  const workflows: PackChoices['workflows'] = {}
  for (const w of review.workflows) {
    const x = own(workflowsIn, w.id)
    if (x === undefined) continue
    const o = keysIn(x, ['install', 'rules', 'localNetwork'])
    if (!o || typeof o.install !== 'boolean') return null
    const rules = bools(
      o.rules,
      w.rules.map((r) => `${r.stepId}/${r.index}`)
    )
    const localNetwork = bools(
      o.localNetwork,
      w.localNetwork.map((n) => n.stepId)
    )
    if (!rules || !localNetwork) return null
    workflows[w.id] = { install: o.install, rules, localNetwork }
  }

  const routines: PackChoices['routines'] = {}
  for (const r of review.routines) {
    const x = own(routinesIn, r.id)
    if (x === undefined) continue
    const o = keysIn(x, ['install'])
    if (!o || typeof o.install !== 'boolean') return null
    routines[r.id] = { install: o.install }
  }

  const folders = picks(
    top.folders,
    review.folders.map((f) => f.id)
  )
  const keys = picks(
    top.keys,
    review.keys.map((k) => k.env)
  )
  const httpKeys = picks(
    top.httpKeys,
    review.httpKeys.map((k) => k.id)
  )
  const chats = picks(
    top.chats,
    review.chats.map((c) => c.id)
  )
  const emailAccounts = picks(
    top.emailAccounts,
    review.emailAccounts.map((e) => e.id)
  )
  if (!folders || !keys || !httpKeys || !chats || !emailAccounts) return null
  return { agents, skills, workflows, routines, folders, keys, httpKeys, chats, emailAccounts }
}
