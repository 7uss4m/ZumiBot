// Agent packs: the import side on the server. `reviewFor` is what a staged pack shows (nothing is written); `installPack` writes
// what the user ticked, all or nothing. A pack comes from a stranger, so nothing of it is written before Install, only what the
// review showed and the user left ticked is written, and every value a client picked is checked again against the live state.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { PACK_TEXT, type InstallResult, type Pack } from '@zumibot/shared/agentPack'
import { prepareAgentForInstall } from '@zumibot/shared/agentPackAgent'
import { parsePackChoices } from '@zumibot/shared/agentPackChoices'
import {
  fromPortableRoutine,
  fromPortableWorkflow,
  type PortableFill,
  type PortableRoutine,
  type PortableWorkflow
} from '@zumibot/shared/agentPackPortable'
import {
  installBlockers,
  reviewOf,
  type PackBlocks,
  type PackChoices,
  type PackLocal,
  type PackReview
} from '@zumibot/shared/agentPackReview'
import { parseAgent, validateFields, type AgentFields, type ParsedAgent } from '@zumibot/shared/frontmatter'
import { envNameError, type VaultInput, type VaultItem } from '@zumibot/shared/vault'
import { parseWorkflowInput } from '@zumibot/shared/workflowInput'
import type { RoutineInput } from '@zumibot/shared/routines'
import type { WorkflowInput } from '@zumibot/shared/workflows'
import type { ChatMeta } from '@zumibot/shared/types'
import type { AgentStore } from '../agents/agentStore'
import { createSkillFolder, listSkillDirs } from '../extensions/skillFiles'
import { parseRoutineInput } from '../routines/routineInput'
import type { RoutineEditing } from '../routines/routineEditing'
import type { VaultStore } from '../vault/vaultStore'
import type { WorkflowEditing } from '../workflows/workflowEditing'

/** What import reads and writes: narrow, so a test hands it real stores or small fakes. */
export interface InstallDeps {
  agents: Pick<AgentStore, 'list' | 'save' | 'trash'>
  workflows: Pick<WorkflowEditing, 'save' | 'remove'>
  routines: Pick<RoutineEditing, 'save' | 'remove'>
  vault: Pick<VaultStore, 'list' | 'save'>
  chats: { list(): Promise<ChatMeta[]> }
  /** The user's skills folder (`<claude config dir>/skills`). */
  skillsRoot: string
  /** Where a skill that Replace swaps out waits, outside the skills root (the CLI loads nothing from it): Trash after success, back on failure. */
  stashRoot: string
  /** The Trash move the stores use. */
  trash(path: string): Promise<void>
  /** Names no agent may take (Zumi Bot and its old names). */
  reservedNames(): string[]
  /**
   * The checks `agents:save` makes before it writes (`agentSaveChecks` with this server's engine caps and AG-UI settings).
   * `resolve: false` skips the DNS lookup of a remote endpoint: staging a pack looks nothing up.
   */
  saveChecks(fields: AgentFields, o?: { resolve?: boolean }): Promise<string | null>
  /** Failures are logged as a step and an error code only: never a message, a path or a value. */
  log(step: string, code: string): void
}

const BOM = /^\uFEFF/

/** An error code, or `ERR`: a message or a path never gets into a log. */
function codeOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(code) ? code : 'ERR'
}

// ---- The review ----

/** What this machine has, for the review's clash checks and pickers. */
export async function packLocal(d: InstallDeps): Promise<PackLocal> {
  const items = d.vault.list()
  return {
    agentNames: (await d.agents.list()).map((a) => a.name),
    reserved: d.reservedNames(),
    skillNames: [...(await listSkillDirs(d.skillsRoot)).keys()],
    apiKeys: items.flatMap((i) => (i.kind === 'apiKey' ? [{ id: i.id, name: i.name, env: i.env, workflows: i.workflows === true }] : [])),
    logins: items.flatMap((i) => (i.kind === 'login' ? [{ id: i.id, name: i.name }] : [])),
    chats: (await d.chats.list()).map((c) => ({ id: c.id, title: c.title }))
  }
}

/** The agent file parsed; a file whose parse throws (a YAML alias bomb) is simply not readable. */
function readAgentFile(text: string): ParsedAgent {
  try {
    return parseAgent(text.replace(BOM, ''))
  } catch {
    return { ok: false, error: PACK_TEXT.badAgent }
  }
}

/**
 * Why an agent file cannot be written, or null: it does not parse, the save checks refuse it (their sentence comes first, since it
 * says what is wrong with the launch), or the agents folder's own field rules do. The same checks a save makes.
 */
async function agentRefusal(d: InstallDeps, text: string, where: string, resolve: boolean): Promise<string | null> {
  const parsed = readAgentFile(text)
  if (!parsed.ok) return PACK_TEXT.badAgent
  try {
    const refusal = await d.saveChecks(parsed.fields, { resolve })
    if (refusal !== null) return refusal
  } catch (err) {
    d.log(where, codeOf(err))
    return PACK_TEXT.badAgent
  }
  return validateFields(parsed.fields, parsed.acpEditable, parsed.aguiEditable).length === 0 ? null : PACK_TEXT.badAgent
}

// Every picker empty would make a chat target or a folder '' and the parsers refuse it for being unpicked, not for being broken:
// stand-ins that are valid in shape tell a broken item from one that only waits for its pick.
function checkFill(pack: Pack): PortableFill {
  const stand = (ids: string[], v: string): Record<string, string> => Object.fromEntries(ids.map((id) => [id, v]))
  const m = pack.manifest
  return {
    folders: stand(
      m.folders.map((f) => f.id),
      '/'
    ),
    httpKeys: stand(
      m.httpKeys.map((k) => k.id),
      'key'
    ),
    chats: stand(
      m.chats.map((c) => c.id),
      'chat'
    ),
    emailAccounts: stand(
      m.emailAccounts.map((e) => e.id),
      'login'
    ),
    workflowIds: Object.fromEntries(m.workflows.map((w) => [w.id, w.id])),
    renames: {},
    keepRule: () => false,
    keepLocalNetwork: () => false
  }
}

/** Parses an item's save input with the same parser a client save goes through; false when the parser refuses it. */
function parses(build: () => unknown, parse: (v: unknown) => unknown): boolean {
  try {
    parse(build())
    return true
  } catch {
    return false
  }
}

/** Why items cannot install, from the stores' own rules: the agent save checks, and the workflow and routine input parsers. */
export async function packBlocks(d: InstallDeps, pack: Pack): Promise<PackBlocks> {
  const blocks: Required<PackBlocks> = { agents: {}, workflows: {}, routines: {} }
  for (const [name, text] of pack.agents) {
    // An unreadable file (or one whose parse throws, as an alias bomb does) is the review's own `badAgent`; any other refusal is found
    // here, by the pure checks only: nothing is looked up before the user says Install (the host check runs at install).
    if (!readAgentFile(text).ok) continue
    const refusal = await agentRefusal(d, text, 'stage agent checks', false)
    if (refusal !== null) blocks.agents[name] = refusal
  }
  const fill = checkFill(pack)
  for (const [id, w] of pack.workflows)
    if (!parses(() => fromPortableWorkflow(w, fill), parseWorkflowInput)) blocks.workflows[id] = PACK_TEXT.badFile
  for (const [id, r] of pack.routines)
    if (!parses(() => fromPortableRoutine(r, fill), parseRoutineInput)) blocks.routines[id] = PACK_TEXT.badFile
  return blocks
}

/** The review of a pack against what this machine has now. */
export async function reviewFor(d: InstallDeps, pack: Pack, token: string): Promise<PackReview> {
  return reviewOf(pack, await packLocal(d), token, await packBlocks(d, pack))
}

// ---- Install ----

class Stop extends Error {
  constructor(readonly sentence: string) {
    super(sentence)
  }
}
const stop = (sentence: string): never => {
  throw new Stop(sentence)
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return isAbsolute(path) && (await fs.stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Moves a folder; across file systems (EXDEV) it is copied, then removed. */
async function moveDir(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err
    await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
    await fs.rm(from, { recursive: true, force: true })
  }
}

const fold = (n: string): string => n.toLowerCase()

interface AgentPlan {
  packName: string
  name: string
  text: string
}
interface SkillPlan {
  name: string
  files: { path: string; data: Uint8Array; exec: boolean }[]
  /** Folders of the user's own skills this one replaces (Replace mine). */
  replaced: string[]
}
interface GrantPlan {
  item: Extract<VaultItem, { kind: 'apiKey' }>
  /** Final names of the installed agents to add to the item's grants. */
  names: string[]
}

/** Every value a client picked must still exist: a folder is an absolute directory, the rest are items of the Vault or the chats. */
async function picksStillValid(c: PackChoices, local: PackLocal): Promise<boolean> {
  for (const p of Object.values(c.folders)) if (p !== null && !(await isDirectory(p))) return false
  const keyOk = (id: string, workflowsOnly: boolean): boolean => {
    const k = local.apiKeys.find((x) => x.id === id)
    // The env name becomes the agent's reference, so it passes the Vault's own name rule.
    return k !== undefined && envNameError(k.env) === null && (!workflowsOnly || k.workflows)
  }
  for (const id of Object.values(c.keys)) if (id !== null && !keyOk(id, false)) return false
  for (const id of Object.values(c.httpKeys)) if (id !== null && !keyOk(id, true)) return false
  for (const id of Object.values(c.chats)) if (id !== null && !local.chats.some((x) => x.id === id)) return false
  for (const id of Object.values(c.emailAccounts)) if (id !== null && !local.logins.some((x) => x.id === id)) return false
  return true
}

function agentPlans(pack: Pack, review: PackReview, c: PackChoices, local: PackLocal): AgentPlan[] | string {
  const keyEnv = (env: string): string | null => {
    const id = c.keys[env]
    return (id ? local.apiKeys.find((k) => k.id === id)?.env : undefined) ?? null
  }
  const plans: AgentPlan[] = []
  for (const a of review.agents) {
    const choice = c.agents[a.packName]
    if (choice?.install !== true) continue
    const keyRenames: Record<string, string> = {}
    for (const k of pack.manifest.keys) {
      const to = keyEnv(k.env)
      if (to !== null && to !== k.env && k.agents.includes(a.packName)) keyRenames[k.env] = to
    }
    let text: string
    try {
      text = prepareAgentForInstall(pack.agents.get(a.packName) ?? '', {
        name: choice.name,
        hooks: choice.hooks,
        servers: choice.servers,
        keyRenames
      }).replace(BOM, '')
    } catch {
      return PACK_TEXT.badAgent
    }
    plans.push({ packName: a.packName, name: choice.name, text })
  }
  return plans
}

/** The skills to write, or a sentence. A name that clashes without Replace is skipped, as the review says. */
async function skillPlans(d: InstallDeps, pack: Pack, review: PackReview, c: PackChoices): Promise<SkillPlan[] | string> {
  const dirs = await listSkillDirs(d.skillsRoot)
  let held: string[]
  try {
    held = await fs.readdir(d.skillsRoot)
  } catch {
    held = []
  }
  const plans: SkillPlan[] = []
  for (const s of review.skills) {
    const choice = c.skills[s.name]
    if (choice?.install !== true) continue
    const clashing = [...dirs].filter(([n]) => fold(n) === fold(s.name)).map(([, dir]) => dir)
    if (clashing.length > 0 && !choice.replace) continue
    // The folder name must be free too (a folder `<name>` may hold a skill with another name), without letter case.
    const leaving = new Set(clashing.map((dir) => fold(basename(dir))))
    if (held.some((f) => fold(f) === fold(s.name) && !leaving.has(fold(f)))) return PACK_TEXT.skillTaken(s.name)
    const entry = pack.manifest.skills.find((x) => x.name === s.name)
    const files = pack.skills.get(s.name)
    if (!entry || !files) return PACK_TEXT.badSkill
    plans.push({
      name: s.name,
      files: [...files].map(([path, data]) => ({ path, data, exec: entry.exec.includes(path) })),
      replaced: clashing
    })
  }
  return plans
}

/**
 * Grants: each picked key goes to the final names of the installed agents that need it, as one save per Vault item. Null when a
 * picked item is gone, or one agent would be given two keys with one variable name (the Vault refuses that).
 */
function grantsOf(d: InstallDeps, pack: Pack, c: PackChoices, agents: AgentPlan[]): GrantPlan[] | null {
  const byItem = new Map<string, Set<string>>()
  for (const k of pack.manifest.keys) {
    const id = c.keys[k.env]
    if (!id) continue
    for (const a of agents) if (k.agents.includes(a.packName)) byItem.set(id, (byItem.get(id) ?? new Set()).add(a.name))
  }
  const items = d.vault.list()
  const plans: GrantPlan[] = []
  for (const [id, names] of byItem) {
    const item = items.find((i) => i.id === id)
    if (!item || item.kind !== 'apiKey') return null
    plans.push({ item, names: [...names] })
  }
  for (const a of agents) {
    const envs = plans.filter((p) => p.names.includes(a.name)).map((p) => p.item.env)
    if (new Set(envs).size !== envs.length) return null
  }
  return plans
}

/** The save that sets an API key's grants: its own fields, no secret (an absent value keeps the stored one). */
const grantInput = (item: GrantPlan['item'], agents: string[]): VaultInput => ({
  id: item.id,
  name: item.name,
  agents,
  kind: 'apiKey',
  env: item.env,
  description: item.description,
  workflows: item.workflows === true
})

/** Takes a freshly written folder out of the way: to the Trash, or removed when the Trash cannot take it. */
async function removeNew(d: InstallDeps, dir: string): Promise<void> {
  try {
    await d.trash(dir)
  } catch {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** A workflow or routine as it will be saved, with the fill from the user's picks. */
function fillFor(c: PackChoices, agents: AgentPlan[], workflowIds: Record<string, string>, packId: string | null): PortableFill {
  const renames: Record<string, string> = {}
  for (const a of agents) if (a.name !== a.packName) renames[a.packName] = a.name
  const wf = packId === null ? undefined : c.workflows[packId]
  return {
    folders: c.folders,
    httpKeys: c.httpKeys,
    chats: c.chats,
    emailAccounts: c.emailAccounts,
    workflowIds,
    renames,
    keepRule: (stepId, index) => wf?.rules[`${stepId}/${index}`] === true,
    keepLocalNetwork: (stepId) => wf?.localNetwork[stepId] === true
  }
}

/** The ticked workflows with children before the workflows that call them; a loop ends where it returns. */
function workflowOrder(pack: Pack, ticked: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    const w = pack.workflows.get(id)
    if (!w) return
    for (const step of w.steps) if (step.kind === 'workflow' && ticked.includes(step.workflow)) visit(step.workflow)
    out.push(id)
  }
  ticked.forEach(visit)
  return out
}

/**
 * Installs what the user ticked. Everything is checked before the first write (blockers, every picked value, every agent's final
 * text, every workflow's and routine's save input); then skills, agents, key grants, workflows (children first, ids remapped) and
 * routines are written, and any failure undoes what was written, in reverse. A refusal or a failure is a fixed sentence: store
 * errors are logged as codes and never forwarded.
 */
export async function installPack(d: InstallDeps, pack: Pack, choicesIn: PackChoices): Promise<InstallResult> {
  const undo: { step: string; run: () => Promise<void> }[] = []
  const stashed: string[] = []
  try {
    const local = await packLocal(d)
    const review = reviewOf(pack, local, '', await packBlocks(d, pack))
    // The client's own claim of its shape is not trusted here either: only ids of this pack, only booleans, strings and nulls.
    const c = parsePackChoices(choicesIn, review) ?? stop(PACK_TEXT.badChoice)
    const blockers = installBlockers(review, c)
    if (blockers.length > 0) return { ok: false, error: blockers[0]! }
    if (!(await picksStillValid(c, local))) return { ok: false, error: PACK_TEXT.badChoice }

    // 1. Agents: the final text of each, through the same checks a save makes.
    const agents = agentPlans(pack, review, c, local)
    if (typeof agents === 'string') return { ok: false, error: agents }
    for (const a of agents) {
      const refusal = await agentRefusal(d, a.text, 'install agent checks', true)
      if (refusal !== null) return { ok: false, error: refusal }
    }

    // 2. Skills.
    const skills = await skillPlans(d, pack, review, c)
    if (typeof skills === 'string') return { ok: false, error: skills }

    // 3. Grants. One item may not give an agent two variables of one name (the Vault refuses that).
    const grants = grantsOf(d, pack, c, agents)
    if (grants === null) return { ok: false, error: PACK_TEXT.badChoice }

    // 4. Workflows and routines as they will be saved. Ids of children are stand-ins here: the shape is what is checked.
    const workflowIds = workflowOrder(
      pack,
      review.workflows.filter((w) => c.workflows[w.id]?.install === true).map((w) => w.id)
    )
    const standIn = Object.fromEntries(workflowIds.map((id) => [id, id]))
    const workflowInput = (id: string, ids: Record<string, string>): WorkflowInput =>
      parseWorkflowInput(fromPortableWorkflow(pack.workflows.get(id) as PortableWorkflow, fillFor(c, agents, ids, id)))
    const routineIds = review.routines.filter((r) => c.routines[r.id]?.install === true).map((r) => r.id)
    let routineInputs: RoutineInput[]
    try {
      for (const id of workflowIds) workflowInput(id, standIn)
      routineInputs = routineIds.map((id) =>
        parseRoutineInput(fromPortableRoutine(pack.routines.get(id) as PortableRoutine, fillFor(c, agents, {}, null)))
      )
    } catch {
      // The parsers' messages may quote what the pack held; the sentence is fixed.
      return { ok: false, error: PACK_TEXT.badFile }
    }

    if (agents.length === 0 && skills.length === 0 && workflowIds.length === 0 && routineIds.length === 0)
      return { ok: false, error: PACK_TEXT.nothingToInstall }

    // ---- Writes, each with its undo ----
    const written: InstallResult & { ok: true } = { ok: true, main: null, agents: [], skills: [], workflows: [], routines: [] }

    for (const s of skills) {
      for (const old of s.replaced) {
        const parked = join(d.stashRoot, randomBytes(8).toString('hex'), basename(old))
        await fs.mkdir(dirname(parked), { recursive: true })
        await moveDir(old, parked)
        stashed.push(parked)
        undo.push({ step: 'restore skill', run: () => moveDir(parked, old) })
      }
      const dir = await createSkillFolder(d.skillsRoot, s.name, s.files)
      undo.push({ step: 'remove skill', run: () => removeNew(d, dir) })
      written.skills.push(s.name)
    }

    for (const a of agents) {
      const saved = await d.agents.save(null, a.text)
      if (!saved.ok) throw new Error('EAGENT')
      undo.push({ step: 'remove agent', run: () => d.agents.trash(saved.filePath) })
      written.agents.push(a.name)
      if (a.packName === pack.manifest.main) written.main = a.name
    }

    for (const g of grants) {
      const input = grantInput(g.item, [...new Set([...g.item.agents, ...g.names])])
      const saved = await d.vault.save(input, g.item.updatedAt)
      // Back to the grants it had, with no secret field: an absent value keeps the stored one.
      undo.push({
        step: 'restore grants',
        run: () => d.vault.save(grantInput(g.item, g.item.agents), saved.updatedAt).then(() => undefined)
      })
    }

    // Children first, so a parent can name the id its child was saved under. A loop leaves a parent naming a child that is not saved
    // yet: those are saved once more, with every id known.
    const made: Record<string, string> = {}
    const again: string[] = []
    for (const id of workflowIds) {
      const w = pack.workflows.get(id) as PortableWorkflow
      if (
        w.steps.some(
          (s) => s.kind === 'workflow' && s.workflow !== '' && workflowIds.includes(s.workflow) && made[s.workflow] === undefined
        )
      )
        again.push(id)
      const { workflow } = await d.workflows.save(workflowInput(id, { ...made }), { ensureHook: true })
      made[id] = workflow.id
      undo.push({ step: 'remove workflow', run: () => d.workflows.remove(workflow.id) })
      written.workflows.push(workflow.id)
    }
    for (const id of again) await d.workflows.save({ ...workflowInput(id, { ...made }), id: made[id] ?? null }, { ensureHook: true })

    for (const input of routineInputs) {
      const routine = await d.routines.save(input, { webhookWithoutSample: true })
      undo.push({ step: 'remove routine', run: () => d.routines.remove(routine.id) })
      written.routines.push(routine.id)
    }

    // Whole install done: the skills it replaced go to the Trash now, not before.
    for (const parked of stashed) {
      try {
        await d.trash(parked)
        await fs.rmdir(dirname(parked)).catch(() => {})
      } catch (err) {
        // The install stands; the old folder stays in the stash, not lost.
        d.log('trash replaced skill', codeOf(err))
      }
    }
    return written
  } catch (err) {
    if (!(err instanceof Stop)) d.log('install', codeOf(err))
    for (const u of undo.reverse()) {
      try {
        await u.run()
      } catch (e) {
        d.log(`undo ${u.step}`, codeOf(e))
      }
    }
    for (const parked of stashed) await fs.rmdir(dirname(parked)).catch(() => {})
    return { ok: false, error: err instanceof Stop ? err.sentence : PACK_TEXT.installFailed }
  }
}
