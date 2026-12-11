// Agent packs: what the importer reviews. `reviewOf` turns a parsed pack into the model the import dialog shows (every agent's
// tools, hooks and servers with their exact commands, skills, workflows with step rules, the pickers) plus the default
// choices; `installBlockers` and `withAgentInstall` are the dialog's rules. Pure, no `node:` imports.
import YAML from 'yaml'
import { PACK_TEXT, parsePlaceholder, type Pack } from './agentPack'
import { hookIdsOf, isMergeKey, vaultRefServers } from './agentPackAgent'
import {
  agentsNamedByRoutine,
  agentsNamedByWorkflow,
  childWorkflowsOf,
  type PortableRoutine,
  type PortableWorkflow
} from './agentPackPortable'
import { NAME_PATTERN, parseAgent, split } from './frontmatter'
import { describeSchedule } from './schedule'
import { ZUMI_BOT_NAME } from './zumiBot'

/** What the importer's machine has: names the pack's agents and skills may clash with, and the lists the pickers offer. */
export interface PackLocal {
  agentNames: string[]
  /** Names no agent may take (Zumi Bot, built-ins); judged exactly like a clash. */
  reserved: string[]
  skillNames: string[]
  apiKeys: { id: string; name: string; env: string; workflows: boolean }[]
  logins: { id: string; name: string }[]
  chats: { id: string; title: string }[]
}

export interface ReviewAgent {
  packName: string
  engine: string
  model: string | null
  description: string
  /** null = all tools. */
  tools: string[] | null
  commands: { name: string; description: string; prompt: string }[]
  servers: { name: string; command: string | null; args: string[]; url: string | null; envNames: string[]; blank: string[] }[]
  hooks: { id: string; event: string; matcher: string; command: string }[]
  plugins: { id: string; on: boolean }[]
  skillsOff: string[]
  /** The Markdown body after the frontmatter, so the importer can read what the agent will be told. */
  instructions: string
  /** Every top-level frontmatter key the review does not show, in file order; `removed` ones are dropped on install. */
  otherKeys: { key: string; value: string; removed: boolean }[]
  /** Blocks of the file the review cannot list (the editor could not write them back whole); they are not installed. */
  dropped: ('mcpServers' | 'hooks')[]
  acp: { command: string; args: string[] } | null
  agui: { endpoint: string } | null
  memory: string | null
  computerUse: boolean
  clash: boolean
  suggestedName: string
  /** Why the agent cannot be installed (it fails the save checks); set by the backend, never by `reviewOf`. */
  blocked: string | null
}

export interface ReviewSkill {
  name: string
  description: string
  files: { path: string; bytes: number; exec: boolean }[]
  clash: boolean
  /** Why the skill cannot be installed (its SKILL.md is unreadable or names another skill); null = installable. */
  blocked: string | null
}

/** One step of a workflow as the importer reads it: what runs and where it goes, not only its name. */
export interface ReviewStep {
  id: string
  kind: string
  name: string
  /** An HTTP step: the call it makes (the URL as written, the header names, whether a body is sent) and the HTTP key placeholder it uses. */
  http: { method: string; url: string; headers: string[]; body: boolean; key: string | null } | null
  /** What an Agent, For each, Room, LLM or Chat step is told (a Chat step posts it as your own message in the picked chat). */
  prompt: string | null
  /** An LLM step's system prompt. */
  system: string | null
  /** A Chat step's chat placeholder id. */
  chat: string | null
}

/** Where a picked key, chat or login goes: the workflow or routine, its step (null for a trigger or a routine), and what it does there. */
export interface ReviewUse {
  item: string
  step: string | null
  /** An HTTP step: the host it calls. A Chat step or a routine's chat target: the prompt posted there. A trigger: what starts it. */
  detail: string
}

export interface ReviewAutomation {
  id: string
  name: string
  /** A short human summary of what starts it. */
  trigger: string
  steps: ReviewStep[]
  /** Pack names of the agents it names. */
  agents: string[]
  rules: { stepId: string; index: number; tool: string; command: string | null }[]
  /** The HTTP steps that opt in to reaching this machine and the network, with the URL each calls. */
  localNetwork: { stepId: string; url: string }[]
  /** Pack ids of the workflows a workflow calls; empty for a routine. */
  calls: string[]
  /** A routine's prompt and a short summary of where it runs; empty for a workflow. */
  prompt: string
  target: string
  /** Folder placeholder ids the item uses. */
  folders: string[]
  /** The chat placeholder id a routine's chat target needs (it cannot be saved without a chat); null for anything else. */
  needsChat: string | null
  droppedFilters: string[]
  /** Why the item cannot be installed (it fails the save parser); set by the backend, never by `reviewOf`. */
  blocked: string | null
}

/** Sentences the backend found for items it checked against the stores' own rules: pack agent name, or workflow or routine id. */
export interface PackBlocks {
  agents?: Record<string, string>
  workflows?: Record<string, string>
  routines?: Record<string, string>
}

export interface PackChoices {
  agents: Record<string, { install: boolean; name: string; hooks: Record<string, boolean>; servers: Record<string, boolean> }>
  skills: Record<string, { install: boolean; replace: boolean }>
  workflows: Record<string, { install: boolean; rules: Record<string, boolean>; localNetwork: Record<string, boolean> }>
  routines: Record<string, { install: boolean }>
  folders: Record<string, string | null>
  keys: Record<string, string | null>
  httpKeys: Record<string, string | null>
  chats: Record<string, string | null>
  emailAccounts: Record<string, string | null>
}

/** Where a key name comes from for one agent: a `${vault:NAME}` in its MCP servers, its AG-UI `authKey`, its ACP `authEnv`, or only the manifest's word. */
export interface KeySource {
  agent: string
  kind: 'ref' | 'agui' | 'acp' | 'claimed'
  /** For `ref`: the MCP servers whose env or headers hold the reference. */
  servers: string[]
}

export interface PackReview {
  token: string
  name: string
  description: string
  createdWith: string
  main: string
  agents: ReviewAgent[]
  skills: ReviewSkill[]
  workflows: ReviewAutomation[]
  routines: ReviewAutomation[]
  folders: { id: string; hint: string }[]
  keys: { env: string; agents: string[]; sources: KeySource[] }[]
  httpKeys: { id: string; label: string; usedBy: ReviewUse[] }[]
  chats: { id: string; label: string; usedBy: ReviewUse[] }[]
  emailAccounts: { id: string; label: string; usedBy: ReviewUse[] }[]
  local: Pick<PackLocal, 'apiKeys' | 'logins' | 'chats' | 'agentNames' | 'reserved'>
  defaults: PackChoices
}

const NAME_MAX = 100
const validName = (n: string): boolean => n.length > 0 && n.length <= NAME_MAX && NAME_PATTERN.test(n)

// ---- Agents ----

const emptyAgent = (packName: string): ReviewAgent => ({
  packName,
  engine: 'claude',
  model: null,
  description: '',
  tools: null,
  commands: [],
  servers: [],
  hooks: [],
  plugins: [],
  skillsOff: [],
  instructions: '',
  otherKeys: [],
  dropped: [],
  acp: null,
  agui: null,
  memory: null,
  computerUse: false,
  clash: false,
  suggestedName: packName,
  blocked: null
})

// The keys the review model already shows (an unreadable mcpServers or hooks block is named in `dropped`).
const SHOWN_KEYS = new Set([
  'name',
  'description',
  'model',
  'tools',
  'commands',
  'memory',
  'computerUse',
  'provider',
  'plugins',
  'skillsOff',
  'mcpServers',
  'hooks',
  'acp',
  'agui'
])
// Keys install deletes by name: a pack must not set its own permission mode, nor a folder on this machine. Merge keys (`isMergeKey`) go too, in any spelling.
const REMOVED_KEYS = new Set(['permissionMode', 'defaultFolder'])
const VALUE_MAX = 500

function otherKeysOf(yaml: string): ReviewAgent['otherKeys'] {
  const doc = YAML.parseDocument(yaml)
  if (!YAML.isMap(doc.contents)) return []
  const out: ReviewAgent['otherKeys'] = []
  for (const p of doc.contents.items) {
    if (!YAML.isScalar(p.key)) continue
    // A tagged merge key's value is a symbol: it is shown, and removed, as the `<<` it is.
    const merge = isMergeKey(p)
    const key = merge ? '<<' : String(p.key.value)
    if (SHOWN_KEYS.has(key)) continue
    let value: string
    try {
      value = (JSON.stringify((YAML.isNode(p.value) ? p.value.toJS(doc) : p.value) ?? null) ?? '').slice(0, VALUE_MAX)
    } catch {
      value = ''
    }
    out.push({ key, value, removed: merge || REMOVED_KEYS.has(key) })
  }
  return out
}

// A block the editor could not write back whole is deleted on install (its entries could not be matched to ids), so it is listed empty.
// A file that does not parse (or whose parse throws, as an alias bomb does) comes back blocked.
function agentOf(packName: string, text: string): ReviewAgent {
  const out = emptyAgent(packName)
  try {
    fill(out, text.replace(/^\uFEFF/, ''))
  } catch {
    return { ...emptyAgent(packName), blocked: PACK_TEXT.badAgent }
  }
  return out
}

function fill(out: ReviewAgent, text: string): void {
  const parsed = parseAgent(text)
  if (!parsed.ok) throw new Error('unreadable')
  const f = parsed.fields
  out.engine = f.provider ?? 'claude'
  out.model = f.model
  out.description = f.description
  out.tools = f.tools
  out.commands = (f.commands ?? []).map((c) => ({ name: c.name, description: c.description, prompt: c.prompt }))
  out.plugins = Object.entries(f.plugins ?? {}).map(([id, on]) => ({ id, on }))
  out.skillsOff = f.skillsOff ?? []
  out.instructions = parsed.body
  out.otherKeys = otherKeysOf(split(text)?.yaml ?? '')
  out.acp = f.acp ? { command: f.acp.command, args: f.acp.args } : null
  out.agui = f.agui ? { endpoint: f.agui.endpoint } : null
  out.memory = f.memory
  out.computerUse = f.computerUse === true
  if (f.mcpServers && !f.mcpServers.editable) out.dropped.push('mcpServers')
  if (f.hooks && !f.hooks.editable) out.dropped.push('hooks')
  if (f.mcpServers?.editable) {
    out.servers = f.mcpServers.entries.map(({ name, def }) => {
      const values = { ...def?.env, ...def?.headers }
      return {
        name,
        command: def?.command ?? null,
        args: def?.args ?? [],
        url: def?.url ?? null,
        envNames: Object.keys(values),
        blank: Object.entries(values)
          .filter(([, v]) => v === '')
          .map(([k]) => k)
      }
    })
  }
  if (f.hooks?.editable) out.hooks = hookIdsOf(f.hooks.config)
}

// ---- Skills ----

const dec = new TextDecoder()

function skillDescription(files: Map<string, Uint8Array>): string {
  const md = files.get('SKILL.md')
  const s = md && split(dec.decode(md).replace(/^﻿/, ''))
  if (!s) return ''
  try {
    const d = (YAML.parse(s.yaml) as { description?: unknown } | null)?.description
    return d === undefined || d === null ? '' : String(d)
  } catch {
    return ''
  }
}

// A skill is found by its frontmatter name (`listSkillDirs`), so the file must name the skill the pack says it is: a pack cannot
// install a skill under one name and have the CLI load it under another. No frontmatter or no name means the folder's name.
function skillBlocked(name: string, files: Map<string, Uint8Array>): string | null {
  const md = files.get('SKILL.md')
  if (!md) return PACK_TEXT.badSkill
  const s = split(dec.decode(md).replace(/^﻿/, ''))
  if (!s) return null
  let fm: unknown
  try {
    fm = YAML.parse(s.yaml)
  } catch {
    return PACK_TEXT.badSkill
  }
  const n = fm && typeof fm === 'object' && !Array.isArray(fm) ? (fm as Record<string, unknown>)['name'] : undefined
  const named = typeof n === 'string' && n !== '' ? n : name
  return named === name ? null : PACK_TEXT.badSkill
}

// ---- Workflows and routines ----

const FOLDER_RE = /\{\{pack:folder:[A-Za-z0-9-]{1,32}\}\}/g

/** The folder placeholder ids anywhere in a portable item, each once. */
function foldersOf(item: PortableWorkflow | PortableRoutine): string[] {
  const seen = new Set<string>()
  for (const m of JSON.stringify(item).matchAll(FOLDER_RE)) {
    const p = parsePlaceholder(m[0])
    if (p?.kind === 'folder') seen.add(p.id)
  }
  return [...seen]
}

function triggerLabel(t: PortableWorkflow['trigger'] | PortableRoutine['trigger']): string {
  switch (t.kind) {
    case 'manual':
      return 'Manual'
    case 'schedule':
      return `Schedule: ${describeSchedule(t.schedule)}`
    case 'webhook':
      return 'Webhook (a new secret is made)'
    case 'reply':
      return 'When a reply arrives'
    case 'todo':
      return 'When a to-do changes'
    case 'inbox':
      return 'When an inbox message arrives'
    case 'file':
      return 'When a file changes'
    case 'email':
      return 'When an email arrives'
  }
}

/** The host of a URL as written: after any `user@`, before the path. A templated or odd URL comes back whole, so nothing is hidden. */
export function hostOf(url: string): string {
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(url)
  if (!m) return url
  const authority = m[1]
  return authority.slice(authority.lastIndexOf('@') + 1) || url
}

const textOrNull = (v: string | undefined): string | null => (v === undefined || v === '' ? null : v)

function stepOf(s: PortableWorkflow['steps'][number]): ReviewStep {
  const out: ReviewStep = { id: s.id, kind: s.kind, name: s.name, http: null, prompt: null, system: null, chat: null }
  switch (s.kind) {
    case 'http': {
      const key = s.key === undefined ? null : parsePlaceholder(s.key)
      out.http = {
        method: s.method,
        url: s.url,
        headers: s.headers.map((h) => h.name),
        body: s.body !== undefined && s.body !== '',
        key: key?.kind === 'httpKey' ? key.id : null
      }
      break
    }
    case 'chat': {
      out.prompt = textOrNull(s.prompt)
      const chat = parsePlaceholder(s.chat)
      out.chat = chat?.kind === 'chat' ? chat.id : null
      break
    }
    case 'llm':
      out.prompt = textOrNull(s.prompt)
      out.system = textOrNull(s.system)
      break
    case 'agent':
    case 'foreach':
    case 'room':
      out.prompt = textOrNull(s.prompt)
      break
    default:
      break
  }
  return out
}

function workflowOf(w: PortableWorkflow, dropped: { workflow: string; field: string }[]): ReviewAutomation {
  const rules: ReviewAutomation['rules'] = []
  const localNetwork: ReviewAutomation['localNetwork'] = []
  for (const s of w.steps) {
    if (s.kind === 'room')
      (s.rules ?? []).forEach((r, index) => rules.push({ stepId: s.id, index, tool: r.tool, command: r.command ?? null }))
    if (s.kind === 'http' && s.allowLocalNetwork === true) localNetwork.push({ stepId: s.id, url: s.url })
  }
  return {
    id: w.packId,
    name: w.name,
    trigger: triggerLabel(w.trigger),
    steps: w.steps.filter((s) => s.kind !== 'trigger').map(stepOf),
    agents: agentsNamedByWorkflow(w),
    rules,
    localNetwork,
    calls: childWorkflowsOf(w),
    prompt: '',
    target: '',
    folders: foldersOf(w),
    needsChat: null,
    droppedFilters: dropped.filter((d) => d.workflow === w.packId).map((d) => d.field),
    blocked: null
  }
}

const idOf = (value: string): string => parsePlaceholder(value)?.id ?? value

function targetLabel(t: PortableRoutine['target']): string {
  switch (t.kind) {
    case 'new-chat': {
      const p = parsePlaceholder(t.cwd)
      return `New chat with ${t.agent}${p?.kind === 'folder' ? ` in folder ${p.id}` : ''}`
    }
    case 'new-group':
      return `New room: ${t.members.join(', ')}`
    case 'chat':
      return `Existing chat ${idOf(t.chatId)}`
  }
}

const routineOf = (r: PortableRoutine): ReviewAutomation => ({
  id: r.packId,
  name: r.name,
  trigger: triggerLabel(r.trigger),
  steps: [],
  agents: agentsNamedByRoutine(r),
  rules: [],
  localNetwork: [],
  calls: [],
  prompt: r.prompt,
  target: targetLabel(r.target),
  folders: foldersOf(r),
  needsChat: r.target.kind === 'chat' ? (parsePlaceholder(r.target.chatId)?.id ?? null) : null,
  droppedFilters: [],
  blocked: null
})

// ---- Where a pick goes ----

const BOM = /^\uFEFF/

/** Where `env` comes from for one pack agent that the manifest lists for it: the references in its files, else only the manifest's word. */
function keySourcesOf(env: string, agent: string, text: string): KeySource[] {
  const out: KeySource[] = []
  const servers = vaultRefServers(text).get(env)
  if (servers && servers.length > 0) out.push({ agent, kind: 'ref', servers })
  let parsed: ReturnType<typeof parseAgent> | null = null
  try {
    parsed = parseAgent(text.replace(BOM, ''))
  } catch {
    // An unreadable file has no reference to show; it is blocked on its own.
  }
  if (parsed?.ok) {
    if (parsed.fields.agui?.authKey === env) out.push({ agent, kind: 'agui', servers: [] })
    if (parsed.fields.acp?.authEnv.includes(env)) out.push({ agent, kind: 'acp', servers: [] })
  }
  return out.length > 0 ? out : [{ agent, kind: 'claimed', servers: [] }]
}

/** Where each HTTP key, chat and email account placeholder is used: the workflow's step, or a routine's chat target, or an email trigger. */
function usesOf(pack: Pack): { httpKeys: Map<string, ReviewUse[]>; chats: Map<string, ReviewUse[]>; emails: Map<string, ReviewUse[]> } {
  const out = { httpKeys: new Map<string, ReviewUse[]>(), chats: new Map<string, ReviewUse[]>(), emails: new Map<string, ReviewUse[]>() }
  const add = (map: Map<string, ReviewUse[]>, id: string, use: ReviewUse): void => void map.set(id, [...(map.get(id) ?? []), use])
  for (const { id } of pack.manifest.workflows) {
    const w = pack.workflows.get(id)
    if (!w) continue
    for (const s of w.steps) {
      const step = s.name || s.id
      if (s.kind === 'http' && s.key !== undefined) {
        const k = parsePlaceholder(s.key)
        if (k?.kind === 'httpKey') add(out.httpKeys, k.id, { item: w.name, step, detail: `${s.method} ${hostOf(s.url)}` })
      } else if (s.kind === 'chat') {
        const c = parsePlaceholder(s.chat)
        if (c?.kind === 'chat') add(out.chats, c.id, { item: w.name, step, detail: s.prompt })
      }
    }
    if (w.trigger.kind === 'email') {
      const a = parsePlaceholder(w.trigger.account)
      if (a?.kind === 'email') add(out.emails, a.id, { item: w.name, step: null, detail: triggerLabel(w.trigger) })
    }
  }
  for (const { id } of pack.manifest.routines) {
    const r = pack.routines.get(id)
    if (r?.target.kind !== 'chat') continue
    const c = parsePlaceholder(r.target.chatId)
    if (c?.kind === 'chat') add(out.chats, c.id, { item: r.name, step: null, detail: r.prompt })
  }
  return out
}

// ---- Review ----

const fold = (n: string): string => n.toLowerCase()
const none = (ids: string[]): Record<string, null> => Object.fromEntries(ids.map((id) => [id, null]))

/**
 * The first `<name>-N` (N from 2) that is free and a valid agent name. The name is cut so the suffix fits in 100 characters (a
 * hyphen left at the cut goes), and the search is bounded: N taken names cannot hide more than N candidates, so one is free by then.
 */
function freeName(name: string, taken: Set<string>): string {
  const candidate = (n: number): string => {
    const suffix = `-${n}`
    return `${name.slice(0, NAME_MAX - suffix.length).replace(/-+$/, '')}${suffix}`
  }
  for (let n = 2; n <= taken.size + 2; n++) {
    const c = candidate(n)
    if (!taken.has(fold(c)) && validName(c)) return c
  }
  // Not reached for a valid name; a short unique tail keeps the answer a valid name all the same.
  return `${name.slice(0, 80).replace(/-+$/, '')}-x${taken.size}`
}

/** What the importer sees for a parsed pack, with every choice at its default: all ticked, nothing risky opted in, pickers empty. */
export function reviewOf(pack: Pack, local: PackLocal, token: string, blocks: PackBlocks = {}): PackReview {
  const m = pack.manifest
  const reserved = new Set([...local.reserved, ZUMI_BOT_NAME])
  // Names compare without letter case: the agents folder may be on a file system that does not tell Foo.md from foo.md.
  const existing = new Set([...local.agentNames, ...reserved].map(fold))
  const taken = new Set([...existing, ...m.agents.map((a) => fold(a.name))])
  const agents = m.agents.map(({ name }) => {
    const a = agentOf(name, pack.agents.get(name) ?? '')
    a.clash = existing.has(fold(name))
    if (a.clash) {
      a.suggestedName = freeName(name, taken)
      taken.add(a.suggestedName)
    }
    a.blocked ??= blocks.agents?.[name] ?? null
    return a
  })
  const skillsHeld = new Set(local.skillNames.map(fold))

  const skills = m.skills.map((s): ReviewSkill => {
    const files = pack.skills.get(s.name) ?? new Map<string, Uint8Array>()
    return {
      name: s.name,
      description: skillDescription(files),
      files: s.files.map((path) => ({ path, bytes: files.get(path)?.byteLength ?? 0, exec: s.exec.includes(path) })),
      clash: skillsHeld.has(fold(s.name)),
      blocked: skillBlocked(s.name, files)
    }
  })
  const workflows = m.workflows.flatMap((w) => {
    const p = pack.workflows.get(w.id)
    return p ? [{ ...workflowOf(p, m.droppedFilters), blocked: blocks.workflows?.[w.id] ?? null }] : []
  })
  const routines = m.routines.flatMap((r) => {
    const p = pack.routines.get(r.id)
    return p ? [{ ...routineOf(p), blocked: blocks.routines?.[r.id] ?? null }] : []
  })

  const defaults: PackChoices = {
    agents: Object.fromEntries(
      agents.map((a) => [
        a.packName,
        {
          install: a.blocked === null,
          name: a.suggestedName,
          // Install is fail-closed: only an entry that is exactly true is kept, so every listed hook and server is ticked here.
          hooks: Object.fromEntries(a.hooks.map((h) => [h.id, true])),
          servers: Object.fromEntries(a.servers.map((s) => [s.name, true]))
        }
      ])
    ),
    skills: Object.fromEntries(skills.map((s) => [s.name, { install: s.blocked === null, replace: false }])),
    workflows: Object.fromEntries(
      workflows.map((w) => [
        w.id,
        {
          install: w.blocked === null,
          rules: Object.fromEntries(w.rules.map((r) => [`${r.stepId}/${r.index}`, false])),
          localNetwork: Object.fromEntries(w.localNetwork.map((n) => [n.stepId, false]))
        }
      ])
    ),
    routines: Object.fromEntries(routines.map((r) => [r.id, { install: r.blocked === null }])),
    folders: none(m.folders.map((f) => f.id)),
    keys: none(m.keys.map((k) => k.env)),
    httpKeys: none(m.httpKeys.map((k) => k.id)),
    chats: none(m.chats.map((c) => c.id)),
    emailAccounts: none(m.emailAccounts.map((e) => e.id))
  }

  const uses = usesOf(pack)
  const review: PackReview = {
    token,
    name: m.name,
    description: m.description,
    createdWith: m.createdWith,
    main: m.main,
    agents,
    skills,
    workflows,
    routines,
    folders: m.folders,
    keys: m.keys.map((k) => ({
      env: k.env,
      agents: k.agents,
      // Only agents of this pack, each once: a name the pack lists that it does not hold gets nothing.
      sources: [...new Set(k.agents)].flatMap((a) => (pack.agents.has(a) ? keySourcesOf(k.env, a, pack.agents.get(a) ?? '') : []))
    })),
    httpKeys: m.httpKeys.map((k) => ({ ...k, usedBy: uses.httpKeys.get(k.id) ?? [] })),
    chats: m.chats.map((k) => ({ ...k, usedBy: uses.chats.get(k.id) ?? [] })),
    emailAccounts: m.emailAccounts.map((k) => ({ ...k, usedBy: uses.emails.get(k.id) ?? [] })),
    local: { apiKeys: local.apiKeys, logins: local.logins, chats: local.chats, agentNames: local.agentNames, reserved: [...reserved] },
    defaults
  }
  // What needs a blocked item is unticked with it, as unticking it by hand would.
  for (const a of agents) if (a.blocked !== null) review.defaults = withAgentInstall(review, review.defaults, a.packName, false)
  for (const w of workflows) if (w.blocked !== null) review.defaults = withWorkflowInstall(review, review.defaults, w.id, false)
  return review
}

// ---- Rules of the dialog ----

/** Why Install is disabled, in a stable order: nothing selected (alone), agent names, automations missing an agent, folders not picked. */
export function installBlockers(review: PackReview, c: PackChoices): string[] {
  const agentOn = (n: string): boolean => c.agents[n]?.install === true
  const workflows = review.workflows.filter((w) => c.workflows[w.id]?.install === true)
  const routines = review.routines.filter((r) => c.routines[r.id]?.install === true)
  const skillsOn = review.skills.some((s) => c.skills[s.name]?.install === true)
  if (!review.agents.some((a) => agentOn(a.packName)) && !skillsOn && workflows.length === 0 && routines.length === 0)
    return [PACK_TEXT.nothingToInstall]

  const out: string[] = []
  // A ticked item the backend found unusable says why, even when a client sent it ticked against the defaults.
  for (const s of review.skills) if (c.skills[s.name]?.install === true && s.blocked !== null) out.push(s.blocked)
  for (const i of [...workflows, ...routines]) if (i.blocked !== null) out.push(i.blocked)
  // Taken: an existing or reserved agent name, compared without letter case. The pack names of clashing agents stay in the set too.
  const taken = new Set(
    [...review.local.agentNames, ...review.local.reserved, ...review.agents.filter((a) => a.clash).map((a) => a.packName)].map(fold)
  )
  const used = new Set<string>()
  for (const a of review.agents) {
    if (!agentOn(a.packName)) continue
    if (a.blocked !== null) {
      out.push(a.blocked)
      continue
    }
    const name = c.agents[a.packName].name
    if (!validName(name)) out.push(PACK_TEXT.nameInvalid)
    else if (taken.has(fold(name))) out.push(PACK_TEXT.nameTaken(name))
    else if (used.has(name)) out.push(PACK_TEXT.nameTwice(name))
    used.add(name)
  }
  for (const item of [...workflows, ...routines])
    for (const agent of item.agents)
      if (review.agents.some((a) => a.packName === agent) && !agentOn(agent)) out.push(PACK_TEXT.needsAgent(item.name, agent))
  for (const w of workflows)
    for (const child of w.calls) {
      const target = review.workflows.find((x) => x.id === child)
      if (target && c.workflows[child]?.install !== true) out.push(PACK_TEXT.needsWorkflow(w.name, target.name))
    }
  for (const r of routines) if (r.needsChat !== null && !c.chats[r.needsChat]) out.push(PACK_TEXT.pickChat(r.name))
  for (const f of review.folders) {
    if ([...workflows, ...routines].some((i) => i.folders.includes(f.id)) && !c.folders[f.id]) out.push(PACK_TEXT.pickFolder(f.hint))
  }
  return out
}

// Unticks the given workflows and, transitively, every workflow that calls one of them (a cycle ends: each is visited once).
function untickWorkflows(review: PackReview, workflows: PackChoices['workflows'], ids: string[]): void {
  const queue = [...ids]
  const seen = new Set<string>()
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (seen.has(id)) continue
    seen.add(id)
    if (workflows[id]) workflows[id] = { ...workflows[id], install: false }
    for (const w of review.workflows) if (w.calls.includes(id)) queue.push(w.id)
  }
}

/** The choices with one workflow ticked or unticked. Unticking also unticks every workflow that calls it, however deep. */
export function withWorkflowInstall(review: PackReview, c: PackChoices, packId: string, on: boolean): PackChoices {
  const next: PackChoices = { ...c, workflows: { ...c.workflows } }
  if (on) {
    if (next.workflows[packId]) next.workflows[packId] = { ...next.workflows[packId], install: true }
  } else untickWorkflows(review, next.workflows, [packId])
  return next
}

/** The choices with one agent ticked or unticked. Unticking also unticks the workflows (and their callers) and routines that name it. */
export function withAgentInstall(review: PackReview, c: PackChoices, packName: string, on: boolean): PackChoices {
  const next: PackChoices = {
    ...c,
    agents: { ...c.agents, [packName]: { ...c.agents[packName], install: on } },
    workflows: { ...c.workflows },
    routines: { ...c.routines }
  }
  if (!on) {
    untickWorkflows(
      review,
      next.workflows,
      review.workflows.filter((w) => w.agents.includes(packName)).map((w) => w.id)
    )
    for (const r of review.routines)
      if (r.agents.includes(packName) && next.routines[r.id]) next.routines[r.id] = { ...next.routines[r.id], install: false }
  }
  return next
}
