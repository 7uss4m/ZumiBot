import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { CoachTarget } from '@zumibot/shared/coach'
import { engineCaps, engineOfAgent } from '@zumibot/shared/engine'
import { parseAgent, split } from '@zumibot/shared/frontmatter'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { assertInside, isInside, writeFileAtomic } from '../fsutil'

const isFile = (p: string): Promise<boolean> =>
  fs.stat(p).then(
    (s) => s.isFile(),
    () => false
  )
const exists = (p: string): Promise<boolean> =>
  fs.access(p).then(
    () => true,
    () => false
  )

/**
 * The CLAUDE.md a project rule goes to: the nearest existing one from the chat's start folder upward, stopping at the git top
 * (a folder holding `.git`, folder or file) or just below home; none exists: the git top's (a new file). Null when the folder
 * is home itself (it would be a global rule under a "Project" label) or no git top and no file is found (a stray file).
 * A chat in a ZumiBot worktree starts from the folder the user picked: the worktree's own copy lives only on its branch.
 */
export async function projectClaudeMd(meta: Pick<ChatMeta, 'cwd' | 'worktree'>, home: string): Promise<string | null> {
  const start = resolve(meta.worktree?.folder ?? meta.cwd)
  const top = resolve(home)
  if (isInside(start, top)) return null // home itself, or a folder above it
  // Stops at home by a path comparison; a start folder outside home never meets it and ends at the root.
  for (let d = start; relative(d, top) !== '';) {
    const up = dirname(d)
    if (up === d) return null // the file system root is never a project
    const file = join(d, 'CLAUDE.md')
    if ((await isFile(file)) || (await exists(join(d, '.git')))) return file
    d = up
  }
  return null
}

export const userClaudeMd = (claudeDir: string): string => join(claudeDir, 'CLAUDE.md')

/** Whether the agent keeps memories for all projects, with Claude's own tools or ZumiBot's. */
export const hasCoachMemory = (agent: Pick<AgentSummary, 'provider' | 'memory'>): boolean =>
  engineCaps(engineOfAgent(agent)).memory && agent.memory?.trim().toLowerCase() === 'user'

/** The targets a proposal offers for this agent, in the card's order. Only a Claude agent reads CLAUDE.md. */
export function validTargets(agent: AgentSummary, project: string | null): CoachTarget[] {
  const out: CoachTarget[] = ['agent']
  if (hasCoachMemory(agent)) out.push('memory')
  if (agent.provider !== undefined) return out
  if (project !== null) out.push('project')
  out.push('everyone')
  return out
}

export function targetLabel(target: CoachTarget, agentDisplay: string): string {
  switch (target) {
    case 'agent':
      return `@${agentDisplay}'s instructions`
    case 'memory':
      return `@${agentDisplay}'s memory`
    case 'project':
      return 'Project CLAUDE.md'
    case 'everyone':
      return 'Your CLAUDE.md (all agents)'
  }
}

/** What the card's Apply is checked against: a changed file gives another hash, a file that does not exist yet is 'new'. */
export const hashText = (text: string | null): string => (text === null ? 'new' : createHash('sha256').update(text, 'utf8').digest('hex'))

/** The file's text, or null when it does not exist; any other failure throws. */
export async function readText(path: string): Promise<string | null> {
  try {
    return await fs.readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Writes an agent file whose text is `after` (coachEdit's result). Not through AgentStore.save, which can rewrite the `tools:`
 * line: the preview showed only the body, so the frontmatter must come out byte for byte as it went in. The messages name no path.
 */
export async function writeAgentBody(agentsDir: string, filePath: string, after: string): Promise<void> {
  const full = assertInside(agentsDir, filePath)
  if (basename(full, '.md') === ZUMI_BOT_NAME) throw new Error('This agent cannot be changed')
  const before = await fs.readFile(full, 'utf8')
  const was = parseAgent(before)
  if (!was.ok) throw new Error('The agent file does not parse')
  if (was.fields.name === ZUMI_BOT_NAME) throw new Error('This agent cannot be changed')
  const now = parseAgent(after)
  if (!now.ok || now.fields.name !== was.fields.name) throw new Error('The edit would break the agent file')
  if (split(before)?.head !== split(after)?.head) throw new Error('The edit would change the frontmatter')
  await writeFileAtomic(full, after) // no mode: an existing file keeps its own
}

/** An existing file keeps its mode (writeFileAtomic); the folder is made for `~/.claude/CLAUDE.md` on a fresh machine. */
export async function writeClaudeMd(path: string, after: string, makeFolder = true): Promise<void> {
  if (makeFolder) await fs.mkdir(dirname(path), { recursive: true })
  await writeFileAtomic(path, after)
}
