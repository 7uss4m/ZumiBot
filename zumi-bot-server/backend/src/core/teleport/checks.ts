import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import type { ChatItem } from '@zumibot/shared/types'
import { TELEPORT_CAPS, TELEPORT_V, safeRelative, type TeleportFacts, type TeleportReport } from '@zumibot/shared/teleport'

const builtins = new Set(
  'cd echo printf pwd export unset source alias unalias set shopt read test true false exit return local declare typeset readonly shift wait jobs fg bg kill history eval exec trap umask ulimit type command hash help getopts break continue : .'.split(
    ' '
  )
)
const KEYWORDS = new Set('env command if then else elif do while until time sudo ! { ('.split(' '))
const SKIPPED = new Set('for case esac fi done } ) function select'.split(' '))
// A heredoc's body is text, not commands.
const heredoc = /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\n|$)|$)/g
// One command: a run with no separator outside quotes.
const segment = /(?:"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^;&|\n"'\\])+/g
/** A conservative name inventory, never commands or their arguments. */
export function programsOf(items: readonly ChatItem[]): string[] {
  const names = new Set<string>()
  for (const item of items) {
    if (item.type !== 'tool' || item.name !== 'Bash' || !item.input || typeof item.input !== 'object') continue
    const cmd = (item.input as { command?: unknown }).command
    if (typeof cmd !== 'string') continue
    for (const part of cmd.replace(heredoc, '$3\n').match(segment) ?? []) {
      const words = part.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
      while (words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || KEYWORDS.has(words[0]!))) words.shift()
      const word = words[0]?.replace(/^['"]|['"]$/g, '')
      if (!word || SKIPPED.has(word)) continue
      const name = basename(word)
      if (/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,99}$/.test(name) && !builtins.has(name)) names.add(name)
      if (names.size === TELEPORT_CAPS.programs) return [...names]
    }
  }
  return [...names]
}
export interface SourceFactsDeps {
  agent: string
  engine: string
  root: string
  home: string
  kind: TeleportFacts['kind']
  branch: string | null
  items: readonly ChatItem[]
  bytes: number
  folderFacts(): Promise<Pick<TeleportFacts, 'roots' | 'commits' | 'lfs' | 'submodules' | 'nested'>>
  vaultItems(): Promise<string[]>
  mcpServers(): Promise<string[]>
  skills(): Promise<string[]>
  modules(): Promise<boolean>
  processes: number
}
export async function collectFacts(d: SourceFactsDeps): Promise<TeleportFacts> {
  const rel = relative(d.home, d.root).split(sep).join('/')
  const f = d.kind === 'repo' ? await d.folderFacts() : { roots: [], commits: [], lfs: false, submodules: [], nested: [] }
  return {
    ...f,
    agent: d.agent,
    engine: d.engine,
    kind: d.kind,
    homeRel: safeRelative(rel) && !isAbsolute(rel) ? rel : null,
    branch: d.branch,
    programs: programsOf(d.items),
    vaultItems: await d.vaultItems(),
    mcpServers: await d.mcpServers(),
    skills: await d.skills(),
    modules: await d.modules(),
    items: { count: d.items.length, lastId: d.items.at(-1)?.id ?? null },
    bytes: d.bytes,
    history: d.engine === 'claude',
    processes: d.processes
  }
}
export interface RepoDeps {
  home: string
  localFolder?: string | null
  chatFolders: readonly string[]
  /** Existing directory inside a repo, with root commits and any requested commits held as commits. */
  repo(folder: string, commits: readonly string[]): Promise<{ root: string; commits: readonly string[] } | null>
}
export async function findRepo(f: TeleportFacts, d: RepoDeps, typed?: string): Promise<string | null> {
  const candidates =
    typed !== undefined
      ? [typed]
      : [d.localFolder, f.homeRel && safeRelative(f.homeRel) ? resolve(d.home, f.homeRel) : null, ...d.chatFolders]
  for (const path of new Set(candidates)) {
    if (!path) continue
    const r = await d.repo(path, [...f.roots, ...f.commits])
    if (r && r.commits.some((c) => f.roots.includes(c) || f.commits.includes(c))) return r.root
  }
  return null
}
export interface JudgeDeps {
  folder: string | null
  version: number
  freeBytes: number
  margin?: number
  localItems?: { count: number; lastId: string | null }
  running: boolean
  agent(name: string): Promise<'ok' | 'missing' | 'broken'>
  cli(engine: string): Promise<'ok' | 'missing' | 'signedOut'>
  program(name: string): Promise<boolean>
  vaultItems(): Promise<readonly string[]>
  /** Null: could not be read, so nothing is said about it. */
  mcpServers(): Promise<readonly string[] | null>
  skills(): Promise<readonly string[] | null>
  modules(folder: string): Promise<boolean>
}
export async function judge(f: TeleportFacts, d: JudgeDeps): Promise<TeleportReport> {
  const r: TeleportReport = { blocks: [], warnings: [], folder: d.folder, bytes: f.bytes }
  if (d.version !== TELEPORT_V) r.blocks.push({ kind: 'version' })
  if (f.kind === 'repo' && !d.folder) {
    r.blocks.push({ kind: 'noRepo' })
    r.needsFolder = true
  }
  if (
    d.localItems &&
    (d.localItems.count > f.items.count || (d.localItems.count === f.items.count && d.localItems.lastId !== f.items.lastId))
  )
    r.blocks.push({ kind: 'newerThere' })
  if (d.running) r.blocks.push({ kind: 'runningThere' })
  if (f.bytes > d.freeBytes - (d.margin ?? 64 * 1024 * 1024)) r.blocks.push({ kind: 'disk' })
  const a = await d.agent(f.agent)
  if (a !== 'ok') r.warnings.push({ kind: a === 'missing' ? 'noAgent' : 'agentBroken', name: f.agent })
  const cli = await d.cli(f.engine)
  if (cli !== 'ok') r.warnings.push({ kind: cli === 'missing' ? 'noCli' : 'signedOut' })
  for (const name of f.programs) if (!(await d.program(name))) r.warnings.push({ kind: 'program', name })
  for (const [kind, wanted, available] of [
    ['vaultItem', f.vaultItems, await d.vaultItems()],
    ['mcpServer', f.mcpServers, await d.mcpServers()],
    ['skill', f.skills, await d.skills()]
  ] as const)
    for (const name of wanted) if (available && !available.includes(name)) r.warnings.push({ kind, name })
  if (f.modules && (!d.folder || !(await d.modules(d.folder)))) r.warnings.push({ kind: 'modules' })
  if (f.lfs) r.warnings.push({ kind: 'lfs' })
  if (f.submodules.length) r.warnings.push({ kind: 'submodule' })
  if (f.nested.length) r.warnings.push({ kind: 'nestedRepo' })
  if (!f.history) r.warnings.push({ kind: 'history' })
  if (f.kind === 'none') r.warnings.push({ kind: 'filesStay' })
  if (f.processes > 0) r.warnings.push({ kind: 'processes', name: String(f.processes) })
  return r
}
