// Agent packs (.zumipack): limits and fixed sentences shared by the server and the UI, the manifest, the placeholders
// that stand for machine-only values, and pack assembly. Pure, no `node:` imports.
import { NAME_PATTERN } from './frontmatter'
import { parsePortableRoutine, parsePortableWorkflow, type PortableRoutine, type PortableWorkflow } from './agentPackPortable'
import type { PackReview } from './agentPackReview'

export const PACK_LIMITS = {
  entries: 1000,
  fileBytes: 10_485_760,
  totalBytes: 52_428_800,
  uploadBytes: 26_214_400,
  ratio: 200,
  // Small text packs well past 200:1 legitimately; the ratio guard only matters for big entries.
  ratioMinBytes: 1_048_576,
  nameChars: 200,
  depth: 6,
  descriptionChars: 300,
  staged: 3,
  stagedMs: 1_800_000,
  // An agent file is read and parsed whole; the agents folder's own files are small, so a megabyte is generous.
  agentBytes: 1_000_000
} as const

/** Every sentence a pack error or note may show; zip paths, file contents and values never reach the page. */
export const PACK_TEXT = {
  notZip: 'That file is not a valid agent pack.',
  unsafeEntry: 'This pack contains a file name that is not allowed.',
  tooBig: 'This pack is too large to import.',
  tooMany: 'This pack contains too many files.',
  unsupported: 'This pack uses a zip feature that is not supported.',
  badManifest: 'This pack has a missing or invalid manifest.',
  newerVersion: 'This pack was made by a newer version of ZumiBot. Update ZumiBot and try again.',
  missingFile: 'This pack is missing a file its manifest lists.',
  unlistedFile: 'This pack contains a file its manifest does not list.',
  notText: 'This pack contains a text file that is not valid UTF-8.',
  badFile: 'This pack contains a workflow or routine that is not valid.',
  roomGone: 'A room one of these workflows uses no longer exists, so the workflow cannot be exported.',
  workflowGone: 'A workflow one of these workflows calls is not part of the pack, so it cannot be exported.',
  expired: 'This pack was closed after 30 minutes. Upload it again.',
  nameTaken: (name: string) => `An agent named ${name} already exists.`,
  nothingToInstall: 'Nothing is selected to install.',
  nameInvalid: 'An agent name may use only lowercase letters, numbers and single hyphens, up to 100 characters.',
  nameTwice: (name: string) => `Two agents cannot both be named ${name}.`,
  needsAgent: (item: string, agent: string) => `${item} needs the agent ${agent}, which is not selected.`,
  badAgent: "This agent's file can't be read, so it can't be installed.",
  badSkill: "This skill's file can't be read, or its name does not match the pack, so it can't be installed.",
  skillTaken: (name: string) => `A skill folder named ${name} already exists.`,
  badChoice: 'One of the selected folders, keys, chats or accounts is no longer available.',
  needsWorkflow: (item: string, child: string) => `${item} calls the workflow ${child}, which is not selected.`,
  pickChat: (item: string) => `Pick a chat for ${item}.`,
  pickFolder: (hint: string) => `Pick a folder for ${hint}.`,
  secretInFile: (file: string) => `${file} contains what looks like a secret, so the pack was refused.`,
  agentShape: (name: string) => `${name}'s MCP servers or hooks can't be read safely. Open it in Agent Studio and save it first.`,
  exportFailed: 'The pack could not be exported.',
  installFailed: 'The pack could not be installed.'
} as const

export const PACK_FORMAT = 'zumibot-pack'
export const PACK_VERSION = 1
export const PACK_EXT = '.zumipack'

/** What a skill keeps from `skillFiles.ts`: files beside SKILL.md, how deep a file may sit, and SKILL.md's size. */
const SKILL_LIMITS = { files: 200, depth: 4, skillMdBytes: 1_000_000 } as const
const NAME_MAX = 100

export interface PackManifest {
  format: typeof PACK_FORMAT
  version: typeof PACK_VERSION
  name: string
  description: string
  createdWith: string
  createdAt: string
  main: string
  agents: { name: string; file: string }[]
  skills: { name: string; dir: string; files: string[]; exec: string[] }[]
  workflows: { id: string; file: string }[]
  routines: { id: string; file: string }[]
  folders: { id: string; hint: string }[]
  keys: { env: string; agents: string[] }[]
  httpKeys: { id: string; label: string }[]
  chats: { id: string; label: string }[]
  emailAccounts: { id: string; label: string }[]
  droppedFilters: { workflow: string; field: string }[]
}

// ---- Placeholders ----

export type PlaceholderKind = 'folder' | 'httpKey' | 'chat' | 'email'

/** The text that stands for a machine-only value in a workflow or routine; the id names a manifest entry. */
export const placeholder = (kind: PlaceholderKind, id: string): string => `{{pack:${kind}:${id}}}`

const PLACEHOLDER_ID = /^[A-Za-z0-9-]{1,32}$/
const PLACEHOLDER_RE = /^\{\{pack:(folder|httpKey|chat|email):([A-Za-z0-9-]{1,32})\}\}$/

/** The kind and id of a value that is exactly one placeholder; text around or beside it is not one. */
export function parsePlaceholder(s: string): { kind: PlaceholderKind; id: string } | null {
  const m = PLACEHOLDER_RE.exec(s)
  return m ? { kind: m[1] as PlaceholderKind, id: m[2] } : null
}

// ---- Manifest ----

/** Every name a zip entry may have. The manifest's own paths must match it too, so one pattern guards both. */
export const ENTRY_RE =
  /^(manifest\.json|agents\/[a-z0-9-]+\.md|skills\/[a-z0-9-]+\/[^\u0000]+|workflows\/[A-Za-z0-9-]+\.json|routines\/[A-Za-z0-9-]+\.json)$/

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isName = (v: unknown): v is string => isStr(v, NAME_MAX) && NAME_PATTERN.test(v)
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
const PACK_ID = /^[A-Za-z0-9-]{1,64}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

class Refuse extends Error {}
const refuse = (sentence: string = PACK_TEXT.badManifest): never => {
  throw new Refuse(sentence)
}
const rows = (v: unknown, max: number = PACK_LIMITS.entries): Obj[] =>
  Array.isArray(v) && v.length <= max && v.every(isObj) ? (v as Obj[]) : refuse()
const unique = (values: string[]): void => {
  if (new Set(values).size !== values.length) refuse()
}

// C0 and C1 controls (and DEL), the line and paragraph separators, and the bidi marks that make a name read differently than it is.
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH_CHAR = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

/**
 * Whether a file path inside a skill folder cannot travel in a pack: empty, a backslash, a drive letter, a control, separator or bidi
 * character, an empty, `.` or `..` segment, or deeper than a skill may go. One rule for export, the manifest and the importer, so a
 * skill the exporter lists can always be installed.
 */
export function unsafeSkillPath(path: string): boolean {
  if (path === '' || path.includes('\\') || UNSAFE_PATH_CHAR.test(path) || /^[A-Za-z]:/.test(path)) return true
  const parts = path.split('/')
  return parts.length > SKILL_LIMITS.depth || parts.some((p) => p === '' || p === '.' || p === '..')
}

/** Whether these paths cannot all be written: two that differ only in letter case (the importer's file system may fold them), or a file that is also a folder. */
export function clashingSkillPaths(paths: string[]): boolean {
  const seen = new Set<string>()
  const parents = new Set<string>()
  for (const path of paths) {
    const key = path.toLowerCase()
    if (seen.has(key)) return true
    seen.add(key)
    const parts = key.split('/')
    for (let i = 1; i < parts.length; i++) parents.add(parts.slice(0, i).join('/'))
  }
  for (const key of seen) if (parents.has(key)) return true
  return false
}

// A file inside a skill folder: `unsafeSkillPath` above, and none of the names clashes with another.
function skillFilePath(f: unknown): string {
  if (typeof f !== 'string' || f === '') return refuse()
  return unsafeSkillPath(f) ? refuse(PACK_TEXT.unsafeEntry) : f
}

function parseSkill(o: Obj): PackManifest['skills'][number] {
  if (!isName(o.name) || o.dir !== `skills/${o.name}` || !Array.isArray(o.files) || !Array.isArray(o.exec)) return refuse()
  const files = o.files.map(skillFilePath)
  if (clashingSkillPaths(files)) refuse(PACK_TEXT.unsafeEntry)
  if (!files.includes('SKILL.md')) refuse()
  // SKILL.md does not count: skillFiles.ts lists the files beside it.
  if (files.length - 1 > SKILL_LIMITS.files) refuse(PACK_TEXT.tooMany)
  const exec = o.exec.map((f) => (typeof f === 'string' && files.includes(f) ? f : refuse()))
  unique(exec)
  for (const f of files) {
    const entry = `${o.dir}/${f}`
    if (!ENTRY_RE.test(entry) || entry.length > PACK_LIMITS.nameChars) refuse(PACK_TEXT.unsafeEntry)
  }
  return { name: o.name, dir: o.dir, files, exec }
}

const placeholderId = (o: Obj): string => (typeof o.id === 'string' && PLACEHOLDER_ID.test(o.id) ? o.id : refuse())

/** The manifest of a pack, rebuilt key by key (unknown keys are ignored, so additions stay version 1), or the sentence that refuses it. */
export function parseManifest(text: string): PackManifest | { error: string } {
  try {
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return refuse()
    }
    if (!isObj(raw) || raw.format !== PACK_FORMAT || typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 1)
      return refuse()
    if (raw.version > PACK_VERSION) return refuse(PACK_TEXT.newerVersion)
    if (
      !isName(raw.name) ||
      !isStr(raw.description, PACK_LIMITS.descriptionChars) ||
      !isStr(raw.createdWith, 64) ||
      !isStr(raw.createdAt, 64) ||
      typeof raw.main !== 'string'
    )
      return refuse()

    const agents = rows(raw.agents).map((a) =>
      isName(a.name) && a.file === `agents/${a.name}.md` ? { name: a.name, file: a.file } : refuse()
    )
    unique(agents.map((a) => a.name))
    if (!agents.some((a) => a.name === raw.main)) refuse()
    const skills = rows(raw.skills).map(parseSkill)
    unique(skills.map((s) => s.name))
    const workflows = rows(raw.workflows).map((w) =>
      typeof w.id === 'string' && PACK_ID.test(w.id) && w.file === `workflows/${w.id}.json` ? { id: w.id, file: w.file } : refuse()
    )
    unique(workflows.map((w) => w.id))
    const routines = rows(raw.routines).map((r) =>
      typeof r.id === 'string' && PACK_ID.test(r.id) && r.file === `routines/${r.id}.json` ? { id: r.id, file: r.file } : refuse()
    )
    unique(routines.map((r) => r.id))

    const folders = rows(raw.folders).map((f) => {
      const id = placeholderId(f)
      // A hint is one folder name, never a path: a separator would let a full path of the exporter's through.
      return isStr(f.hint, 200) && f.hint !== '' && !/[\\/]/.test(f.hint) && !CONTROL.test(f.hint) ? { id, hint: f.hint } : refuse()
    })
    unique(folders.map((f) => f.id))
    const refList = (v: unknown): { id: string; label: string }[] => {
      const out = rows(v).map((e) => {
        const id = placeholderId(e)
        return isStr(e.label, 200) && !CONTROL.test(e.label) ? { id, label: e.label } : refuse()
      })
      unique(out.map((e) => e.id))
      return out
    }
    const keys = rows(raw.keys).map((k) =>
      typeof k.env === 'string' && ENV_NAME.test(k.env) && Array.isArray(k.agents) && k.agents.every((a) => isStr(a, NAME_MAX))
        ? { env: k.env, agents: k.agents as string[] }
        : refuse()
    )
    unique(keys.map((k) => k.env))
    // Added after the first sketch of the format, so a manifest without it still reads.
    const droppedFilters = rows(raw.droppedFilters ?? []).map((d) =>
      isStr(d.workflow, 64) && isStr(d.field, 1_000) ? { workflow: d.workflow, field: d.field } : refuse()
    )

    const listed = 1 + agents.length + workflows.length + routines.length + skills.reduce((n, s) => n + s.files.length, 0)
    if (listed > PACK_LIMITS.entries) refuse(PACK_TEXT.tooMany)
    return {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      name: raw.name,
      description: raw.description,
      createdWith: raw.createdWith,
      createdAt: raw.createdAt,
      main: raw.main,
      agents,
      skills,
      workflows,
      routines,
      folders,
      keys,
      httpKeys: refList(raw.httpKeys),
      chats: refList(raw.chats),
      emailAccounts: refList(raw.emailAccounts),
      droppedFilters
    }
  } catch (e) {
    if (e instanceof Refuse) return { error: e.message }
    throw e
  }
}

// ---- Assembly ----

export interface Pack {
  manifest: PackManifest
  /** Agent name → the file's text, exactly as stored (a BOM stays). */
  agents: Map<string, string>
  /** Skill name → file path inside the skill → bytes. */
  skills: Map<string, Map<string, Uint8Array>>
  workflows: Map<string, PortableWorkflow>
  routines: Map<string, PortableRoutine>
}

const strict = new TextDecoder('utf-8', { fatal: true })
const keepBom = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
function decode(bytes: Uint8Array, d: TextDecoder = strict): string {
  try {
    return d.decode(bytes)
  } catch {
    return refuse(PACK_TEXT.notText)
  }
}

function portable<T extends { packId: string }>(bytes: Uint8Array, id: string, parse: (v: unknown) => T): T {
  const text = decode(bytes)
  let item: T
  try {
    item = parse(JSON.parse(text))
  } catch {
    return refuse(PACK_TEXT.badFile)
  }
  return item.packId === id ? item : refuse(PACK_TEXT.badFile)
}

/**
 * The parsed pack of a zip's entries (name → bytes; the zip reader has already vetted the names). The entries must be exactly
 * the files the manifest lists, text files must be UTF-8, and skills keep the limits of the skills folder.
 */
export function assemblePack(entries: Map<string, Uint8Array>): Pack | { error: string } {
  try {
    const manifestBytes = entries.get('manifest.json')
    if (!manifestBytes) return refuse()
    let manifestText: string
    try {
      manifestText = strict.decode(manifestBytes)
    } catch {
      return refuse()
    }
    const manifest = parseManifest(manifestText)
    if ('error' in manifest) return manifest

    const listed = new Set<string>(['manifest.json'])
    for (const a of manifest.agents) listed.add(a.file)
    for (const w of manifest.workflows) listed.add(w.file)
    for (const r of manifest.routines) listed.add(r.file)
    for (const s of manifest.skills) for (const f of s.files) listed.add(`${s.dir}/${f}`)
    for (const name of entries.keys()) if (!listed.has(name)) refuse(PACK_TEXT.unlistedFile)
    const get = (name: string): Uint8Array => entries.get(name) ?? refuse(PACK_TEXT.missingFile)
    for (const name of listed) get(name)

    for (const a of manifest.agents) if (get(a.file).byteLength > PACK_LIMITS.agentBytes) refuse(PACK_TEXT.tooBig)
    const agents = new Map(manifest.agents.map((a) => [a.name, decode(get(a.file), keepBom)]))
    const skills = new Map<string, Map<string, Uint8Array>>()
    for (const s of manifest.skills) {
      const skill = get(`${s.dir}/SKILL.md`)
      if (skill.byteLength > SKILL_LIMITS.skillMdBytes) refuse(PACK_TEXT.tooBig)
      decode(skill, keepBom)
      skills.set(s.name, new Map(s.files.map((f) => [f, get(`${s.dir}/${f}`)])))
    }
    const workflows = new Map(manifest.workflows.map((w) => [w.id, portable(get(w.file), w.id, parsePortableWorkflow)]))
    const routines = new Map(manifest.routines.map((r) => [r.id, portable(get(r.file), r.id, parsePortableRoutine)]))
    return { manifest, agents, skills, workflows, routines }
  } catch (e) {
    if (e instanceof Refuse) return { error: e.message }
    throw e
  }
}

/** The download name: the pack's name without path or control characters, at most 80 characters, then `.zumipack`. */
export function packFileName(name: string): string {
  const base = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 80)
    .trim()
  return `${base || 'agent-pack'}${PACK_EXT}`
}

// ---- Install result ----

/**
 * What an install did. `agents` are the names written (after renames), `skills` the folder names, `workflows` and `routines` the new
 * ids; `main` is the pack's main agent under its final name, or null when it was not installed. A failure is a fixed sentence.
 */
export type InstallResult =
  | { ok: true; main: string | null; agents: string[]; skills: string[]; workflows: string[]; routines: string[] }
  | { ok: false; error: string }

// ---- Export request, plan and preview ----

export const PACK_EXPORT_ROUTE = '/api/packs/export'
export const PACK_STAGE_ROUTE = '/api/packs/stage'

/** What the export dialog asks for. Every field is checked by `parseExportRequest`: it arrives from the client. */
export interface ExportRequest {
  /** The main agent. */
  agent: string
  /** The pack's name (also its download name). */
  name: string
  description: string
  /** User skills, by name. */
  skills: string[]
  /** Workflow ids; the plan lists which ones may be chosen. */
  workflows: string[]
  routines: string[]
  /** Key names (env names) the exporter leaves out; only a name that is just granted (no reference needs it) can go. */
  omitKeys: string[]
}

/** What the dialog offers for one main agent, with what each choice pulls in. `blocked` is a fixed sentence: why it cannot go in a pack. */
export interface ExportPlan {
  agent: string
  skills: { name: string; description: string; blocked: string | null }[]
  workflows: { id: string; name: string; adds: { agents: string[]; workflows: string[] }; blocked: string | null }[]
  routines: { id: string; name: string; adds: { agents: string[] }; blocked: string | null }[]
  /** The main agent's key names: `ref` (a Vault reference, an AG-UI authKey or an ACP authEnv, which the agent needs) or `grant` (granted, may be left out). */
  keys: { env: string; source: 'ref' | 'grant' }[]
}

/** What will be shared, as the importer will see it. On `error` the review is empty. */
export interface ExportPreview {
  review: Omit<PackReview, 'token' | 'local' | 'defaults'>
  /** Labels of the files that hold the exporter's home folder or user name. */
  homeHits: string[]
  /**
   * Every key name the pack's agents may ask for, with the agents that do: all of them, also names left out by `omitKeys`, so the dialog
   * can tick one back. Only a `grant` name can be left out. Empty on `error`.
   */
  keys: { env: string; agents: string[]; source: 'ref' | 'grant' }[]
  /** The Vault cannot be opened (key missing or wrong), so no secret of the exporter's could be checked for: the dialog warns, and Download still works. */
  vaultUnchecked: boolean
  error: string | null
}

/** Fixed sentences of the export: why something is blocked, or the whole export refused. Never a path or a value. */
export const EXPORT_TEXT = {
  noAgent: 'That agent does not exist.',
  zumiBot: 'Zumi Bot cannot be part of a pack.',
  agentBroken: (name: string) => `The agent ${name} cannot be read or its name cannot be used in a pack, so this cannot be exported.`,
  notOffered: 'That item is not available to export.',
  skillLink: 'This skill is a link to another folder, so it cannot be shared.',
  skillUnreadable: 'This skill cannot be read.',
  skillName: 'This skill has a name a pack cannot hold. A name may use only lowercase letters, numbers and single hyphens.',
  skillFiles: 'This skill has too many files, or a file name a pack cannot hold.',
  skillBig: 'This skill is too large to share.'
} as const

const EXPORT_ITEMS = 200
const EXPORT_ITEM_CHARS = 100
const KEY_ENV = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

function itemList(v: unknown, pattern?: RegExp): string[] | null {
  if (!Array.isArray(v) || v.length > EXPORT_ITEMS) return null
  for (const x of v) {
    if (!isStr(x, EXPORT_ITEM_CHARS) || x === '' || CONTROL.test(x) || (pattern && !pattern.test(x))) return null
  }
  return [...new Set(v as string[])]
}

/** The request a client sent, rebuilt field by field, or null when any field is malformed. */
export function parseExportRequest(v: unknown): ExportRequest | null {
  if (!isObj(v) || !isName(v.agent) || !isName(v.name) || !isStr(v.description, PACK_LIMITS.descriptionChars)) return null
  const skills = itemList(v.skills)
  const workflows = itemList(v.workflows)
  const routines = itemList(v.routines)
  const omitKeys = itemList(v.omitKeys, KEY_ENV)
  if (!skills || !workflows || !routines || !omitKeys) return null
  return { agent: v.agent, name: v.name, description: v.description, skills, workflows, routines, omitKeys }
}

/** The download URL of a request; the lists repeat their parameter (`skill`, `workflow`, `routine`, `omitKey`). */
export function packExportUrl(r: ExportRequest): string {
  const q = new URLSearchParams({ agent: r.agent, name: r.name, description: r.description })
  for (const s of r.skills) q.append('skill', s)
  for (const w of r.workflows) q.append('workflow', w)
  for (const x of r.routines) q.append('routine', x)
  for (const k of r.omitKeys) q.append('omitKey', k)
  return `${PACK_EXPORT_ROUTE}?${q.toString()}`
}

export function parsePackExportQuery(q: URLSearchParams): ExportRequest | null {
  return parseExportRequest({
    agent: q.get('agent'),
    name: q.get('name'),
    description: q.get('description') ?? '',
    skills: q.getAll('skill'),
    workflows: q.getAll('workflow'),
    routines: q.getAll('routine'),
    omitKeys: q.getAll('omitKey')
  })
}
