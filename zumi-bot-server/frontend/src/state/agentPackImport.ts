// The import review's pure rules: immutable edits of the user's choices, the pickers' options, what unticking cascaded, and where
// to go after an install. The blockers and the agent/workflow cascade are `installBlockers` and `with*Install` in shared.
import { NAME_PATTERN, displayName } from '@zumibot/shared/frontmatter'
import { PACK_EXT, PACK_TEXT, type InstallResult } from '@zumibot/shared/agentPack'
import type { KeySource, PackChoices, PackReview, ReviewAgent, ReviewStep, ReviewUse } from '@zumibot/shared/agentPackReview'

const NAME_MAX = 100

/** Whether a dropped file's name says it is an agent pack; the extension's case does not matter. */
export const isPackFile = (name: string): boolean => name.toLowerCase().endsWith(PACK_EXT)

/** Fixed sentences of the import dialog itself; the server's own refusals come through `packError`. */
export const IMPORT_TEXT = {
  banner: 'Hooks, MCP servers and skills run commands on this machine. Only install packs you trust.',
  skills:
    'Skills are installed into ~/.claude/skills, so every agent and every terminal claude on this machine loads them, not only the ones in this pack.',
  automations: 'Workflows and routines are installed switched off. Turn them on after you have checked them.',
  blankValue: 'needs a value, set it in Agent Studio after install',
  dropped: "can't be read, won't be installed",
  removed: 'removed for safety',
  stepRule: 'Lets this step use the tool without asking you. Left unticked, it asks first.',
  localNetwork: 'May reach this machine and your network. Left unticked, it reaches public addresses only.',
  replace: 'Replace mine: the skill you have goes to the Trash and the pack skill takes its place. Unticked, the pack skill is skipped.',
  keyGrant: "Picking a key gives this agent's tools, hooks and skills its value.",
  httpKeyGrant: 'Picking a key sends its value with the HTTP steps listed under it, to the address shown there.',
  chatPick: 'The prompts listed under a chat are posted there as your own messages when the workflow or routine runs.',
  noUse: 'Nothing in this pack uses it.'
} as const

// ---- Choices (each update returns new objects and leaves the input alone; an unknown id changes nothing) ----

const withAgent = (
  c: PackChoices,
  agent: string,
  patch: (a: PackChoices['agents'][string]) => PackChoices['agents'][string]
): PackChoices => {
  const a = c.agents[agent]
  return a ? { ...c, agents: { ...c.agents, [agent]: patch(a) } } : c
}

export const setHook = (c: PackChoices, agent: string, hookId: string, on: boolean): PackChoices =>
  withAgent(c, agent, (a) => ({ ...a, hooks: { ...a.hooks, [hookId]: on } }))

export const setServer = (c: PackChoices, agent: string, server: string, on: boolean): PackChoices =>
  withAgent(c, agent, (a) => ({ ...a, servers: { ...a.servers, [server]: on } }))

export const setRename = (c: PackChoices, agent: string, name: string): PackChoices => withAgent(c, agent, (a) => ({ ...a, name }))

const withWorkflow = (
  c: PackChoices,
  id: string,
  patch: (w: PackChoices['workflows'][string]) => PackChoices['workflows'][string]
): PackChoices => {
  const w = c.workflows[id]
  return w ? { ...c, workflows: { ...c.workflows, [id]: patch(w) } } : c
}

/** A step rule's box; `ruleKey` is `"<stepId>/<index>"`. */
export const setRule = (c: PackChoices, workflowId: string, ruleKey: string, on: boolean): PackChoices =>
  withWorkflow(c, workflowId, (w) => ({ ...w, rules: { ...w.rules, [ruleKey]: on } }))

export const setLocalNetwork = (c: PackChoices, workflowId: string, stepId: string, on: boolean): PackChoices =>
  withWorkflow(c, workflowId, (w) => ({ ...w, localNetwork: { ...w.localNetwork, [stepId]: on } }))

export const setRoutine = (c: PackChoices, id: string, on: boolean): PackChoices =>
  c.routines[id] ? { ...c, routines: { ...c.routines, [id]: { install: on } } } : c

export const setSkill = (c: PackChoices, name: string, patch: Partial<{ install: boolean; replace: boolean }>): PackChoices =>
  c.skills[name] ? { ...c, skills: { ...c.skills, [name]: { ...c.skills[name], ...patch } } } : c

export type PickKind = 'folders' | 'keys' | 'httpKeys' | 'chats' | 'emailAccounts'

/** One picker row's value (a folder path or an id of the user's own); null clears it. */
export const setPick = (c: PackChoices, kind: PickKind, id: string, value: string | null): PackChoices => ({
  ...c,
  [kind]: { ...c[kind], [id]: value }
})

/** A reason the server gave for an item it cannot install, cut to a sensible length. */
export const reasonOf = (text: string): string => (text.length > 300 ? `${text.slice(0, 300)}…` : text)

// ---- Picker options ----

export interface Option {
  id: string
  label: string
}

const keyLabel = (k: PackReview['local']['apiKeys'][number]): string => `${k.name} (${k.env})`

/** Every API key the user has. */
export const keyOptions = (r: PackReview): Option[] => r.local.apiKeys.map((k) => ({ id: k.id, label: keyLabel(k) }))

/** Only the keys a workflow may use. */
export const httpKeyOptions = (r: PackReview): Option[] =>
  r.local.apiKeys.filter((k) => k.workflows).map((k) => ({ id: k.id, label: keyLabel(k) }))

export const chatOptions = (r: PackReview): Option[] => r.local.chats.map((c) => ({ id: c.id, label: c.title }))

export const loginOptions = (r: PackReview): Option[] => r.local.logins.map((l) => ({ id: l.id, label: l.name }))

// ---- Order and cascade ----

/** The pack's agents with the main one first. */
export function agentsInOrder(r: PackReview): ReviewAgent[] {
  const main = r.agents.filter((a) => a.packName === r.main)
  return [...main, ...r.agents.filter((a) => a.packName !== r.main)]
}

export type Toggled = { kind: 'agent' | 'workflow' | 'routine'; id: string }

/** What a tick took away beyond the box clicked (a workflow a ticked-off agent needs, its callers, routines), or null. */
export function cascadeNote(review: PackReview, before: PackChoices, after: PackChoices, skip: Toggled): string | null {
  const names: string[] = []
  const lost = (was: boolean | undefined, now: boolean | undefined): boolean => was === true && now !== true
  for (const a of review.agents)
    if (!(skip.kind === 'agent' && skip.id === a.packName) && lost(before.agents[a.packName]?.install, after.agents[a.packName]?.install))
      names.push(displayName(a.packName))
  for (const w of review.workflows)
    if (!(skip.kind === 'workflow' && skip.id === w.id) && lost(before.workflows[w.id]?.install, after.workflows[w.id]?.install))
      names.push(w.name)
  for (const r of review.routines)
    if (!(skip.kind === 'routine' && skip.id === r.id) && lost(before.routines[r.id]?.install, after.routines[r.id]?.install))
      names.push(r.name)
  return names.length === 0 ? null : `Also unticked because they need it: ${names.join(', ')}.`
}

/** Whether the blockers refuse this rename: the name is not a valid one, or it is taken or used twice. */
export const nameRefused = (blockers: string[], name: string): boolean =>
  blockers.some(
    (b) =>
      (b === PACK_TEXT.nameInvalid && !(name.length > 0 && name.length <= NAME_MAX && NAME_PATTERN.test(name))) ||
      b === PACK_TEXT.nameTaken(name) ||
      b === PACK_TEXT.nameTwice(name)
  )

// ---- After install ----

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** The agent to open in Agent Studio (the pack's main, else the first installed) and the line to show. */
export function afterInstall(r: InstallResult): { open: string | null; notice: string } {
  if (!r.ok) return { open: null, notice: r.error }
  const parts = [
    ...(r.agents.length > 0 ? [count(r.agents.length, 'agent', 'agents')] : []),
    ...(r.skills.length > 0 ? [count(r.skills.length, 'skill', 'skills')] : []),
    ...(r.workflows.length > 0 ? [count(r.workflows.length, 'workflow', 'workflows')] : []),
    ...(r.routines.length > 0 ? [count(r.routines.length, 'routine', 'routines')] : [])
  ]
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? 'nothing')
  const off = r.workflows.length + r.routines.length > 0 ? ' Workflows and routines are off until you turn them on.' : ''
  return { open: r.main ?? r.agents[0] ?? null, notice: `Installed ${list}.${off}` }
}

// ---- What a step does and where a pick goes ----

const USE_CHARS = 160

/** The HTTP step's lines: the call as written, the header names, whether a body goes, and the key it uses (its label, or its id when the label is unknown). */
export function httpFacts(
  h: NonNullable<ReviewStep['http']>,
  keyLabel: string | null
): { call: string; headers: string; body: string; key: string | null } {
  return {
    call: `${h.method} ${h.url}`,
    headers: h.headers.length === 0 ? 'No headers' : `Headers: ${h.headers.join(', ')}`,
    body: h.body ? 'Sends a body' : 'No body',
    key: h.key === null ? null : `Uses the HTTP key ${keyLabel ?? h.key}`
  }
}

/** One line under a picker for where it is used: `Workflow › Step: detail`, or `Routine: detail`; a long prompt is cut (the full text is in the list above). */
export function usedByLine(u: ReviewUse): string {
  const detail = u.detail.length > USE_CHARS ? `${u.detail.slice(0, USE_CHARS)}…` : u.detail
  return `${u.item}${u.step === null ? '' : ` › ${u.step}`}: ${detail}`
}

/** Where a key name comes from for one agent, in a sentence the picker shows. */
export function keySourceLine(s: KeySource): string {
  const who = displayName(s.agent)
  switch (s.kind) {
    case 'ref':
      return `${who}: MCP server ${s.servers.join(', ')}`
    case 'agui':
      return `${who}: the sign-in key of its remote endpoint`
    case 'acp':
      return `${who}: its sign-in keys`
    case 'claimed':
      return `${who}: the pack says it reads this as an environment variable (nothing in its files uses it)`
  }
}
