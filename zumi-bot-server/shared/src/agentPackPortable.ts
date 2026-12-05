// Agent packs: workflows and routines as machine-independent JSON. Export swaps every machine-only value for a
// `{{pack:<kind>:<id>}}` placeholder (PortableBuilder); install turns the JSON back into save inputs (fromPortable*).
// Pure, no `node:` imports. Full validation of the install inputs is the install step's; the parsers here check shape.
import { PACK_TEXT, parsePlaceholder, placeholder, type PackManifest, type PlaceholderKind } from './agentPack'
import { keepSecretValue } from './agentPackAgent'
import type { CommandPick } from './commands'
import { assertNever } from './engine'
import {
  limitPolicyOf,
  missedPolicyOf,
  sessionPolicyOf,
  type LimitPolicy,
  type MissedPolicy,
  type Routine,
  type RoutineInput,
  type RoutineTarget,
  type RoutineTrigger,
  type SessionPolicy
} from './routines'
import { parseSchedule } from './schedule'
import { INVALID_WORKFLOW, parseWorkflowInput } from './workflowInput'
import type { Step, StepRule, TriggerFilter, Workflow, WorkflowInput, WorkflowTrigger } from './workflows'

export type PortableWorkflow = Omit<WorkflowInput, 'id' | 'enabled'> & { packId: string }
export type PortableRoutine = Omit<RoutineInput, 'id' | 'enabled' | 'quiet' | 'endsAt'> & { packId: string } // a pack never carries a quiet watch

/** What the exporter's server knows that the stored workflows and routines only name by id. */
export interface PortableLookup {
  /** A template room's chat id → what its Room step becomes; null when the room is gone. */
  rooms: Record<string, { members: string[]; role: string; cwd: string } | null>
  chatTitle: Record<string, string>
  /** A Vault API key's item id → its env name. */
  keyEnv: Record<string, string>
  /** A Vault login's id → its name. */
  loginName: Record<string, string>
  /** A workflow's id → its pack id, for every workflow in the pack. */
  workflowPackId: Record<string, string>
}

interface Seen {
  folders: Map<string, { id: string; hint: string }>
  httpKeys: Map<string, { id: string; label: string }>
  chats: Map<string, { id: string; label: string }>
  emails: Map<string, { id: string; label: string }>
  dropped: { workflow: string; field: string }[]
}
type Refs = Pick<PackManifest, 'folders' | 'httpKeys' | 'chats' | 'emailAccounts' | 'droppedFilters'>

const TEMPLATES = /\{\{[^}]+\}\}/g
const CREDENTIAL_HEADER = /token|key|secret|password|auth|cookie/i
const EVENT_TRIGGERS: readonly string[] = ['reply', 'todo', 'inbox', 'file', 'email']
const HINT_MAX = 200

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined)

/** A filter's field as the event body names it, with the `body.` prefix every stored filter has taken off. */
const fieldOf = (f: TriggerFilter): string => (f.field.startsWith('body.') ? f.field.slice(5) : f.field)
/**
 * A filter on a field that names the exporter's machine cannot travel: chat and workflow ids, any folder or path (the chat's
 * folder, a file event's `folder`, its `files` list and each file's `path`).
 */
const machineField = (field: string): boolean =>
  ['chat', 'chat.id', 'workflow', 'workflow.id', 'folder', 'files'].includes(field) ||
  field.startsWith('files.') ||
  ['folder', 'path'].includes(field.slice(field.lastIndexOf('.') + 1))
/** A filter on `agent` (exact match) names an agent, so the pack pulls it in and a rename follows it. */
const agentFilter = (f: TriggerFilter): boolean => fieldOf(f) === 'agent' && f.op === undefined

const hasFilters = (t: WorkflowTrigger): t is Extract<WorkflowTrigger, { filters: TriggerFilter[] }> => 'filters' in t

// ---- Export ----

// One folder path per id, whatever spelling: trailing separators and the Windows slash do not make a second folder.
const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '')
const lastSegment = (p: string): string => p.split('/').filter(Boolean).pop() ?? ''

export class PortableBuilder {
  private readonly home: string
  private seen: Seen = { folders: new Map(), httpKeys: new Map(), chats: new Map(), emails: new Map(), dropped: [] }

  constructor(
    home: string,
    private readonly lookup: PortableLookup
  ) {
    this.home = normPath(home)
  }

  /** An error when a template room or a sub-workflow cannot travel; nothing of that workflow is then kept in refs(). */
  workflow(w: Workflow, packId: string): PortableWorkflow | { error: string } {
    return this.atomic(() => {
      const steps: Step[] = []
      for (const s of w.steps) {
        const out = this.step(s)
        if ('error' in out) return out
        steps.push(out.step)
      }
      return {
        packId,
        name: w.name,
        timeZone: w.timeZone,
        trigger: this.trigger(w.trigger, packId),
        steps,
        edges: w.edges.map((e) => ({ ...e })),
        ...(w.notes ? { notes: w.notes } : {}),
        ...(w.groups ? { groups: w.groups } : {}),
        ...(w.spendCap !== undefined ? { spendCap: w.spendCap } : {}),
        ...(w.limitPolicy ? { limitPolicy: w.limitPolicy } : {}),
        ...(w.missedPolicy ? { missedPolicy: w.missedPolicy } : {})
      }
    })
  }

  routine(r: Routine, packId: string): PortableRoutine | { error: string } {
    return this.atomic(() => ({
      packId,
      name: r.name,
      timeZone: r.timeZone,
      trigger: this.routineTrigger(r.trigger),
      target: this.target(r.target),
      prompt: r.prompt,
      limitPolicy: limitPolicyOf(r),
      missedPolicy: missedPolicyOf(r),
      sessionPolicy: sessionPolicyOf(r),
      command: r.command ?? null,
      ...(r.spendCap !== undefined ? { spendCap: r.spendCap } : {})
    }))
  }

  refs(): Refs {
    return {
      folders: [...this.seen.folders.values()],
      httpKeys: [...this.seen.httpKeys.values()],
      chats: [...this.seen.chats.values()],
      emailAccounts: [...this.seen.emails.values()],
      droppedFilters: this.seen.dropped.map((d) => ({ ...d }))
    }
  }

  // A refused item leaves no placeholder ids behind, so the manifest never lists a folder only a skipped workflow used.
  private atomic<T>(build: () => T | { error: string }): T | { error: string } {
    const before: Seen = {
      folders: new Map(this.seen.folders),
      httpKeys: new Map(this.seen.httpKeys),
      chats: new Map(this.seen.chats),
      emails: new Map(this.seen.emails),
      dropped: [...this.seen.dropped]
    }
    const out = build()
    if (typeof out === 'object' && out !== null && 'error' in out) this.seen = before
    return out
  }

  private folder(path: string): string {
    if (path === '') return ''
    const norm = normPath(path)
    const seen = this.seen.folders.get(norm)
    if (seen) return placeholder('folder', seen.id)
    const slashed = this.home.replace(/\\/g, '/')
    // The home folder, anything above it, and the root all name the user, so they get the neutral hint.
    const atOrAboveHome = norm === slashed || norm === '' || norm === '~' || slashed.startsWith(`${norm}/`)
    const id = `f${this.seen.folders.size + 1}`
    this.seen.folders.set(norm, { id, hint: atOrAboveHome ? 'home' : lastSegment(norm).slice(0, HINT_MAX) || 'folder' })
    return placeholder('folder', id)
  }

  private labelled(
    map: Map<string, { id: string; label: string }>,
    prefix: string,
    kind: PlaceholderKind,
    key: string,
    label: string
  ): string {
    if (key === '') return ''
    const seen = map.get(key)
    if (seen) return placeholder(kind, seen.id)
    const id = `${prefix}${map.size + 1}`
    map.set(key, { id, label })
    return placeholder(kind, id)
  }
  private httpKey = (id: string): string => this.labelled(this.seen.httpKeys, 'k', 'httpKey', id, own(this.lookup.keyEnv, id) ?? 'key')
  private chat = (id: string): string => this.labelled(this.seen.chats, 'c', 'chat', id, own(this.lookup.chatTitle, id) ?? 'chat')
  private email = (id: string): string => this.labelled(this.seen.emails, 'e', 'email', id, own(this.lookup.loginName, id) ?? 'account')

  private step(s: Step): { step: Step } | { error: string } {
    switch (s.kind) {
      case 'trigger':
      case 'llm':
      case 'condition':
      case 'approval':
      case 'wait':
      case 'notify':
      case 'transform':
        return { step: s }
      case 'agent':
      case 'foreach':
        return { step: { ...s, cwd: this.folder(s.cwd) } }
      case 'room': {
        const { section: _section, ...rest } = s
        if (s.members !== undefined) return { step: { ...rest, cwd: this.folder(s.cwd ?? '') } }
        // Neither a template nor members: a half-made step, which problemsOf flags after install.
        if (s.room === '') return { step: rest }
        const room = own(this.lookup.rooms, s.room)
        if (!room) return { error: PACK_TEXT.roomGone }
        return { step: { ...rest, room: '', members: [...room.members], role: room.role, cwd: this.folder(room.cwd) } }
      }
      case 'http': {
        const { key, ...rest } = s
        return {
          step: {
            ...rest,
            headers: s.headers.map((h) => ({
              name: h.name,
              value: !CREDENTIAL_HEADER.test(h.name) || keepSecretValue(h.value, TEMPLATES) ? h.value : ''
            })),
            ...(key ? { key: this.httpKey(key) } : {})
          }
        }
      }
      case 'workflow': {
        if (s.workflow === '') return { step: s }
        const child = own(this.lookup.workflowPackId, s.workflow)
        return child === undefined ? { error: PACK_TEXT.workflowGone } : { step: { ...s, workflow: child } }
      }
      case 'chat':
        return { step: { ...s, chat: this.chat(s.chat) } }
      // A recording's vault item ids are the exporter's: each fill goes out as "pick one", the importer's own vault answers it.
      case 'browser':
        return { step: { ...s, actions: s.actions.map((x) => (x.op === 'fill' ? { ...x, item: null } : x)) } }
      default:
        return assertNever(s)
    }
  }

  private trigger(t: WorkflowTrigger, packId: string): WorkflowTrigger {
    switch (t.kind) {
      case 'manual':
      case 'schedule':
        return t
      case 'webhook':
        return { ...t, sample: null }
      case 'reply':
      case 'todo':
      case 'inbox':
        return { ...t, filters: this.keptFilters(t.filters, packId) }
      case 'file':
        return { ...t, path: this.folder(t.path), filters: this.keptFilters(t.filters, packId) }
      case 'email':
        return { ...t, account: this.email(t.account), filters: this.keptFilters(t.filters, packId) }
      default:
        return assertNever(t)
    }
  }

  private keptFilters(filters: TriggerFilter[], packId: string): TriggerFilter[] {
    return filters.filter((f) => {
      if (!machineField(fieldOf(f))) return true
      if (!this.seen.dropped.some((d) => d.workflow === packId && d.field === f.field))
        this.seen.dropped.push({ workflow: packId, field: f.field })
      return false
    })
  }

  private routineTrigger(t: RoutineTrigger): RoutineTrigger {
    switch (t.kind) {
      case 'manual':
      case 'schedule':
        return t
      case 'webhook':
        return { ...t, sample: null }
      default:
        return assertNever(t)
    }
  }

  private target(t: RoutineTarget): RoutineTarget {
    switch (t.kind) {
      case 'new-chat':
        return { ...t, cwd: this.folder(t.cwd) }
      case 'new-group': {
        const { section: _section, ...rest } = t
        return { ...rest, cwd: this.folder(t.cwd) }
      }
      case 'chat':
        return { kind: 'chat', chatId: this.chat(t.chatId) }
      default:
        return assertNever(t)
    }
  }
}

// ---- Agents and children a workflow or routine names ----

const add = (out: Set<string>, name: string | undefined): void => {
  if (name) out.add(name)
}

/** Every agent a workflow names, in first-seen order: Agent and For each steps, Room members, rules, command picks, agent filters. */
export function agentsNamedByWorkflow(w: Workflow | PortableWorkflow): string[] {
  const out = new Set<string>()
  for (const s of w.steps) {
    switch (s.kind) {
      case 'agent':
      case 'foreach':
        add(out, s.agent)
        add(out, s.command?.agent)
        break
      case 'room':
        for (const m of s.members ?? []) add(out, m)
        for (const r of s.rules ?? []) add(out, r.agent)
        add(out, s.command?.agent)
        break
      case 'chat':
        add(out, s.command?.agent)
        break
      case 'browser':
        add(out, s.agent)
        break
      case 'trigger':
      case 'llm':
      case 'condition':
      case 'approval':
      case 'wait':
      case 'notify':
      case 'http':
      case 'transform':
      case 'workflow':
        break
      default:
        assertNever(s)
    }
  }
  // Only an event's own `agent` field is a reference; a webhook's body is whatever the caller sends.
  if (EVENT_TRIGGERS.includes(w.trigger.kind) && hasFilters(w.trigger))
    for (const f of w.trigger.filters) if (agentFilter(f)) add(out, f.equals)
  return [...out]
}

export function agentsNamedByRoutine(r: Routine | PortableRoutine): string[] {
  const out = new Set<string>()
  const t = r.target
  switch (t.kind) {
    case 'new-chat':
      add(out, t.agent)
      break
    case 'new-group':
      for (const m of t.members) add(out, m)
      break
    case 'chat':
      break
    default:
      assertNever(t)
  }
  add(out, r.command?.agent)
  return [...out]
}

/** The workflow ids (or pack ids, in a portable one) its Sub-workflow steps call. */
export function childWorkflowsOf(w: Workflow | PortableWorkflow): string[] {
  const out = new Set<string>()
  for (const s of w.steps) if (s.kind === 'workflow' && s.workflow) out.add(s.workflow)
  return [...out]
}

// ---- Install ----

export interface PortableFill {
  /** Placeholder id → the picked folder; null or absent = none picked. Same for the three below. */
  folders: Record<string, string | null>
  httpKeys: Record<string, string | null>
  chats: Record<string, string | null>
  emailAccounts: Record<string, string | null>
  /** A child's pack id → the id it was installed under. */
  workflowIds: Record<string, string>
  /** Old agent name → new name. */
  renames: Record<string, string>
  keepRule(stepId: string, index: number): boolean
  keepLocalNetwork(stepId: string): boolean
}

// A value that is not the expected placeholder is dropped too: a pack never smuggles in a machine value of its own.
function fillRef(value: string, kind: PlaceholderKind, picks: Record<string, string | null>): string {
  const ph = parsePlaceholder(value)
  return ph && ph.kind === kind ? (own(picks, ph.id) ?? '') : ''
}

const renamer =
  (fill: PortableFill) =>
  (name: string): string =>
    own(fill.renames, name) ?? name

/**
 * Renames the agents a text mentions: `@old` becomes `@new` when the `@` starts the text or follows whitespace or punctuation
 * and the whole name ends there, so `@coder-x`, `@coders` and `me@coder` stay. Applied to what an agent or a room's moderator reads.
 */
export function renameMentions(text: string, renames: Record<string, string>): string {
  if (Object.keys(renames).length === 0) return text
  return text.replace(/(?<![\p{L}\p{N}_@])@([A-Za-z0-9_-]+)/gu, (m, name: string) => {
    const to = own(renames, name)
    return to === undefined ? m : `@${to}`
  })
}

const renamedPick = (c: CommandPick | undefined, rn: (n: string) => string): { command?: CommandPick } =>
  c ? { command: { ...c, agent: rn(c.agent) } } : {}

function fillStep(s: Step, fill: PortableFill, rn: (n: string) => string): Step {
  switch (s.kind) {
    case 'trigger':
    case 'llm':
    case 'condition':
    case 'approval':
    case 'wait':
    case 'notify':
    case 'transform':
      return s
    case 'agent':
    case 'foreach': {
      const { command: _c, ...rest } = s
      return {
        ...rest,
        agent: rn(s.agent),
        prompt: renameMentions(s.prompt, fill.renames),
        cwd: fillRef(s.cwd, 'folder', fill.folders),
        ...renamedPick(s.command, rn)
      }
    }
    case 'room': {
      // A template room and a sidebar section are ids of the exporter's machine: a pack's room is always the members form.
      const { command: _c, rules: _r, section: _s, ...rest } = s
      const rules: StepRule[] = (s.rules ?? [])
        .filter((_, i) => fill.keepRule(s.id, i))
        .map((r) => (r.agent ? { ...r, agent: rn(r.agent) } : r))
      return {
        ...rest,
        room: '',
        prompt: renameMentions(s.prompt, fill.renames),
        ...(s.role !== undefined ? { role: renameMentions(s.role, fill.renames) } : {}),
        ...(s.members ? { members: s.members.map(rn) } : {}),
        ...(s.cwd !== undefined ? { cwd: fillRef(s.cwd, 'folder', fill.folders) } : {}),
        ...(rules.length ? { rules } : {}),
        ...renamedPick(s.command, rn)
      }
    }
    case 'http': {
      const { key, allowLocalNetwork, ...rest } = s
      return {
        ...rest,
        ...(key !== undefined ? { key: fillRef(key, 'httpKey', fill.httpKeys) } : {}),
        ...(allowLocalNetwork && fill.keepLocalNetwork(s.id) ? { allowLocalNetwork } : {})
      }
    }
    case 'workflow':
      return { ...s, workflow: own(fill.workflowIds, s.workflow) ?? '' }
    case 'browser':
      return { ...s, agent: rn(s.agent) }
    case 'chat': {
      const { command: _c, ...rest } = s
      return {
        ...rest,
        chat: fillRef(s.chat, 'chat', fill.chats),
        prompt: renameMentions(s.prompt, fill.renames),
        ...renamedPick(s.command, rn)
      }
    }
    default:
      return assertNever(s)
  }
}

function fillTrigger(t: WorkflowTrigger, fill: PortableFill, rn: (n: string) => string): WorkflowTrigger {
  const filters = (list: TriggerFilter[]): TriggerFilter[] => list.map((f) => (agentFilter(f) ? { ...f, equals: rn(f.equals) } : f))
  switch (t.kind) {
    case 'manual':
    case 'schedule':
    case 'webhook':
      return t
    case 'reply':
    case 'todo':
    case 'inbox':
      return { ...t, filters: filters(t.filters) }
    case 'file':
      return { ...t, path: fillRef(t.path, 'folder', fill.folders), filters: filters(t.filters) }
    case 'email':
      return { ...t, account: fillRef(t.account, 'email', fill.emailAccounts), filters: filters(t.filters) }
    default:
      return assertNever(t)
  }
}

/** The save input of an installed workflow: off, new, every placeholder filled and every rename applied. */
export function fromPortableWorkflow(p: PortableWorkflow, fill: PortableFill): WorkflowInput {
  const { packId: _packId, ...rest } = p
  const rn = renamer(fill)
  return {
    ...rest,
    id: null,
    enabled: false,
    trigger: fillTrigger(p.trigger, fill, rn),
    steps: p.steps.map((s) => fillStep(s, fill, rn))
  }
}

export function fromPortableRoutine(p: PortableRoutine, fill: PortableFill): RoutineInput {
  const { packId: _packId, ...rest } = p
  const rn = renamer(fill)
  const t = p.target
  let target: RoutineTarget
  switch (t.kind) {
    case 'new-chat':
      target = {
        kind: 'new-chat',
        agent: rn(t.agent),
        cwd: fillRef(t.cwd, 'folder', fill.folders),
        ...(t.title !== undefined ? { title: t.title } : {})
      }
      break
    case 'new-group':
      // Built key by key: a section is a sidebar id of the exporter's machine and never comes through.
      target = {
        kind: 'new-group',
        members: t.members.map(rn),
        role: renameMentions(t.role, fill.renames),
        cwd: fillRef(t.cwd, 'folder', fill.folders),
        ...(t.title !== undefined ? { title: t.title } : {})
      }
      break
    case 'chat':
      target = { kind: 'chat', chatId: fillRef(t.chatId, 'chat', fill.chats) }
      break
    default:
      return assertNever(t)
  }
  return {
    ...rest,
    id: null,
    enabled: false,
    quiet: false,
    endsAt: null,
    target,
    prompt: renameMentions(p.prompt, fill.renames),
    command: p.command ? { ...p.command, agent: rn(p.command.agent) } : null
  }
}

// ---- Reading a pack's JSON ----

const PACK_ID = /^[A-Za-z0-9-]{1,64}$/
type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

// Step ids are plain ids (`key` and `chat` are checked as ids by the workflow parser), and a placeholder is not one, so
// they cross the parser as a stand-in and come back. The stand-in is longer than any id a placeholder holds.
const LENT = 'zzpack-'
const lend = (v: unknown, kind: 'httpKey' | 'chat'): unknown => {
  const ph = typeof v === 'string' ? parsePlaceholder(v) : null
  return ph && ph.kind === kind ? `${LENT}${kind}-${ph.id}` : v
}
const unlend = (v: string | undefined, kind: 'httpKey' | 'chat'): string | undefined =>
  v !== undefined && v.startsWith(`${LENT}${kind}-`) ? placeholder(kind, v.slice(`${LENT}${kind}-`.length)) : v

/** Throws when the JSON is not a portable workflow (the workflow parser's refusal, or a missing or unsafe pack id). */
export function parsePortableWorkflow(v: unknown): PortableWorkflow {
  if (!isObj(v) || typeof v.packId !== 'string' || !PACK_ID.test(v.packId) || !Array.isArray(v.steps)) throw new Error(INVALID_WORKFLOW)
  const { packId, steps, ...rest } = v
  const lent = (steps as unknown[]).map((s) => {
    if (!isObj(s)) return s
    if (s.kind === 'http') return { ...s, key: lend(s.key, 'httpKey') }
    if (s.kind === 'chat') return { ...s, chat: lend(s.chat, 'chat') }
    return s
  })
  const { id: _id, enabled: _enabled, ...input } = parseWorkflowInput({ ...rest, steps: lent, id: null, enabled: false })
  return {
    ...input,
    steps: input.steps.map((s) => {
      if (s.kind === 'http') {
        const { key, ...r } = s
        const back = unlend(key, 'httpKey')
        return { ...r, ...(back !== undefined ? { key: back } : {}) }
      }
      return s.kind === 'chat' ? { ...s, chat: unlend(s.chat, 'chat')! } : s
    }),
    packId
  }
}

const fail = (): never => {
  throw new Error('Invalid routine')
}
const str = (v: unknown): string => (typeof v === 'string' ? v : fail())
const oneOf = <T extends string>(v: unknown, values: readonly T[]): T => (values.includes(v as T) ? (v as T) : fail())
const optStr = (v: unknown): string | undefined => (v === undefined || v === null ? undefined : str(v))

/**
 * Throws unless the JSON has the shape of a routine's save input (without id and enabled, with a pack id): primitive types and
 * the known trigger and target kinds. Limits and the rest are checked when the pack is installed.
 */
export function parsePortableRoutine(v: unknown): PortableRoutine {
  if (!isObj(v)) return fail()
  const packId = str(v.packId)
  if (!PACK_ID.test(packId)) fail()
  const t = isObj(v.trigger) ? v.trigger : fail()
  let trigger: RoutineTrigger
  switch (oneOf(t.kind, ['manual', 'schedule', 'webhook'] as const)) {
    case 'manual':
      trigger = { kind: 'manual' }
      break
    case 'schedule':
      trigger = { kind: 'schedule', schedule: parseSchedule(t.schedule) ?? fail() }
      break
    case 'webhook': {
      const condition = optStr(t.condition)
      trigger = { kind: 'webhook', sample: null, ...(condition ? { condition } : {}) }
      break
    }
  }
  const g = isObj(v.target) ? v.target : fail()
  const title = optStr(g.title)
  let target: RoutineTarget
  switch (oneOf(g.kind, ['new-chat', 'new-group', 'chat'] as const)) {
    case 'new-chat':
      target = { kind: 'new-chat', agent: str(g.agent), cwd: str(g.cwd), ...(title !== undefined ? { title } : {}) }
      break
    case 'new-group': {
      const members = Array.isArray(g.members) ? g.members.map(str) : fail()
      target = { kind: 'new-group', members, role: str(g.role), cwd: str(g.cwd), ...(title !== undefined ? { title } : {}) }
      break
    }
    case 'chat':
      target = { kind: 'chat', chatId: str(g.chatId) }
      break
  }
  let command: CommandPick | null = null
  if (v.command !== undefined && v.command !== null) {
    const c = isObj(v.command) ? v.command : fail()
    command = { agent: str(c.agent), name: str(c.name) }
  }
  if (v.spendCap !== undefined && v.spendCap !== null && (typeof v.spendCap !== 'number' || !Number.isFinite(v.spendCap))) fail()
  return {
    packId,
    name: str(v.name),
    timeZone: str(v.timeZone),
    trigger,
    target,
    prompt: str(v.prompt),
    limitPolicy: oneOf<LimitPolicy>(v.limitPolicy, ['wait', 'skip']),
    missedPolicy: oneOf<MissedPolicy>(v.missedPolicy, ['run-once', 'skip']),
    sessionPolicy: oneOf<SessionPolicy>(v.sessionPolicy, ['continue', 'fresh']),
    command,
    ...(typeof v.spendCap === 'number' ? { spendCap: v.spendCap } : {})
  }
}
