/**
 * Autopilot: a short prompt or a spec in, one reviewed PR per card out (see docs/architecture/autopilot.md).
 * Pure rules shared by the server and the page: the command's options, the spec's sections and check coverage, the plan's
 * shape and validation, and the scheduler's "what can start now".
 */
import { coveredBy, commandParts, isSafePart, prefixOfRule, prefixRuleError } from './allowRules'
import { checkError } from './chatCheck'
import { parseSpendCap } from './spendCaps'

export const AUTOPILOT_NAME = 'autopilot'
export const AUTOPILOT_DESCRIPTION = 'Turn a short prompt or a spec into reviewed PRs, one per card: /autopilot <prompt> --cap 15'
export const PARALLEL_MAX = 5
export const CHECK_ROUNDS = 3 // the card chat's check command rounds (chat-check.md)
export const PLAN_CARDS_MAX = 30
export const PLAN_TOOLS_MAX = 40
export const AUTOPILOT_INPUT_MAX = 20_000

// ---------- The command ----------

export interface AutopilotOptions {
  input: string // a short prompt, spec text, or a path to a spec file (the server decides which)
  capUsd: number // the whole run's spend cap: spec writer, planner, reviewer and every card
  parallel: number // cards at once
  night: boolean // queue into Night Shift's window instead of starting now
  noQuestions: boolean // the spec writer asks nothing and records its assumptions
  agent?: string // the cards' worker agent; absent = the starting chat's agent
}

export const AUTOPILOT_ERRORS = {
  noInput: 'Say what to build, or give a spec file: /autopilot add CSV export to Usage --cap 15',
  noCap: 'Set a spend cap for the whole run: --cap 15',
  badCap: 'The cap is an amount in dollars above 0, for example --cap 15',
  badParallel: `--parallel is a whole number from 1 to ${PARALLEL_MAX}`,
  badAgent: 'Name the agent after --agent',
  tooLong: `Keep the input under ${AUTOPILOT_INPUT_MAX} characters, or put it in a spec file`
} as const

type Parsed = { ok: true; options: AutopilotOptions } | { ok: false; error: string }

const VALUE_FLAGS = new Set(['cap', 'parallel', 'agent'])
const BOOL_FLAGS = new Set(['night', 'no-questions'])

/** Words with their place in the text; a "quoted" or 'quoted' run is one word (its value without the quotes). */
function words(s: string): { value: string; start: number; end: number }[] {
  const out: { value: string; start: number; end: number }[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  for (let m = re.exec(s); m; m = re.exec(s)) out.push({ value: m[1] ?? m[2] ?? m[3], start: m.index, end: m.index + m[0].length })
  return out
}

/**
 * `/autopilot <input> [--cap N] [--parallel N] [--night] [--no-questions] [--agent name]`, flags anywhere. The input is the
 * text with the flags cut out, so pasted spec text keeps its lines; one wholly quoted input loses its quotes.
 */
export function parseAutopilot(args: string): Parsed {
  const cuts: [number, number][] = []
  const seen = new Map<string, string | true>()
  const ws = words(args)
  for (let i = 0; i < ws.length; i++) {
    const m = /^--([a-z-]+)(?:=(.*))?$/.exec(ws[i].value)
    if (!m || args[ws[i].start] === '"' || args[ws[i].start] === "'") continue
    const name = m[1]
    if (!VALUE_FLAGS.has(name) && !BOOL_FLAGS.has(name)) return { ok: false, error: `Unknown option --${name}` }
    if (seen.has(name)) return { ok: false, error: `Give --${name} only once` }
    const start = ws[i].start
    let end = ws[i].end
    if (BOOL_FLAGS.has(name)) seen.set(name, true)
    else {
      let value = m[2]
      if (value === undefined && i + 1 < ws.length && !ws[i + 1].value.startsWith('--')) {
        value = ws[++i].value
        end = ws[i].end
      }
      seen.set(name, value ?? '')
    }
    cuts.push([start, end])
  }
  let input = ''
  let at = 0
  for (const [a, b] of cuts) {
    input += args.slice(at, a).replace(/[ \t]+$/, '')
    at = b
  }
  input = (input + args.slice(at)).trim()
  const q = /^"([^"]*)"$|^'([^']*)'$/.exec(input)
  if (q) input = (q[1] ?? q[2]).trim()
  if (input === '') return { ok: false, error: AUTOPILOT_ERRORS.noInput }
  if (input.length > AUTOPILOT_INPUT_MAX) return { ok: false, error: AUTOPILOT_ERRORS.tooLong }
  const cap = seen.get('cap')
  if (cap === undefined) return { ok: false, error: AUTOPILOT_ERRORS.noCap }
  const capUsd = parseSpendCap(cap)
  if (capUsd === null) return { ok: false, error: AUTOPILOT_ERRORS.badCap }
  const par = seen.get('parallel')
  const parallel = par === undefined ? 1 : Number(par)
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > PARALLEL_MAX) return { ok: false, error: AUTOPILOT_ERRORS.badParallel }
  const agent = seen.get('agent')
  if (agent !== undefined && (typeof agent !== 'string' || agent.trim() === '')) return { ok: false, error: AUTOPILOT_ERRORS.badAgent }
  return {
    ok: true,
    options: {
      input,
      capUsd,
      parallel,
      night: seen.has('night'),
      noQuestions: seen.has('no-questions'),
      ...(typeof agent === 'string' ? { agent: agent.trim() } : {})
    }
  }
}

// ---------- The spec ----------

export const SPEC_SECTIONS = [
  'Goal',
  'Users and use',
  'Behavior',
  'Out of scope',
  'Affected areas and files',
  'Acceptance checks',
  'Assumptions',
  'Open risks'
] as const
export type SpecSection = (typeof SPEC_SECTIONS)[number]

/** A numbered Behavior item: `B<n>` from its own number, so the user's edits keep the ids they see. */
export interface BehaviorItem {
  id: string
  text: string
}

export interface AcceptanceCheck {
  command: string // the line's first `code span`
  covers: string[] // the B<n> ids the line names outside the command
}

export type SpecProblem =
  | { kind: 'missingSection'; section: SpecSection }
  | { kind: 'emptySection'; section: SpecSection }
  | { kind: 'noBehavior' }
  | { kind: 'duplicateBehavior'; item: string }
  | { kind: 'checkNoCommand'; line: string }
  | { kind: 'checkUnknownItem'; command: string; item: string }
  | { kind: 'uncheckedBehavior'; item: string }

export interface SpecCheck {
  behavior: BehaviorItem[]
  checks: AcceptanceCheck[]
  problems: SpecProblem[]
}

const headingKey = (h: string): string =>
  h
    .trim()
    .replace(/^\d+[.)]\s*/, '')
    .replace(/[\s:.]+$/, '')
    .toLowerCase()

/** The body lines of each known `##`/`###` section; the first one wins when a heading repeats. */
function sectionsOf(md: string): Map<SpecSection, string[]> {
  const byKey = new Map(SPEC_SECTIONS.map((s) => [s.toLowerCase(), s]))
  const out = new Map<SpecSection, string[]>()
  let cur: string[] | null = null
  for (const line of md.split(/\r?\n/)) {
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      const s = h[1].length >= 2 ? byKey.get(headingKey(h[2])) : undefined
      cur = s && !out.has(s) ? [] : null
      if (cur && s) out.set(s, cur)
      continue
    }
    cur?.push(line)
  }
  return out
}

const LIST_ITEM = /^ {0,1}(?:[-*+]|\d+[.)])\s+(.*)$/
const BEHAVIOR_ITEM = /^ {0,1}(\d+)[.)]\s+(.*)$/
const ITEM_ID = /\bB(\d+)\b/g

/** Checks a spec has every section, numbered Behavior items, and that each item has at least one acceptance check. */
export function checkSpec(md: string): SpecCheck {
  const sections = sectionsOf(md)
  const problems: SpecProblem[] = []
  for (const s of SPEC_SECTIONS) if (!sections.has(s)) problems.push({ kind: 'missingSection', section: s })
  const filled = (s: SpecSection): boolean => (sections.get(s) ?? []).some((l) => l.trim() !== '')
  for (const s of SPEC_SECTIONS) if (sections.has(s) && !filled(s)) problems.push({ kind: 'emptySection', section: s })

  const behavior: BehaviorItem[] = []
  if (filled('Behavior')) {
    for (const line of sections.get('Behavior')!) {
      const m = BEHAVIOR_ITEM.exec(line)
      if (!m) continue
      const id = `B${Number(m[1])}`
      if (behavior.some((b) => b.id === id)) problems.push({ kind: 'duplicateBehavior', item: id })
      else behavior.push({ id, text: m[2].trim() })
    }
    if (behavior.length === 0) problems.push({ kind: 'noBehavior' })
  }

  const checks: AcceptanceCheck[] = []
  if (filled('Acceptance checks')) {
    const known = new Set(behavior.map((b) => b.id))
    for (const line of sections.get('Acceptance checks')!) {
      const m = LIST_ITEM.exec(line)
      if (!m) continue
      const text = m[1].trim()
      const code = /`([^`]+)`/.exec(text)
      if (!code || code[1].trim() === '') {
        problems.push({ kind: 'checkNoCommand', line: text })
        continue
      }
      const command = code[1].trim()
      const outside = text.slice(0, code.index) + text.slice(code.index + code[0].length)
      const covers = [...new Set([...outside.matchAll(ITEM_ID)].map((x) => `B${Number(x[1])}`))]
      for (const item of covers) if (!known.has(item)) problems.push({ kind: 'checkUnknownItem', command, item })
      checks.push({ command, covers })
    }
  }
  const checked = new Set(checks.flatMap((c) => c.covers))
  for (const b of behavior) if (!checked.has(b.id)) problems.push({ kind: 'uncheckedBehavior', item: b.id })
  return { behavior, checks, problems }
}

/** One line per problem, for the spec writer's revision prompt and the spec card. */
export function specProblemText(problems: readonly SpecProblem[]): string {
  return problems
    .map((p) => {
      switch (p.kind) {
        case 'missingSection':
          return `The spec has no "## ${p.section}" section.`
        case 'emptySection':
          return `The "${p.section}" section is empty.`
        case 'noBehavior':
          return 'Behavior has no numbered items (1., 2., ...).'
        case 'duplicateBehavior':
          return `Behavior item ${p.item} is numbered twice.`
        case 'checkNoCommand':
          return `Acceptance check "${p.line}" has no command in \`backticks\`.`
        case 'checkUnknownItem':
          return `Acceptance check \`${p.command}\` names ${p.item}, which is not a Behavior item.`
        case 'uncheckedBehavior':
          return `Behavior item ${p.item} has no acceptance check: add one, rewrite the item so it can be checked, or move it to Open risks.`
      }
    })
    .join('\n')
}

// ---------- The plan ----------

export interface PlanCard {
  key: string // the planner's own id, unique in the plan; dependencies name it
  title: string
  goal: string
  covers: string[] // Behavior item ids
  check: string // the command that must pass before review
  files: string[] // repo-relative; a path ending in / is a folder and counts for all under it
  dependsOn: string[] // keys
}

export interface AutopilotPlan {
  cards: PlanCard[]
  tools: string[] // permission rules the run needs, shown on the plan card and allowed for this run only
}

export type PlanProblem =
  | { kind: 'noCards' }
  | { kind: 'tooManyCards'; count: number }
  | { kind: 'tooManyTools'; count: number }
  | { kind: 'duplicateKey'; card: string }
  | { kind: 'emptyField'; card: string; field: 'title' | 'goal' | 'check' }
  | { kind: 'unknownDependency'; card: string; dependsOn: string }
  | { kind: 'cycle'; cards: string[] }
  | { kind: 'unknownItem'; card: string; item: string }
  | { kind: 'uncovered'; item: string }
  | { kind: 'fileOverlap'; cards: [string, string]; file: string }
  | { kind: 'badTool'; tool: string }
  | { kind: 'badCheck'; card: string; why: string }
  | { kind: 'badFile'; card: string; file: string; why: string }

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const clean = (xs: string[]): string[] => [...new Set(xs.map((x) => x.trim()).filter((x) => x !== ''))]

/**
 * A Claude Code permission rule the plan card may allow for a run: a tool name, or a tool with a spec in parentheses.
 * A bare "Bash" (every command) is refused: an unattended run gets command prefixes only.
 */
export function isToolRule(t: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_-]*(\([^()\n]+\))?$/.test(t) || t === 'Bash' || t.length > 200) return false
  if (!t.startsWith('Bash(')) return true
  // A command prefix the repo would allow anywhere else (no shell, interpreter or wrapper, git with its subcommand), and
  // never one that pushes, merges or moves branches.
  const prefix = prefixOfRule(t)
  return prefix !== null && prefixRuleError(prefix) === null && !forbiddenPart(prefix)
}

/** A repo-relative path in one spelling: forward slashes, no leading ./ or /, no doubled slashes. */
export function normalizePlanPath(p: string): string {
  const t = p.trim().replace(/\\/g, '/')
  const lead = /^(?:[A-Za-z]:)?\//.exec(t)?.[0] ?? '' // kept, so validatePlan refuses an absolute path rather than guess
  const out: string[] = []
  for (const seg of t.slice(lead.length).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop()
    else out.push(seg)
  }
  const joined = out.join('/')
  return lead + joined + (t.endsWith('/') && joined !== '' ? '/' : '')
}

/** Why a plan's file entry is not a repo path: absolute, or climbing out of the repo. Null when it is one. */
export function planPathError(p: string): string | null {
  if (/^(?:[A-Za-z]:)?\//.test(p)) return 'is an absolute path'
  if (p === '..' || p.startsWith('../')) return 'is outside the repo'
  return null
}

/** The planner's JSON (or an edited plan from the page) as a plan, or why it is not one. Validation is `validatePlan`. */
export function parsePlan(raw: unknown): { ok: true; plan: AutopilotPlan } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'The plan is not an object' }
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.cards)) return { ok: false, error: 'The plan has no cards list' }
  if (!isStrings(r.tools)) return { ok: false, error: 'The plan’s tools must be a list of strings' }
  const cards: PlanCard[] = []
  for (const [i, c] of r.cards.entries()) {
    if (!c || typeof c !== 'object') return { ok: false, error: `Card ${i + 1} is not an object` }
    const o = c as Record<string, unknown>
    for (const f of ['key', 'title', 'goal', 'check'] as const)
      if (typeof o[f] !== 'string') return { ok: false, error: `Card ${i + 1} has no ${f}` }
    for (const f of ['covers', 'files', 'dependsOn'] as const)
      if (!isStrings(o[f])) return { ok: false, error: `Card ${i + 1}'s ${f} must be a list of strings` }
    cards.push({
      key: (o.key as string).trim(),
      title: (o.title as string).trim(),
      goal: (o.goal as string).trim(),
      covers: clean(o.covers as string[]),
      check: (o.check as string).trim(),
      files: clean((o.files as string[]).map(normalizePlanPath)),
      dependsOn: clean(o.dependsOn as string[])
    })
  }
  return { ok: true, plan: { cards, tools: clean(r.tools) } }
}

/** The first cycle reached from each card, following dependsOn in order; each found once. */
function cyclesOf(cards: readonly PlanCard[], byKey: ReadonlyMap<string, PlanCard>): string[][] {
  const state = new Map<string, 'open' | 'closed'>()
  const stack: string[] = []
  const found: string[][] = []
  const visit = (key: string): void => {
    state.set(key, 'open')
    stack.push(key)
    for (const d of byKey.get(key)!.dependsOn) {
      if (!byKey.has(d)) continue
      const s = state.get(d)
      if (s === 'open') found.push([...stack.slice(stack.indexOf(d)), d])
      else if (s === undefined) visit(d)
    }
    stack.pop()
    state.set(key, 'closed')
  }
  for (const c of cards) if (!state.has(c.key)) visit(c.key)
  return found
}

/** Every card a card depends on, directly or through others. */
function ancestors(key: string, byKey: ReadonlyMap<string, PlanCard>): Set<string> {
  const out = new Set<string>()
  const walk = (k: string): void => {
    for (const d of byKey.get(k)?.dependsOn ?? [])
      if (byKey.has(d) && !out.has(d)) {
        out.add(d)
        walk(d)
      }
  }
  walk(key)
  return out
}

/** The path two file entries share, or null: equal paths, or a folder (trailing /) and a path under it. */
/**
 * The path two file entries share, or null. Compared without case (one file on macOS and Windows) and with any entry
 * counting as a folder for what lies under it, trailing slash or not.
 */
function overlap(a: string, b: string): string | null {
  const x = a.toLowerCase().replace(/\/+$/, '')
  const y = b.toLowerCase().replace(/\/+$/, '')
  if (x === y) return a.length >= b.length ? a : b
  if (y.startsWith(`${x}/`)) return b
  if (x.startsWith(`${y}/`)) return a
  return null
}

/**
 * The server's own check of a plan, never only the planner's word: cards and keys, dependencies (known, no cycle),
 * every Behavior item covered by a card, and two cards on one file always linked by a dependency so they never run at once.
 */
export function validatePlan(plan: AutopilotPlan, behaviorIds: readonly string[]): PlanProblem[] {
  const problems: PlanProblem[] = []
  const { cards } = plan
  if (cards.length === 0) problems.push({ kind: 'noCards' })
  if (cards.length > PLAN_CARDS_MAX) problems.push({ kind: 'tooManyCards', count: cards.length })
  if (plan.tools.length > PLAN_TOOLS_MAX) problems.push({ kind: 'tooManyTools', count: plan.tools.length })
  for (const tool of plan.tools) if (!isToolRule(tool)) problems.push({ kind: 'badTool', tool })
  const byKey = new Map<string, PlanCard>()
  for (const c of cards) {
    if (byKey.has(c.key)) problems.push({ kind: 'duplicateKey', card: c.key })
    else byKey.set(c.key, c)
  }
  const unique = [...byKey.values()]
  for (const c of unique) {
    for (const field of ['title', 'goal', 'check'] as const)
      if (c[field].trim() === '') problems.push({ kind: 'emptyField', card: c.key, field })
    for (const d of c.dependsOn) if (!byKey.has(d)) problems.push({ kind: 'unknownDependency', card: c.key, dependsOn: d })
    // The check runs as the chat's check command (CheckLoop.set refuses what checkError refuses): caught here, not at the card's start.
    const why = c.check.trim() === '' ? null : checkError({ command: c.check, rounds: CHECK_ROUNDS })
    if (why !== null) problems.push({ kind: 'badCheck', card: c.key, why })
    for (const f of c.files) {
      const bad = planPathError(f)
      if (bad !== null) problems.push({ kind: 'badFile', card: c.key, file: f, why: bad })
    }
  }
  for (const cycle of cyclesOf(unique, byKey)) problems.push({ kind: 'cycle', cards: cycle })
  const known = new Set(behaviorIds)
  for (const c of unique) for (const item of c.covers) if (!known.has(item)) problems.push({ kind: 'unknownItem', card: c.key, item })
  const covered = new Set(unique.flatMap((c) => c.covers))
  for (const item of behaviorIds) if (!covered.has(item)) problems.push({ kind: 'uncovered', item })
  const anc = new Map(unique.map((c) => [c.key, ancestors(c.key, byKey)]))
  for (let i = 0; i < unique.length; i++)
    for (let j = i + 1; j < unique.length; j++) {
      const a = unique[i]
      const b = unique[j]
      if (anc.get(a.key)!.has(b.key) || anc.get(b.key)!.has(a.key)) continue
      const file = a.files.flatMap((fa) => b.files.map((fb) => overlap(fa, fb))).find((f) => f !== null)
      if (file) problems.push({ kind: 'fileOverlap', cards: [a.key, b.key], file })
    }
  return problems
}

/** One line per problem, sent back to the planner when it must try again. */
export function planProblemText(problems: readonly PlanProblem[]): string {
  return problems
    .map((p) => {
      switch (p.kind) {
        case 'noCards':
          return 'The plan has no cards.'
        case 'tooManyCards':
          return `The plan has ${p.count} cards; use at most ${PLAN_CARDS_MAX}.`
        case 'tooManyTools':
          return `The plan lists ${p.count} tools; use at most ${PLAN_TOOLS_MAX}.`
        case 'duplicateKey':
          return `Two cards use the key "${p.card}".`
        case 'emptyField':
          return `Card "${p.card}" has no ${p.field}.`
        case 'unknownDependency':
          return `Card "${p.card}" depends on "${p.dependsOn}", which is not a card.`
        case 'cycle':
          return `These cards depend on each other in a cycle: ${p.cards.join(' → ')}.`
        case 'unknownItem':
          return `Card "${p.card}" covers ${p.item}, which is not a Behavior item.`
        case 'uncovered':
          return `No card covers Behavior item ${p.item}.`
        case 'fileOverlap':
          return `Cards "${p.cards[0]}" and "${p.cards[1]}" both touch ${p.file}; make one depend on the other.`
        case 'badCheck':
          return `Card "${p.card}"'s check command cannot run: ${p.why}`
        case 'badFile':
          return `Card "${p.card}" lists ${p.file}, which ${p.why}; list files as paths inside the repo.`
        case 'badTool':
          return `"${p.tool}" is not a permission rule this run can allow: name a tool, or a narrow command prefix like Bash(npm test:*). Never a bare Bash, a shell, an interpreter or wrapper, git without its subcommand, or anything that pushes, merges or moves branches.`
      }
    })
    .join('\n')
}

// ---------- The run ----------

/**
 * A card's place in a run. pending: not started; running: its agent works; done: its PR is open; blocked: it failed,
 * hit a cap, or needs an answer; skipped: it waits on a blocked card; cancelled: the run was cancelled.
 */
export type RunCardStatus = 'pending' | 'running' | 'done' | 'blocked' | 'skipped' | 'cancelled'

export interface RunCard {
  key: string
  status: RunCardStatus
  dependsOn: string[]
}

/** The cards to start now: pending, every dependency done, in plan order, filling the slots `parallel` leaves free. */
export function readyCards(cards: readonly RunCard[], parallel: number): string[] {
  const status = new Map(cards.map((c) => [c.key, c.status]))
  const free = parallel - cards.filter((c) => c.status === 'running').length
  if (free <= 0) return []
  return cards
    .filter((c) => c.status === 'pending' && c.dependsOn.every((d) => status.get(d) === 'done'))
    .slice(0, free)
    .map((c) => c.key)
}

/** The pending cards that can never start because a card they depend on (directly or not) is blocked, with those blocked cards. */
export function blockedPropagation(cards: readonly RunCard[]): { key: string; waitingOn: string[] }[] {
  const byKey = new Map(cards.map((c) => [c.key, c]))
  const order = new Map(cards.map((c, i) => [c.key, i]))
  const memo = new Map<string, Set<string>>()
  const roots = (key: string, seen: Set<string>): Set<string> => {
    const hit = memo.get(key)
    if (hit) return hit
    const out = new Set<string>()
    if (seen.has(key)) return out // a cycle: validatePlan refuses these, so only a damaged file gets here
    seen.add(key)
    for (const d of byKey.get(key)?.dependsOn ?? []) {
      const dep = byKey.get(d)
      if (!dep) continue
      if (dep.status === 'blocked') out.add(d)
      else if (dep.status === 'pending' || dep.status === 'skipped') for (const r of roots(d, seen)) out.add(r)
    }
    memo.set(key, out)
    return out
  }
  return cards
    .filter((c) => c.status === 'pending')
    .map((c) => ({ key: c.key, waitingOn: [...roots(c.key, new Set())].sort((a, b) => order.get(a)! - order.get(b)!) }))
    .filter((x) => x.waitingOn.length > 0)
}

/** Whether no card can make progress: nothing runs and nothing can start. Then the run reports. */
export function runSettled(cards: readonly RunCard[]): boolean {
  return !cards.some((c) => c.status === 'running') && readyCards(cards, Number.MAX_SAFE_INTEGER).length === 0
}

// ---------- The run's state ----------

/**
 * writing: the spec writer works in the starting chat; specReview: the spec card waits on the user; planning: the planner
 * works on the approved spec; planReview: the plan card waits on the user; ready: the plan is approved and its cards are on
 * the board (the run comes next); cancelled: the user cancelled (the spec file and cards stay); interrupted: a restart cut it off.
 */
export type AutopilotStage =
  'writing' | 'specReview' | 'planning' | 'planReview' | 'ready' | 'running' | 'reported' | 'cancelled' | 'interrupted'
export const AUTOPILOT_FINAL: readonly AutopilotStage[] = ['reported', 'cancelled', 'interrupted']
export const isRunOpen = (r: Pick<AutopilotRun, 'stage'>): boolean => !AUTOPILOT_FINAL.includes(r.stage)

export interface AutopilotRun {
  id: string
  chatId: string // the starting chat: the spec writer works here, the spec card and the report show here
  agent: string // its agent, the spec writer
  cwd: string // the repo folder: the starting chat's folder
  input: string // what the user typed after /autopilot, flags taken off
  capUsd: number
  parallel: number
  night: boolean
  noQuestions: boolean
  questionsAsked?: number // questions the spec writer's cards asked so far; at most AUTOPILOT_QUESTIONS_MAX in all
  workerAgent?: string // --agent; absent = the starting chat's agent
  stage: AutopilotStage
  specPath: string // absolute
  specGiven: boolean // the user gave the spec (a file or the text): no writer ran first
  revisions: number // writer turns after the first: the user's Request changes and the server's own fixes
  autoFixes: number // revisions the server sent because the spec broke its rules
  problems: SpecProblem[] // of the spec file as last read
  note?: string // why the card waits: the writer stopped, wrote no spec, or a restart cut it off
  startedAt: number
  updatedAt: number
  approvedAt?: number
  // The plan (slice 3). Absent until the planner first answers.
  behavior?: BehaviorItem[] // the approved spec's items, frozen at Approve: the plan is checked against these
  plan?: AutopilotPlan // the plan the card shows: valid, or null-like absent when the planner failed (`note` says why)
  planProblems?: PlanProblem[] // of the plan shown, when the planner ran out of tries without a valid one
  planTries?: number // planner calls in the current round; PLAN_TRIES at most
  planCostUsd?: number // every planner call of the run
  planApprovedAt?: number
  mainTodoId?: string // the main task on the board
  cards?: RunCardState[] // the subtasks, in plan order
  // The run (slice 4).
  epicBranch?: string // every card's PR targets it; the spec is committed there
  runStartedAt?: number
  reportedAt?: number
  report?: RunReport
  specCostUsd?: number // the starting chat's spend from the start to the spec's approval
  // Slice 5: the cap, pause and restarts.
  pausedAt?: number // the user paused the whole run: nothing new starts and nothing is sent until Resume
  capLimitUsd?: number // the cap, raised by a Resume on a capped chat; absent = capUsd
  capHitAt?: number // the run reached its cap: no card starts after this, and the run reports
  capSpentUsd?: number
  // Slice 7: a --night run waits at `ready` for Night Shift's next shift, then starts in it.
  shiftId?: string // the Night Shift shift that started it
  dismissedAt?: number // the report card was closed; the run stays in the list
}

/**
 * One card's run. working: the agent works toward its goal and check; reviewing: the reviewer reads its diff; fixing: the
 * agent fixes the review's findings; finishing: commit nudge, push and PR.
 */
export interface RunCardState {
  key: string
  todoId: string
  status: RunCardStatus
  phase?: 'working' | 'reviewing' | 'fixing' | 'finishing'
  chatId?: string
  branch?: string
  root?: string // its worktree's root: the tool gate's "inside"
  prBase?: string // the branch its PR targets: the epic branch, or the branch of the card it depends on
  reviewRounds?: number
  nudged?: boolean // asked once to commit a dirty tree before the PR
  reason?: string // blocked: why
  question?: string // blocked: what the user must answer or allow
  waitingOn?: string[] // skipped: the blocked cards it waits on
  pr?: { number: number; url: string }
  reviewCostUsd?: number
  phaseAt?: number // when it entered its phase: a check state older than this is stale
  pendingSend?: { text: string; command?: import('./commands').SentCommand } // held while the run is paused
  startedAt?: number
  endedAt?: number
}

export type PlanAnswer = { kind: 'approve'; plan: AutopilotPlan } | { kind: 'replan'; feedback: string } | { kind: 'cancel' }
export const PLAN_TRIES = 3 // planner calls before a refused plan goes to the user

export type SpecAnswer = { kind: 'approve' } | { kind: 'changes'; feedback: string } | { kind: 'cancel' }

export const AUTOPILOT_QUESTIONS_MAX = 5
export const SPEC_FIX_MAX = 2 // the server's own revisions of a spec that breaks the rules; then the user decides
export const SPEC_TEXT_MAX = 200_000
export const SPEC_FEEDBACK_MAX = 4_000

export const AUTOPILOT_REFUSALS = {
  room: 'Autopilot runs from a chat with one agent',
  asked: 'Autopilot cannot run in a chat another agent asked',
  workflow: 'Autopilot cannot run in a workflow step’s chat',
  local: 'Autopilot plans and reviews on Claude, so it can’t use an agent on a local model',
  busy: 'This chat already has an Autopilot run; cancel it first',
  noChat: 'Open a chat in the repo folder first, then type /autopilot',
  gone: 'That Autopilot run is over',
  notReview: 'The spec is not waiting for review',
  noSpec: 'The spec file is missing',
  emptyFeedback: 'Say what to change',
  feedbackLong: `Keep the feedback under ${SPEC_FEEDBACK_MAX} characters`,
  specLong: `Keep the spec under ${SPEC_TEXT_MAX} characters`,
  outsideFolder: 'The spec file must be inside the chat’s folder',
  notPlanReview: 'The plan is not waiting for review',
  planFailed: 'The planner did not return a plan',
  notReported: 'The run has no report yet',
  notQueued: 'The run is not waiting to start',
  capped:
    'The run reached its spend cap, so it cannot go on. Resume its paused chat to allow more, or cancel the run and start again with a higher --cap.'
} as const

export const NO_QUESTIONS_TEXT =
  'Autopilot runs with --no-questions: ask nothing. Take your recommended answer for each open point, list it under Assumptions, and write the spec.'
export const TOO_MANY_QUESTIONS_TEXT = `Ask at most ${AUTOPILOT_QUESTIONS_MAX} questions, in one card: keep only those whose answer changes what gets built, take your recommended answer for the rest and list it under Assumptions.`

/** How many questions an AskUserQuestion call asks; 0 for a malformed one, which the CLI refuses itself. */
export const questionCount = (input: unknown): number => {
  const qs = input && typeof input === 'object' ? (input as { questions?: unknown }).questions : undefined
  return Array.isArray(qs) ? qs.length : 0
}

/**
 * The refusal for the spec writer's AskUserQuestion call, or null to let its card through. `asked`: the questions its earlier
 * cards already asked in this writing stage, since the limit is for the whole spec, not one call (a call holds at most 4).
 */
export function questionGateText(input: unknown, noQuestions: boolean, asked = 0): string | null {
  if (noQuestions) return NO_QUESTIONS_TEXT
  const n = questionCount(input)
  if (asked + n <= AUTOPILOT_QUESTIONS_MAX) return null
  const left = Math.max(0, AUTOPILOT_QUESTIONS_MAX - asked)
  return left === 0 ? NO_QUESTIONS_LEFT_TEXT : `${TOO_MANY_QUESTIONS_TEXT} You have ${left} left.`
}

export const NO_QUESTIONS_LEFT_TEXT = `You already asked your ${AUTOPILOT_QUESTIONS_MAX} questions. Ask nothing more: take your recommended answer for each open point, list it under Assumptions, and write the spec.`

/** A short file-name slug from the input's first words: lowercase letters and digits, at most 6 words. */
export function specSlug(input: string): string {
  const words = input
    .split(/\r?\n/)[0]
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => w !== '')
    .slice(0, 6)
  const slug = words.join('-').slice(0, 50).replace(/-+$/, '')
  return slug === '' ? 'autopilot' : slug
}

/** The repo's spec naming (`YYYY-MM-DD-<slug>-design.md`), with -2, -3... when the name is taken. */
export function specFileName(date: string, slug: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const name = `${date}-${slug}${n === 1 ? '' : `-${n}`}-design.md`
    if (!taken.has(name)) return name
  }
}

/** Text the user pasted as the spec itself: more than one line, and every section is there. */
export function looksLikeSpec(text: string): boolean {
  return text.includes('\n') && !checkSpec(text).problems.some((p) => p.kind === 'missingSection')
}

const specFormat = (specPath: string): string =>
  [
    `Write the spec to ${specPath} with exactly these sections, as "## " headings, in this order:`,
    SPEC_SECTIONS.map((s) => `- ${s}`).join('\n'),
    'Rules for the sections:',
    '- Behavior: a numbered list (1., 2., ...). Each item is one behavior a test or command can check. Refer to item n as Bn.',
    '- Acceptance checks: a bulleted list. Each line is one real command from this repo in `backticks`, then the items it checks, e.g. - `npx vitest run path/to/x.test.ts` covers B1, B2',
    '- Every Behavior item needs at least one acceptance check. An item with no way to check it is rewritten until it can be checked, or moved to Open risks.',
    '- Affected areas and files: the docs, folders and files the work touches, as repo paths.',
    '- Assumptions: every answer you chose yourself. Write "None." when there are none. Every section needs text.'
  ].join('\n')

/** The spec writer's prompt: what `/autopilot` sends the starting chat's agent. */
export function specWriterPrompt(o: { input: string; specPath: string; noQuestions: boolean }): string {
  const asking = o.noQuestions
    ? ['Ask the user nothing. For every open point take the answer you would recommend and list it under Assumptions.']
    : [
        `Then, only if needed, ask the user at most ${AUTOPILOT_QUESTIONS_MAX} questions, all at once in one AskUserQuestion call. Ask only what changes what gets built and what the repo cannot answer. Put your recommended option first in each question and end its label with "(Recommended)".`,
        'If the user skips a question, or the card is refused, take your recommended answer and list it under Assumptions.'
      ]
  return [
    'You are the spec writer of an Autopilot run. Turn the request below into a full spec that a planner will split into cards for agents to build without the user.',
    '',
    `Request: ${o.input.trim()}`,
    '',
    'First read the repo: CLAUDE.md, the docs for the areas the request touches, and the code you would change. Never ask the user something the repo answers.',
    ...asking,
    'Do not change any code: write only the spec file.',
    '',
    specFormat(o.specPath),
    '',
    `End your reply with one line: Spec written: ${o.specPath}`
  ].join('\n')
}

/** The user's Request changes, sent to the writer. */
export function specRevisePrompt(feedback: string, specPath: string): string {
  return [
    `Revise the Autopilot spec at ${specPath}. Read it again first: the user may have edited it. Change what they ask:`,
    '',
    feedback.trim(),
    '',
    'Keep every section and the rules for them. Do not change any code.',
    `End your reply with one line: Spec written: ${specPath}`
  ].join('\n')
}

/** The server's own revision when the spec breaks the rules. */
export function specFixPrompt(problems: readonly SpecProblem[], specPath: string): string {
  return [
    `The Autopilot spec at ${specPath} does not follow the rules yet:`,
    specProblemText(problems),
    '',
    specFormat(specPath),
    '',
    `Fix the file. End your reply with one line: Spec written: ${specPath}`
  ].join('\n')
}

// ---------- The plan on the board ----------

/** The cards in an order where each comes after its dependencies, keeping the given order wherever it already allows. */
export function dependencyOrder(cards: readonly PlanCard[]): PlanCard[] {
  const keys = new Set(cards.map((c) => c.key))
  const placed = new Set<string>()
  const out: PlanCard[] = []
  const left = [...cards]
  while (left.length > 0) {
    const i = left.findIndex((c) => c.dependsOn.every((d) => placed.has(d) || !keys.has(d)))
    // A cycle (validatePlan refuses these): keep the rest as given rather than loop.
    const next = left.splice(i === -1 ? 0 : i, 1)[0]
    placed.add(next.key)
    out.push(next)
  }
  return out
}

/** The main task's title: the spec's own `# ` title, else the input's first line. */
export function mainTaskTitle(spec: string, input: string): string {
  const h = /^#\s+(.+)$/m.exec(spec)
  return (h ? h[1] : input.split('\n')[0]).trim().slice(0, 300) || 'Autopilot run'
}

export function mainTaskDescription(specPath: string, behavior: readonly BehaviorItem[]): string {
  return [`Autopilot run. Spec: \`${specPath}\``, '', 'Behavior:', ...behavior.map((b) => `- ${b.id}: ${b.text}`)].join('\n')
}

/** A subtask's notes: what its agent reads, and what the user sees on the card. */
export function subtaskDescription(card: PlanCard, behavior: readonly BehaviorItem[], specPath: string): string {
  const items = card.covers.map((id) => `- ${id}: ${behavior.find((b) => b.id === id)?.text ?? ''}`)
  return [
    card.goal,
    '',
    'Covers:',
    ...items,
    '',
    `Check: \`${card.check}\``,
    ...(card.files.length > 0 ? ['', 'Files:', ...card.files.map((f) => `- \`${f}\``)] : []),
    '',
    `Spec: \`${specPath}\``
  ].join('\n')
}

// ---------- Card runs ----------

export const REVIEW_ROUNDS = 3 // reviewer passes per card; findings left after the last one block it
export const DIFF_MAX = 120_000 // characters of diff the reviewer reads

// Tools a card's agent always has inside its worktree, beyond the run's allow list.
const FILE_READ = new Set(['Read', 'Glob', 'Grep', 'LS'])
const FILE_WRITE = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const FREE = new Set(['TodoWrite'])

const pathOf = (input: unknown): string | null => {
  const o = (input ?? {}) as Record<string, unknown>
  const p = o.file_path ?? o.notebook_path ?? o.path
  return typeof p === 'string' && p !== '' ? p : null
}

const slashes = (p: string): string => p.replace(/\\/g, '/')

/**
 * A path resolved against the worktree's root, with `.` and `..` collapsed and forward slashes; null for one that cannot be
 * read for sure: `~` (the CLI expands it to the user's home), or one that climbs above the filesystem's root.
 */
export function resolveIn(root: string, p: string): string | null {
  if (p.startsWith('~')) return null
  const norm = slashes(p)
  const abs = /^([A-Za-z]:)?\//.test(norm) ? norm : `${slashes(root).replace(/\/+$/, '')}/${norm}`
  const drive = /^[A-Za-z]:/.exec(abs)?.[0] ?? ''
  const segs: string[] = []
  for (const seg of abs.slice(drive.length).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (segs.length === 0) return null
      segs.pop()
    } else segs.push(seg)
  }
  return `${drive}/${segs.join('/')}`
}

const insideRoot = (root: string, abs: string): boolean => {
  const r = resolveIn('/', root)
  return r !== null && (abs === r || abs.startsWith(r === '/' ? '/' : `${r}/`))
}

// Inside the worktree but never written by a card's agent: the CLI's own settings and MCP servers (an allow rule written
// there would let later calls skip this gate), and git's own state.
const PROTECTED = /^(?:\.claude|\.git|\.mcp\.json|\.gitmodules|\.husky)(?:\/|$)/

// Git and GitHub moves no card's agent makes, whatever the plan allows: the server alone pushes and opens PRs, and nothing
// merges, rewrites or switches branches. `git -c` can run any program.
const FORBIDDEN = [
  /^git\s+(?:-C\s+\S+\s+)?(?:push|merge|rebase|reset|checkout|switch|branch|tag|remote|config|worktree|update-ref|filter-branch|filter-repo|clean|gc|reflog|replace|submodule)\b/,
  /^git\s+-c\b/,
  /^gh(?:\s|$)/,
  /\s--force(?:-with-lease)?\b/
]

/** Whether a command part is one no Autopilot card may run, whatever the plan allows. */
export const forbiddenPart = (part: string): boolean => FORBIDDEN.some((re) => re.test(part.trim()))

/** The folder a `cd <path>` part goes to, resolved against the root; null for anything else or one that cannot be read. */
function cdInto(root: string, part: string): string | null | undefined {
  const m = /^cd(?:\s+(.*))?$/.exec(part.trim())
  if (!m) return undefined
  const arg = (m[1] ?? '').trim()
  const path = /^'[^']*'$/.test(arg) || /^"[^"$`\\]*"$/.test(arg) ? arg.slice(1, -1) : arg
  if (path === '' || /['"$`\\\s]/.test(path)) return null
  return resolveIn(root, path)
}

/**
 * Whether a card's agent may run this tool call without asking. Files: reads and edits inside its worktree only, a path
 * resolved against it (`~`, a climb out and, through `real`, a symlink out are refused), and never a write to the protected
 * files. Bash: every part must be read-only or covered by a plan prefix rule; a `cd` must stay in the worktree; a forbidden
 * git or gh part is refused whatever the plan says. Any other tool only when the plan names it. Null when allowed, else
 * the request in words, which becomes the blocked card's question.
 */
export function cardToolRequest(
  tool: string,
  input: unknown,
  o: { tools: readonly string[]; root: string; real?(abs: string): string }
): string | null {
  if (FREE.has(tool)) return null
  if (FILE_READ.has(tool) || FILE_WRITE.has(tool)) {
    const given = pathOf(input)
    const pattern = tool === 'Glob' ? (input as { pattern?: unknown } | null)?.pattern : undefined
    // Glob and Grep with no path search the worktree; an absolute or climbing Glob pattern is a path too.
    const paths = [
      given,
      typeof pattern === 'string' && (/^([\\/~]|[A-Za-z]:)/.test(pattern) || /(^|[\\/])\.\.([\\/]|$)/.test(pattern)) ? pattern : null
    ]
    for (const p of paths) {
      if (p === null) continue
      const abs = resolveIn(o.root, p)
      if (abs === null || !insideRoot(o.root, abs)) return `${tool} outside its worktree: ${p}`
      if (o.real && !insideRoot(o.real(o.root), o.real(abs))) return `${tool} outside its worktree (through a link): ${p}`
      const rootAbs = resolveIn('/', o.root)!
      const rel = abs === rootAbs ? '' : abs.slice(rootAbs.length + 1)
      if (FILE_WRITE.has(tool) && PROTECTED.test(rel)) return `${tool} of a protected file: ${p}`
    }
    return null
  }
  if (tool === 'Bash') {
    const cmd = (input as { command?: unknown } | null)?.command
    if (typeof cmd !== 'string' || cmd.trim() === '') return 'Bash with no command'
    const parts = commandParts(cmd)
    if (parts.length === 0) return `Bash: ${cmd.trim().slice(0, 300)}`
    const rules = o.tools.filter((t) => t.startsWith('Bash('))
    for (const part of parts) {
      if (forbiddenPart(part)) return `Bash: ${cmd.trim().slice(0, 300)}`
      const dir = cdInto(o.root, part)
      if (dir !== undefined) {
        if (dir === null || !insideRoot(o.root, dir)) return `Bash: ${cmd.trim().slice(0, 300)}`
        continue
      }
      if (!isSafePart(part) && coveredBy(part, rules) === null) return `Bash: ${cmd.trim().slice(0, 300)}`
    }
    return null
  }
  if (o.tools.includes(tool)) return null
  return `${tool}${input && typeof input === 'object' ? ` ${JSON.stringify(input).slice(0, 200)}` : ''}`
}

export const toolBlockedText = (request: string): string =>
  `This Autopilot run does not allow that call (${request}). Stop here and end your reply: the user decides whether to allow it.`

/** The goal a card's agent works toward with /reach-goal. */
export const cardGoalText = (card: PlanCard): string =>
  `The card "${card.title}" is done, all its work is committed on this branch, and \`${card.check}\` passes.`.slice(0, 2000)

/** What a card's agent reads before the goal's own rules. */
export function cardBrief(card: PlanCard, o: { behavior: readonly BehaviorItem[]; specPath: string; tools: readonly string[] }): string {
  return [
    `You work on one card of an Autopilot run, alone, in this git worktree. Nobody watches: work until the card is done.`,
    '',
    `Card: ${card.title}`,
    '',
    subtaskDescription(card, o.behavior, o.specPath),
    '',
    'Rules:',
    `- Read the spec (${o.specPath}) and the repo's CLAUDE.md first.`,
    '- Change only what the card needs. Add or update tests for what you build.',
    '- Commit your work on this branch with git (add and commit). Never push, merge, rebase onto another branch, or switch branches.',
    `- Allowed beyond reading and editing files here: ${o.tools.length > 0 ? o.tools.join(', ') : 'nothing'}. A call outside that is refused and stops the card.`,
    "- If you cannot go on without the user (a decision, an access), ask with the board's ask_user tool and end your reply."
  ].join('\n')
}

/** The reviewer's findings, as the worker reads them. */
export interface ReviewFinding {
  file: string
  line: number | null
  problem: string
  fix: string
}

export function reviewFixText(findings: readonly ReviewFinding[], round: number, max: number): string {
  return [
    `The review of your card found ${findings.length} ${findings.length === 1 ? 'problem' : 'problems'} (review ${round} of ${max}). Fix each one, keep the check passing, and commit:`,
    '',
    ...findings.map((f, i) => `${i + 1}. ${f.file}${f.line !== null ? `:${f.line}` : ''}: ${f.problem}\n   Fix: ${f.fix}`)
  ].join('\n')
}

export const COMMIT_NUDGE_TEXT = 'Commit every change on this branch (git add and git commit), then end your reply. Do not push.'

/** The PR's body: the spec, the Behavior items it delivers, the check and the review. */
export function prBody(
  card: PlanCard,
  o: { behavior: readonly BehaviorItem[]; specPath: string; epicBranch: string; reviewRounds: number }
): string {
  return [
    card.goal,
    '',
    `Spec: \`${o.specPath}\` on \`${o.epicBranch}\``,
    '',
    'Behavior items:',
    ...card.covers.map((id) => `- ${id}: ${o.behavior.find((b) => b.id === id)?.text ?? ''}`),
    '',
    `Check: \`${card.check}\` passes.`,
    `Review: ${o.reviewRounds} ${o.reviewRounds === 1 ? 'pass' : 'passes'}, no findings left.`
  ].join('\n')
}

export const AUTOPILOT_PR_FOOTER = 'Opened by ZumiBot Autopilot'

/** The epic branch's name for a run. */
export const epicBranchName = (slug: string, id: string): string =>
  `autopilot/${slug}-${id
    .replace(/[^a-z0-9]/gi, '')
    .slice(0, 6)
    .toLowerCase()}`

export interface RunReport {
  prs: { key: string; title: string; url: string }[]
  blocked: { key: string; title: string; reason: string; question?: string; chatId?: string }[]
  skipped: { key: string; title: string; waitingOn: string[] }[]
  undelivered: string[] // Behavior items no PR covers
  costs: { spec: number; plan: number; cards: { key: string; usd: number }[]; total: number }
  chats: { key: string; chatId: string }[]
  capHit?: { spentUsd: number; limitUsd: number } // the run stopped at its spend cap
}

/**
 * The report from the run's cards; `cardCost` is each card chat's spend (its reviews included: they are recorded against the
 * card's chat), `specCost` the starting chat's spec stage.
 */
export function runReport(run: AutopilotRun, o: { specCost: number; cardCost(chatId: string): number }): RunReport {
  const cards = run.cards ?? []
  const plan = new Map((run.plan?.cards ?? []).map((c) => [c.key, c]))
  const title = (k: string): string => plan.get(k)?.title ?? k
  const prs = cards.filter((c) => c.status === 'done' && c.pr).map((c) => ({ key: c.key, title: title(c.key), url: c.pr!.url }))
  const delivered = new Set(cards.filter((c) => c.status === 'done').flatMap((c) => plan.get(c.key)?.covers ?? []))
  const cardCosts = cards.filter((c) => c.chatId !== undefined).map((c) => ({ key: c.key, usd: round2(o.cardCost(c.chatId!)) }))
  const spec = round2(o.specCost)
  const planUsd = round2(run.planCostUsd ?? 0)
  return {
    prs,
    blocked: cards
      .filter((c) => c.status === 'blocked')
      .map((c) => ({
        key: c.key,
        title: title(c.key),
        reason: c.reason ?? 'Blocked',
        ...(c.question ? { question: c.question } : {}),
        ...(c.chatId ? { chatId: c.chatId } : {})
      })),
    skipped: cards.filter((c) => c.status === 'skipped').map((c) => ({ key: c.key, title: title(c.key), waitingOn: c.waitingOn ?? [] })),
    undelivered: (run.behavior ?? []).map((b) => b.id).filter((id) => !delivered.has(id)),
    costs: { spec, plan: planUsd, cards: cardCosts, total: round2(spec + planUsd + cardCosts.reduce((a, c) => a + c.usd, 0)) },
    chats: cards.filter((c) => c.chatId !== undefined).map((c) => ({ key: c.key, chatId: c.chatId! })),
    ...(run.capHitAt !== undefined ? { capHit: { spentUsd: round2(run.capSpentUsd ?? 0), limitUsd: runLimit(run) } } : {})
  }
}

/** How much a run may spend now: its cap, or what a Resume past the cap raised it to. */
export const runLimit = (run: Pick<AutopilotRun, 'capUsd' | 'capLimitUsd'>): number => Math.max(run.capUsd, run.capLimitUsd ?? 0)

export const RESUME_TEXT =
  'The server restarted while you worked on this card. Check where your work stands, then carry on toward the goal.'

export const capReasonText = (spent: number, limit: number): string =>
  'The run reached its spend cap (' + capText(spent) + ' of ' + capText(limit) + ').'

const capText = (n: number): string => '$' + n.toFixed(2)

const round2 = (n: number): number => Math.round(n * 100) / 100

/**
 * Where a card's branch starts and what its PR targets (slice 6). No dependency: the epic branch for both. One: its branch
 * starts from that card's branch and the PR is stacked on it, so the PR shows only this card's work. Several: it starts from
 * the first one's branch, the others are merged in, and the PR is stacked on the first. Null while a dependency has no branch.
 */
export function cardBase(
  card: Pick<PlanCard, 'dependsOn'>,
  states: readonly Pick<RunCardState, 'key' | 'branch'>[],
  epicBranch: string
): { start: string; merge: string[]; prBase: string } | null {
  if (card.dependsOn.length === 0) return { start: epicBranch, merge: [], prBase: epicBranch }
  const branches = card.dependsOn.map((k) => states.find((s) => s.key === k)?.branch)
  if (branches.some((b) => b === undefined)) return null
  const [first, ...rest] = branches as string[]
  return { start: first, merge: rest, prBase: first }
}

export const NIGHT_QUEUED_TEXT =
  "Queued for the night: it starts when Night Shift's next shift opens (its window, or Start now in Night Shift). Start it now if you like."

/** A run's line in a Night Shift report: where it stands, from its report once it has one. */
export function shiftLineText(run: AutopilotRun): string {
  const r = run.report
  if (r)
    return `${r.prs.length} ${r.prs.length === 1 ? 'PR' : 'PRs'} opened, ${r.blocked.length} blocked, ${r.skipped.length} skipped${r.capHit ? ', stopped at its spend cap' : ''}.`
  const cards = run.cards ?? []
  if (run.stage === 'cancelled') return 'Cancelled.'
  return `Running: ${cards.filter((c) => c.status === 'done').length} of ${cards.length} cards done.`
}
