import { constants, promises as fs, type Dirent } from 'node:fs'
import { join, relative, sep } from 'node:path'
import {
  EXPORT_TEXT,
  PACK_FORMAT,
  PACK_LIMITS,
  PACK_TEXT,
  PACK_VERSION,
  assemblePack,
  clashingSkillPaths,
  unsafeSkillPath,
  type ExportPlan,
  type ExportPreview,
  type ExportRequest,
  type Pack,
  type PackManifest
} from '@zumibot/shared/agentPack'
import { homeHits, scrubAgentForExport, vaultRefsOf } from '@zumibot/shared/agentPackAgent'
import {
  PortableBuilder,
  agentsNamedByRoutine,
  agentsNamedByWorkflow,
  childWorkflowsOf,
  parsePortableRoutine,
  parsePortableWorkflow,
  type PortableLookup,
  type PortableRoutine,
  type PortableWorkflow
} from '@zumibot/shared/agentPackPortable'
import { NAME_PATTERN, parseAgent } from '@zumibot/shared/frontmatter'
import type { Routine } from '@zumibot/shared/routines'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../agents/agentStore'
import { readSkill, listSkillDirs } from '../extensions/skillFiles'
import type { RoutineStore } from '../routines/routineStore'
import type { VaultStore } from '../vault/vaultStore'
import type { WorkflowStore } from '../workflows/workflowStore'
import { PackError } from './zipFormat'

/** The stores export reads, and the facts about this machine it needs; narrow so tests hand it real stores or small fakes. */
export interface PackSources {
  agents: Pick<AgentStore, 'list' | 'read'>
  workflows: Pick<WorkflowStore, 'list'>
  routines: Pick<RoutineStore, 'list'>
  chats: { get(id: string): Promise<ChatMeta | null> }
  // status: a Vault that cannot be opened (keyMissing, keyMismatch) has no secrets to check against; the preview says so.
  vault: Pick<VaultStore, 'status' | 'list' | 'grantedTo' | 'secrets'>
  /** The user's skills folder (`<claude config dir>/skills`). */
  skillsRoot: string
  home: string
  user: string
  /** The app's version, written into the manifest. */
  version: string
  now(): number
}

export interface PackFile {
  name: string
  data: Buffer
  exec?: boolean
}

/** No agent has the requested name (an HTTP route answers 404 for it). */
export class UnknownAgentError extends PackError {
  constructor() {
    super(EXPORT_TEXT.noAgent)
    this.name = 'UnknownAgentError'
  }
}

// ---- Small helpers ----

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g
const LABEL_MAX = 200
const NAME_MAX = 100
const KEY_ENV = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const SECRET_MIN = 6
// One plain word this short (a weak test password, say) is ordinary text that agents use too; matching it would refuse them all.
const PLAIN_WORD = /^[A-Za-z]{1,11}$/

/** A label for the manifest: no control characters, at most 200 characters, since `parseManifest` refuses anything else. */
const clean = (s: string, max: number = LABEL_MAX): string => s.replace(CONTROL, '').slice(0, max)
const validName = (n: string): boolean => n.length > 0 && n.length <= NAME_MAX && NAME_PATTERN.test(n)
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const unique = <T>(list: T[]): T[] => [...new Set(list)]

/** Every string value of a JSON-like value, one per line: the text a person would read, with JSON's escapes undone. */
function stringsOf(v: unknown): string {
  const out: string[] = []
  const walk = (x: unknown): void => {
    if (typeof x === 'string') out.push(x)
    else if (Array.isArray(x)) x.forEach(walk)
    else if (x !== null && typeof x === 'object') Object.values(x).forEach(walk)
  }
  walk(v)
  return out.join('\n')
}

// ---- Skills ----

interface SkillFile {
  rel: string
  bytes: number
  exec: boolean
}
interface SkillItem {
  name: string
  description: string
  blocked: string | null
  /** The skill's folder; null for a link, which is never read. */
  dir: string | null
  files: SkillFile[]
}

const SKILL_FILES_MAX = 200
const SKILL_DEPTH = 4
const SKILL_MD_MAX = 1_000_000
const SKIP_FOLDERS = new Set(['synced', '.trash'])

// A file name a pack can hold: the rule the manifest parser and the importer apply (`unsafeSkillPath`), and the entry name within the zip's limit.
const entryOk = (name: string, rel: string): boolean => !unsafeSkillPath(rel) && `skills/${name}/${rel}`.length <= PACK_LIMITS.nameChars

/**
 * The files of a skill folder by the skills page's own rules (real folders and files only; links and special files are left out;
 * depth 4), with sizes and execute bits. `reason` says why the skill cannot go in a pack: too many files, a file name a pack
 * cannot hold, or a size over a limit. Stops reading as soon as a limit is crossed.
 */
async function skillTree(dir: string, name: string): Promise<{ files: SkillFile[]; reason: string | null }> {
  const files: SkillFile[] = []
  let total = 0
  let reason: string | null = null
  const walk = async (folder: string, depth: number): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await fs.readdir(folder, { withFileTypes: true })
    } catch {
      reason ??= EXPORT_TEXT.skillUnreadable
      return
    }
    entries.sort((a, b) => byName(a.name, b.name))
    for (const e of entries) {
      if (reason) return
      const path = join(folder, e.name)
      if (e.isDirectory()) {
        if (depth < SKILL_DEPTH) await walk(path, depth + 1)
        continue
      }
      if (!e.isFile()) continue
      const rel = relative(dir, path).split(sep).join('/')
      let st
      try {
        st = await fs.lstat(path)
      } catch {
        reason = EXPORT_TEXT.skillUnreadable
        return
      }
      total += st.size
      if (st.size > PACK_LIMITS.fileBytes || (rel === 'SKILL.md' && st.size > SKILL_MD_MAX) || total > PACK_LIMITS.totalBytes) {
        reason = EXPORT_TEXT.skillBig
        return
      }
      if (!entryOk(name, rel) || files.length >= SKILL_FILES_MAX + 1) {
        reason = EXPORT_TEXT.skillFiles
        return
      }
      files.push({ rel, bytes: st.size, exec: (st.mode & 0o111) !== 0 })
    }
  }
  await walk(dir, 1)
  // SKILL.md does not count against the file limit, as on the skills page.
  if (!reason && files.filter((f) => f.rel !== 'SKILL.md').length > SKILL_FILES_MAX) reason = EXPORT_TEXT.skillFiles
  // Two names the importer's file system may fold into one (or a file that is also a folder) cannot both be written.
  if (!reason && clashingSkillPaths(files.map((f) => f.rel))) reason = EXPORT_TEXT.skillFiles
  if (!reason && !files.some((f) => f.rel === 'SKILL.md')) reason = EXPORT_TEXT.skillUnreadable
  return { files, reason }
}

async function skillsOf(root: string): Promise<SkillItem[]> {
  const out: SkillItem[] = []
  const dirs = await listSkillDirs(root)
  for (const [name, dir] of dirs) {
    let description = ''
    try {
      description = (await readSkill(root, dir, 'user')).description
    } catch {
      out.push({ name, description, blocked: EXPORT_TEXT.skillUnreadable, dir: null, files: [] })
      continue
    }
    if (!validName(name)) {
      out.push({ name, description, blocked: EXPORT_TEXT.skillName, dir: null, files: [] })
      continue
    }
    const tree = await skillTree(dir, name)
    out.push({ name, description, blocked: tree.reason, dir, files: tree.files })
  }
  // A link is someone else's folder: it is listed, greyed, and never read.
  let entries: Dirent[] = []
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    // no skills folder
  }
  for (const e of entries) {
    if (e.isSymbolicLink() && !SKIP_FOLDERS.has(e.name) && !out.some((s) => s.name === e.name))
      out.push({ name: e.name, description: '', blocked: EXPORT_TEXT.skillLink, dir: null, files: [] })
  }
  return out.sort((a, b) => byName(a.name, b.name))
}

/** A regular file's bytes; a link that appeared since the folder was listed is refused, not followed. */
async function readRegular(path: string): Promise<Buffer> {
  try {
    const fh = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      if (!(await fh.stat()).isFile()) throw new Error('not a file')
      return await fh.readFile()
    } finally {
      await fh.close()
    }
  } catch {
    throw new PackError(EXPORT_TEXT.skillUnreadable)
  }
}

// ---- Agents ----

type AgentRead = { original: string; text: string } | { original: string | null; error: string }

interface Ctx {
  src: PackSources
  main: AgentSummary
  agents: Map<string, AgentSummary>
  workflows: Workflow[]
  workflowById: Map<string, Workflow>
  routines: Routine[]
  lookup: PortableLookup
  agentCache: Map<string, Promise<AgentRead>>
  probeCache: Map<string, { portable: PortableWorkflow } | { error: string }>
}

/** The agent's stored text, scrubbed for export; an `error` is the fixed sentence that blocks whatever needs the agent. */
function readAgent(ctx: Ctx, name: string): Promise<AgentRead> {
  let hit = ctx.agentCache.get(name)
  if (!hit) {
    hit = (async (): Promise<AgentRead> => {
      if (name === ZUMI_BOT_NAME) return { original: null, error: EXPORT_TEXT.zumiBot }
      const s = ctx.agents.get(name)
      const broken = { original: null, error: EXPORT_TEXT.agentBroken(clean(name)) }
      if (!s || s.error !== null || !validName(name)) return broken
      let original: string
      try {
        original = await ctx.src.agents.read(s.filePath)
      } catch {
        return broken
      }
      const scrubbed = scrubAgentForExport(original)
      if ('error' in scrubbed) return { original, error: scrubbed.error }
      // The importer parses this file whole and refuses one that does not parse (a YAML alias bomb in a key the scrub does not
      // walk: parseAgent reports it as not ok, an older one threw), so refuse it here rather than hand out a pack it would refuse.
      let ok: boolean
      try {
        ok = parseAgent(scrubbed.text).ok
      } catch {
        ok = false
      }
      if (!ok) return { original, error: PACK_TEXT.agentShape(clean(name)) }
      return { original, text: scrubbed.text }
    })()
    ctx.agentCache.set(name, hit)
  }
  return hit
}

/** The first reason one of these agents cannot be exported, or null. */
async function agentsBlocked(ctx: Ctx, names: string[]): Promise<string | null> {
  for (const n of names) {
    const r = await readAgent(ctx, n)
    if ('error' in r) return r.error
  }
  return null
}

function keysOf(ctx: Ctx, name: string, text: string): { env: string; source: 'ref' | 'grant' }[] {
  const out = new Map<string, 'ref' | 'grant'>()
  const add = (env: string | null | undefined, source: 'ref' | 'grant'): void => {
    // A name the manifest cannot hold is left out; the file keeps its reference.
    if (typeof env === 'string' && KEY_ENV.test(env) && !out.has(env)) out.set(env, source)
  }
  for (const env of vaultRefsOf(text)) add(env, 'ref')
  // `readAgent` already refused a file that does not parse; the plan reads the original, so this stays guarded too.
  let parsed: ReturnType<typeof parseAgent> | null = null
  try {
    parsed = parseAgent(text)
  } catch {
    // Only the Vault references and the grants count then.
  }
  if (parsed?.ok) {
    add(parsed.fields.agui?.authKey, 'ref')
    for (const env of parsed.fields.acp?.authEnv ?? []) add(env, 'ref')
  }
  for (const item of ctx.src.vault.grantedTo(name)) if (item.kind === 'apiKey') add(item.env, 'grant')
  return [...out].map(([env, source]) => ({ env, source }))
}

// ---- Workflows and routines ----

async function lookupOf(src: PackSources, workflows: Workflow[], routines: Routine[]): Promise<PortableLookup> {
  const rooms = new Set<string>()
  const chatIds = new Set<string>()
  for (const w of workflows) {
    for (const s of w.steps) {
      if (s.kind === 'room' && s.members === undefined && s.room !== '') rooms.add(s.room)
      if (s.kind === 'chat' && s.chat !== '') chatIds.add(s.chat)
    }
  }
  for (const r of routines) if (r.target.kind === 'chat' && r.target.chatId !== '') chatIds.add(r.target.chatId)
  const get = async (id: string): Promise<ChatMeta | null> => {
    try {
      return await src.chats.get(id)
    } catch {
      return null
    }
  }
  const roomEntries = await Promise.all(
    [...rooms].map(async (id) => {
      const meta = await get(id)
      return [id, meta?.group ? { members: [...meta.group.members], role: meta.group.role, cwd: meta.cwd } : null] as const
    })
  )
  const titles = await Promise.all([...chatIds].map(async (id) => [id, (await get(id))?.title] as const))
  const items = src.vault.list()
  return {
    rooms: Object.fromEntries(roomEntries),
    chatTitle: Object.fromEntries(
      titles.filter((t): t is readonly [string, string] => t[1] !== undefined).map(([id, t]) => [id, clean(t)])
    ),
    keyEnv: Object.fromEntries(items.flatMap((i) => (i.kind === 'apiKey' ? [[i.id, clean(i.env)] as const] : []))),
    loginName: Object.fromEntries(items.flatMap((i) => (i.kind === 'login' ? [[i.id, clean(i.name)] as const] : []))),
    workflowPackId: {}
  }
}

/** The portable form of a workflow as the pack would hold it, or why it cannot be (the same build and parse the import runs). */
function probe(ctx: Ctx, w: Workflow): { portable: PortableWorkflow } | { error: string } {
  let hit = ctx.probeCache.get(w.id)
  if (!hit) {
    // Every workflow stands for itself, so a Sub-workflow step is only refused when its child does not exist.
    const workflowPackId = Object.fromEntries(ctx.workflows.map((x) => [x.id, x.id]))
    const built = new PortableBuilder(ctx.src.home, { ...ctx.lookup, workflowPackId }).workflow(w, 'wf0')
    if ('error' in built) hit = built
    else {
      try {
        parsePortableWorkflow(JSON.parse(JSON.stringify(built)))
        hit = { portable: built }
      } catch {
        hit = { error: PACK_TEXT.badFile }
      }
    }
    ctx.probeCache.set(w.id, hit)
  }
  return hit
}

interface Closure {
  /** Workflow ids, the root first, then its children as met. */
  workflows: string[]
  agents: string[]
  error: string | null
}

/** A workflow, every sub-workflow it calls (transitively; a cycle ends where it comes back), and every agent any of them names. */
async function closureOf(ctx: Ctx, rootId: string): Promise<Closure> {
  const order: string[] = []
  const seen = new Set<string>()
  const agents = new Set<string>()
  const visit = (id: string): string | null => {
    if (seen.has(id)) return null
    seen.add(id)
    const w = ctx.workflowById.get(id)
    if (!w) return PACK_TEXT.workflowGone
    const p = probe(ctx, w)
    if ('error' in p) return p.error
    order.push(id)
    // The portable form, so the members of a template room count.
    for (const a of agentsNamedByWorkflow(p.portable)) agents.add(a)
    for (const child of childWorkflowsOf(w)) {
      const e = visit(child)
      if (e) return e
    }
    return null
  }
  const error = visit(rootId) ?? (await agentsBlocked(ctx, [...agents]))
  return error ? { workflows: [], agents: [], error } : { workflows: order, agents: [...agents], error: null }
}

function routinePortable(ctx: Ctx, r: Routine, packId: string): PortableRoutine | { error: string } {
  const built = new PortableBuilder(ctx.src.home, ctx.lookup).routine(r, packId)
  if ('error' in built) return built
  try {
    parsePortableRoutine(JSON.parse(JSON.stringify(built)))
    return built
  } catch {
    return { error: PACK_TEXT.badFile }
  }
}

// ---- Analysis shared by the plan and the build ----

interface Analysis {
  skills: SkillItem[]
  workflows: { w: Workflow; closure: Closure }[]
  routines: { r: Routine; agents: string[]; blocked: string | null }[]
}

async function context(src: PackSources, agent: string): Promise<Ctx> {
  if (agent === ZUMI_BOT_NAME) throw new PackError(EXPORT_TEXT.zumiBot)
  const list = await src.agents.list()
  const agents = new Map<string, AgentSummary>()
  // A name flagged as a duplicate has an error on every copy, so whichever is kept, the agent is unusable.
  for (const a of list) if (!agents.has(a.name) || agents.get(a.name)!.error !== null) agents.set(a.name, a)
  const main = agents.get(agent)
  if (!main) throw new UnknownAgentError()
  if (main.error !== null || !validName(agent)) throw new PackError(EXPORT_TEXT.agentBroken(clean(agent)))
  const workflows = await src.workflows.list()
  const routines = await src.routines.list()
  return {
    src,
    main,
    agents,
    workflows,
    workflowById: new Map(workflows.map((w) => [w.id, w])),
    routines,
    lookup: await lookupOf(src, workflows, routines),
    agentCache: new Map(),
    probeCache: new Map()
  }
}

async function analyse(ctx: Ctx): Promise<Analysis> {
  const main = ctx.main.name
  const workflows: Analysis['workflows'] = []
  for (const w of ctx.workflows) {
    const p = probe(ctx, w)
    // A workflow whose room is gone can still be listed (blocked) when it names the agent outright.
    const named = agentsNamedByWorkflow('portable' in p ? p.portable : w)
    if (named.includes(main)) workflows.push({ w, closure: await closureOf(ctx, w.id) })
  }
  const routines: Analysis['routines'] = []
  for (const r of ctx.routines) {
    const agents = agentsNamedByRoutine(r)
    if (!agents.includes(main)) continue
    const p = routinePortable(ctx, r, 'rt0')
    routines.push({ r, agents, blocked: 'error' in p ? p.error : await agentsBlocked(ctx, agents) })
  }
  return { skills: await skillsOf(ctx.src.skillsRoot), workflows, routines }
}

/** What the export dialog offers for one agent, and what each choice pulls in. */
export async function exportPlan(src: PackSources, agent: string): Promise<ExportPlan> {
  const ctx = await context(src, agent)
  const a = await analyse(ctx)
  const main = await readAgent(ctx, agent)
  const others = (names: string[]): string[] => names.filter((n) => n !== agent)
  return {
    agent,
    skills: a.skills.map((s) => ({ name: s.name, description: s.description, blocked: s.blocked })),
    workflows: a.workflows.map(({ w, closure }) => ({
      id: w.id,
      name: w.name,
      adds: closure.error
        ? { agents: [], workflows: [] }
        : {
            agents: others(closure.agents),
            workflows: closure.workflows.slice(1).map((id) => ctx.workflowById.get(id)!.name)
          },
      blocked: closure.error
    })),
    routines: a.routines.map(({ r, agents, blocked }) => ({
      id: r.id,
      name: r.name,
      adds: { agents: blocked ? [] : others(agents) },
      blocked
    })),
    keys: main.original === null ? [] : keysOf(ctx, agent, main.original)
  }
}

// ---- Build ----

/** A finder of the Vault's literal secrets in a file's bytes: values (also as JSON writes them escaped; not one plain word under 12 letters) and card numbers (digits, or with single spaces or dashes). */
function secretFinder(vault: Pick<PackSources['vault'], 'secrets'>): (data: Buffer) => boolean {
  const { values, cards } = vault.secrets()
  const needles = values
    // Like a login password: a value this short would match any file (the Vault form asks for more, a stored one may not have).
    .filter((v) => v.length >= SECRET_MIN && !PLAIN_WORD.test(v))
    .flatMap((v) => {
      const escaped = JSON.stringify(v).slice(1, -1)
      return [Buffer.from(v, 'utf8'), ...(escaped === v ? [] : [Buffer.from(escaped, 'utf8')])]
    })
  const runs = cards.filter((d) => /^\d{12,19}$/.test(d)).map((d) => new RegExp(d.split('').join('[\\s-]?')))
  return (data) => {
    if (needles.some((n) => data.includes(n))) return true
    if (runs.length === 0) return false
    // Digits are ASCII, so latin1 keeps every byte as itself.
    const s = data.toString('latin1')
    return runs.some((re) => re.test(s))
  }
}

const json = (v: unknown): Buffer => Buffer.from(JSON.stringify(v, null, 2) + '\n', 'utf8')

/**
 * The pack for a request: the main agent, the chosen skills, workflows (with their sub-workflows) and routines, and every other
 * agent they name. Agent files are scrubbed, machine values are placeholders, and nothing is returned if a Vault secret is in any
 * file. Throws `PackError` (a fixed sentence) when it cannot, `UnknownAgentError` when the agent does not exist.
 */
export async function buildPack(
  src: PackSources,
  req: ExportRequest
): Promise<{ pack: Pack; files: PackFile[]; homeHits: string[]; keys: ExportPreview['keys'] }> {
  const ctx = await context(src, req.agent)
  const a = await analyse(ctx)

  const skills = req.skills.map((name) => {
    const s = a.skills.find((x) => x.name === name)
    if (!s) throw new PackError(EXPORT_TEXT.notOffered)
    if (s.blocked) throw new PackError(s.blocked)
    return s
  })
  const roots = req.workflows.map((id) => {
    const x = a.workflows.find((c) => c.w.id === id)
    if (!x) throw new PackError(EXPORT_TEXT.notOffered)
    if (x.closure.error) throw new PackError(x.closure.error)
    return x
  })
  const routines = req.routines.map((id) => {
    const x = a.routines.find((c) => c.r.id === id)
    if (!x) throw new PackError(EXPORT_TEXT.notOffered)
    if (x.blocked) throw new PackError(x.blocked)
    return x
  })

  // Stored order, so the same choice always gives the same pack ids.
  const chosen = new Set(req.workflows)
  const workflowIds = unique(a.workflows.filter(({ w }) => chosen.has(w.id)).flatMap(({ closure }) => closure.workflows))
  const packIds = Object.fromEntries(workflowIds.map((id, i) => [id, `wf${i + 1}`]))
  const chosenRoutines = new Set(routines.map((x) => x.r.id))
  const routineList = a.routines.filter(({ r }) => chosenRoutines.has(r.id)).map(({ r }) => r)

  const main = req.agent
  const agentNames = unique([
    main,
    // A closure holds the agents of its sub-workflows too.
    ...roots.flatMap((x) => x.closure.agents),
    ...routines.flatMap((x) => x.agents)
  ])
  const agentFiles: { name: string; text: string }[] = []
  const keyRows = new Map<string, string[]>()
  // Every name any agent could ask for, left-out ones too, so the dialog can tick one back.
  const offered = new Map<string, { agents: string[]; source: 'ref' | 'grant' }>()
  const omit = new Set(req.omitKeys)
  for (const name of agentNames) {
    const r = await readAgent(ctx, name)
    if ('error' in r) throw new PackError(r.error)
    agentFiles.push({ name, text: r.text })
    // A granted-only name can be left out; a name the file itself refers to cannot.
    for (const k of keysOf(ctx, name, r.text)) {
      const seen = offered.get(k.env)
      offered.set(k.env, {
        agents: [...(seen?.agents ?? []), name],
        source: seen?.source === 'ref' || k.source === 'ref' ? 'ref' : 'grant'
      })
      if (k.source === 'grant' && omit.has(k.env)) continue
      keyRows.set(k.env, [...(keyRows.get(k.env) ?? []), name])
    }
  }

  const builder = new PortableBuilder(src.home, { ...ctx.lookup, workflowPackId: packIds })
  const workflowFiles: { id: string; w: Workflow; p: PortableWorkflow }[] = []
  for (const id of workflowIds) {
    const w = ctx.workflowById.get(id)!
    const p = builder.workflow(w, packIds[id]!)
    if ('error' in p) throw new PackError(p.error)
    workflowFiles.push({ id: packIds[id]!, w, p })
  }
  const routineFiles: { id: string; r: Routine; p: PortableRoutine }[] = []
  for (const [i, r] of routineList.entries()) {
    const p = builder.routine(r, `rt${i + 1}`)
    if ('error' in p) throw new PackError(p.error)
    routineFiles.push({ id: `rt${i + 1}`, r, p })
  }
  // The builder's own labels and hints are the exporter's text: no control characters, cut to what a manifest holds.
  const refs = builder.refs()
  const labelled = (rows: { id: string; label: string }[]) => rows.map((e) => ({ id: e.id, label: clean(e.label) }))

  const skillFiles: { skill: SkillItem; rel: string; data: Buffer; exec: boolean }[] = []
  for (const s of skills) {
    for (const f of s.files)
      skillFiles.push({ skill: s, rel: f.rel, data: await readRegular(join(s.dir!, ...f.rel.split('/'))), exec: f.exec })
  }

  const manifest: PackManifest = {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    name: req.name,
    description: req.description,
    createdWith: clean(src.version, 64),
    createdAt: new Date(src.now()).toISOString(),
    main,
    agents: agentFiles.map((f) => ({ name: f.name, file: `agents/${f.name}.md` })),
    skills: skills.map((s) => ({
      name: s.name,
      dir: `skills/${s.name}`,
      files: ['SKILL.md', ...s.files.map((f) => f.rel).filter((r) => r !== 'SKILL.md')],
      exec: s.files.filter((f) => f.exec).map((f) => f.rel)
    })),
    workflows: workflowFiles.map((f) => ({ id: f.id, file: `workflows/${f.id}.json` })),
    routines: routineFiles.map((f) => ({ id: f.id, file: `routines/${f.id}.json` })),
    folders: refs.folders.map((f) => ({ id: f.id, hint: clean(f.hint).replace(/[\\/]/g, '') || 'folder' })),
    keys: [...keyRows].map(([env, agents]) => ({ env, agents })),
    httpKeys: labelled(refs.httpKeys),
    chats: labelled(refs.chats),
    emailAccounts: labelled(refs.emailAccounts),
    droppedFilters: refs.droppedFilters.map((d) => ({ workflow: d.workflow, field: d.field.slice(0, 1_000) }))
  }

  const files: PackFile[] = [
    { name: 'manifest.json', data: json(manifest) },
    ...agentFiles.map((f) => ({ name: `agents/${f.name}.md`, data: Buffer.from(f.text, 'utf8') })),
    ...skillFiles.map((f) => ({ name: `skills/${f.skill.name}/${f.rel}`, data: f.data, exec: f.exec })),
    ...workflowFiles.map((f) => ({ name: `workflows/${f.id}.json`, data: json(f.p) })),
    ...routineFiles.map((f) => ({ name: `routines/${f.id}.json`, data: json(f.p) }))
  ]

  // What the importer would refuse for size, caught here so the exporter hears it first.
  let total = 0
  for (const f of files) {
    total += f.data.length
    if (f.data.length > PACK_LIMITS.fileBytes || total > PACK_LIMITS.totalBytes) throw new PackError(PACK_TEXT.tooBig)
  }

  // The belt: whatever the scrub missed, a literal Vault secret never leaves. Only the file is named.
  const hasSecret = secretFinder(src.vault)
  for (const f of files) if (hasSecret(f.data)) throw new PackError(PACK_TEXT.secretInFile(f.name))

  const scan: { label: string; text: string }[] = [
    { label: 'pack details', text: stringsOf(manifest) },
    ...agentFiles.map((f) => ({ label: `agent ${f.name}`, text: f.text })),
    ...skillFiles.map((f) => ({ label: clean(`skill ${f.skill.name} · ${f.rel}`), text: f.data.toString('utf8') })),
    ...workflowFiles.map((f) => ({ label: clean(`workflow ${f.w.name}`, 80), text: stringsOf(f.p) })),
    ...routineFiles.map((f) => ({ label: clean(`routine ${f.r.name}`, 80), text: stringsOf(f.p) }))
  ]
  const hits = homeHits(scan, src.home, src.user)

  // The importer's own parse: a pack it would refuse is never handed out.
  const pack = assemblePack(new Map(files.map((f) => [f.name, f.data])))
  if ('error' in pack) throw new PackError(pack.error)
  return { pack, files, homeHits: hits, keys: [...offered].map(([env, k]) => ({ env, agents: k.agents, source: k.source })) }
}
