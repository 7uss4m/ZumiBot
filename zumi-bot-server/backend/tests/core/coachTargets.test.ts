import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join, parse } from 'node:path'
import type { AgentSummary } from '@zumibot/shared/types'
import {
  hashText,
  projectClaudeMd,
  readText,
  targetLabel,
  userClaudeMd,
  validTargets,
  writeAgentBody,
  writeClaudeMd
} from '../../src/core/coach/coachTargets'
import { isWindows } from '../support/platform'

let tmp: string
let home: string
let agentsDir: string

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-coach-targets-')))
  home = join(tmp, 'home')
  agentsDir = join(home, '.claude', 'agents')
  await fs.mkdir(agentsDir, { recursive: true })
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const dir = async (...parts: string[]): Promise<string> => {
  const p = join(home, ...parts)
  await fs.mkdir(p, { recursive: true })
  return p
}
const touch = (p: string, text = 'x'): Promise<void> => fs.writeFile(p, text)

describe('projectClaudeMd', () => {
  test('nearest CLAUDE.md upward wins, stopping at the git top', async () => {
    const repo = await dir('work', 'repo')
    await fs.mkdir(join(repo, '.git'))
    const pkg = await dir('work', 'repo', 'pkg', 'src')
    await touch(join(home, 'work', 'CLAUDE.md')) // above the git top: never read
    await touch(join(repo, 'CLAUDE.md'))
    expect(await projectClaudeMd({ cwd: pkg }, home)).toBe(join(repo, 'CLAUDE.md'))
    await touch(join(repo, 'pkg', 'CLAUDE.md'))
    expect(await projectClaudeMd({ cwd: pkg }, home)).toBe(join(repo, 'pkg', 'CLAUDE.md'))
  })
  test('no CLAUDE.md in a repo gives <gitTop>/CLAUDE.md', async () => {
    const repo = await dir('work', 'repo')
    await fs.mkdir(join(repo, '.git'))
    await touch(join(home, 'work', 'CLAUDE.md'))
    const sub = await dir('work', 'repo', 'a', 'b')
    expect(await projectClaudeMd({ cwd: sub }, home)).toBe(join(repo, 'CLAUDE.md'))
    await expect(fs.stat(join(repo, 'CLAUDE.md'))).rejects.toThrow() // only named, not created
  })
  test('a .git file counts as the git top', async () => {
    const repo = await dir('work', 'repo')
    await touch(join(repo, '.git'), 'gitdir: /elsewhere')
    const sub = await dir('work', 'repo', 'a')
    expect(await projectClaudeMd({ cwd: sub }, home)).toBe(join(repo, 'CLAUDE.md'))
  })
  test('a CLAUDE.md folder is not a CLAUDE.md', async () => {
    const repo = await dir('work', 'repo')
    await fs.mkdir(join(repo, '.git'))
    await dir('work', 'repo', 'CLAUDE.md')
    // Named as the new file's place; writing it later fails loudly rather than being read as text.
    expect(await projectClaudeMd({ cwd: repo }, home)).toBe(join(repo, 'CLAUDE.md'))
  })
  test('a worktree chat starts from worktree.folder', async () => {
    const main = await dir('work', 'main')
    await fs.mkdir(join(main, '.git'))
    await touch(join(main, 'CLAUDE.md'))
    const wt = await dir('work', 'wt')
    await fs.mkdir(join(wt, '.git'))
    await touch(join(wt, 'CLAUDE.md'))
    const meta = { cwd: join(wt, 'sub'), worktree: { root: wt, folder: main } as never }
    expect(await projectClaudeMd(meta, home)).toBe(join(main, 'CLAUDE.md'))
  })
  test('home folder gives null, even with a CLAUDE.md or a .git there', async () => {
    await touch(join(home, 'CLAUDE.md'))
    expect(await projectClaudeMd({ cwd: home }, home)).toBeNull()
    await fs.mkdir(join(home, '.git'))
    expect(await projectClaudeMd({ cwd: home }, home)).toBeNull()
  })
  test('a start folder outside home walks up to the root without error, null when nothing is found', async () => {
    // Not made, and right under the root: a stray .git or CLAUDE.md in the temp folder must not decide this.
    const none = join(parse(os.tmpdir()).root, `zumibot-none-${randomUUID()}`, 'a', 'b')
    expect(await projectClaudeMd({ cwd: none }, home)).toBeNull()
    const outside = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-outside-'))
    try {
      const deep = join(outside, 'a', 'b')
      await fs.mkdir(deep, { recursive: true })
      await touch(join(outside, 'CLAUDE.md'))
      expect(await projectClaudeMd({ cwd: deep }, home)).toBe(join(outside, 'CLAUDE.md'))
    } finally {
      await fs.rm(outside, { recursive: true, force: true })
    }
  })
  test('a non-repo folder without CLAUDE.md gives null, and never walks to ~/CLAUDE.md', async () => {
    await touch(join(home, 'CLAUDE.md'))
    const downloads = await dir('Downloads')
    expect(await projectClaudeMd({ cwd: downloads }, home)).toBeNull()
    expect(await projectClaudeMd({ cwd: await dir('Downloads', 'x', 'y') }, home)).toBeNull()
  })
  test('a non-repo folder with a CLAUDE.md above it finds it', async () => {
    const notes = await dir('notes')
    await touch(join(notes, 'CLAUDE.md'))
    expect(await projectClaudeMd({ cwd: await dir('notes', 'deep') }, home)).toBe(join(notes, 'CLAUDE.md'))
  })
  test('a folder that is gone still resolves from its nearest parent', async () => {
    const repo = await dir('work', 'repo')
    await fs.mkdir(join(repo, '.git'))
    expect(await projectClaudeMd({ cwd: join(repo, 'removed', 'tree') }, home)).toBe(join(repo, 'CLAUDE.md'))
  })
})

test('userClaudeMd is CLAUDE.md in the config folder', () => {
  expect(userClaudeMd('/c')).toBe(join('/c', 'CLAUDE.md'))
})

describe('validTargets', () => {
  const agent = (o: Partial<AgentSummary> = {}): AgentSummary => ({
    filePath: '/a/x.md',
    name: 'x',
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...o
  })
  test('a Claude agent with memory and a project gets all four, in order', () => {
    expect(validTargets(agent({ memory: 'user' }), '/p/CLAUDE.md')).toEqual(['agent', 'memory', 'project', 'everyone'])
  })
  test('without memory, no memory target; other scopes are not user memory', () => {
    expect(validTargets(agent(), '/p/CLAUDE.md')).toEqual(['agent', 'project', 'everyone'])
    expect(validTargets(agent({ memory: 'project' }), '/p/CLAUDE.md')).toEqual(['agent', 'project', 'everyone'])
  })
  test('other engines get the agent file, and memory when they keep one', () => {
    expect(validTargets(agent({ provider: 'codex', memory: 'user' }), '/p/CLAUDE.md')).toEqual(['agent', 'memory'])
    expect(validTargets(agent({ provider: 'codex', memory: 'project' }), '/p/CLAUDE.md')).toEqual(['agent'])
    expect(validTargets(agent({ provider: 'ag-ui', memory: 'user' }), '/p/CLAUDE.md')).toEqual(['agent'])
    expect(validTargets(agent({ provider: 'acp' }), '/p/CLAUDE.md')).toEqual(['agent'])
  })
  test('no project path, no project target', () => {
    expect(validTargets(agent({ memory: 'user' }), null)).toEqual(['agent', 'memory', 'everyone'])
  })
})

test('targetLabel', () => {
  expect(targetLabel('agent', 'Builder')).toBe("@Builder's instructions")
  expect(targetLabel('memory', 'Builder')).toBe("@Builder's memory")
  expect(targetLabel('project', 'Builder')).toBe('Project CLAUDE.md')
  expect(targetLabel('everyone', 'Builder')).toBe('Your CLAUDE.md (all agents)')
})

test('hashText is SHA-256 hex, and "new" for no file', () => {
  expect(hashText('abc')).toBe(createHash('sha256').update('abc', 'utf8').digest('hex'))
  expect(hashText('')).not.toBe('new')
  expect(hashText(null)).toBe('new')
})

test('readText reads a file and gives null for a missing one', async () => {
  await touch(join(tmp, 'f.md'), 'hi')
  expect(await readText(join(tmp, 'f.md'))).toBe('hi')
  expect(await readText(join(tmp, 'nope.md'))).toBeNull()
  await expect(readText(tmp)).rejects.toThrow() // a folder is an error, not "missing"
})

describe('writeAgentBody', () => {
  const FILE = '---\nname: alpha\ndescription: d\ntools: Read\n---\n\nBody.\n'
  const put = async (name: string, text = FILE): Promise<string> => {
    const p = join(agentsDir, `${name}.md`)
    await touch(p, text)
    return p
  }
  const after = '---\nname: alpha\ndescription: d\ntools: Read\n---\n\nBody.\n\n## Learned from corrections\n\n- Use pnpm.\n'

  test('writes the new text, keeping the file mode', async () => {
    const p = await put('alpha')
    if (!isWindows) await fs.chmod(p, 0o640)
    await writeAgentBody(agentsDir, p, after)
    expect(await fs.readFile(p, 'utf8')).toBe(after)
    if (!isWindows) expect((await fs.stat(p)).mode & 0o777).toBe(0o640)
  })
  test('refuses a file outside the agents dir', async () => {
    const outside = join(tmp, 'alpha.md')
    await touch(outside)
    await expect(writeAgentBody(agentsDir, outside, after)).rejects.toThrow()
    expect(await fs.readFile(outside, 'utf8')).toBe('x')
  })
  test("refuses Zumi Bot's file", async () => {
    const z = FILE.replace('alpha', 'zumi-bot')
    const p = await put('zumi-bot', z)
    await expect(writeAgentBody(agentsDir, p, after.replace('alpha', 'zumi-bot'))).rejects.toThrow()
    expect(await fs.readFile(p, 'utf8')).toBe(z)
    // Under another file name, the name inside still gives it away.
    const q = await put('renamed', z)
    await expect(writeAgentBody(agentsDir, q, after.replace('alpha', 'zumi-bot'))).rejects.toThrow()
  })
  test('refuses a result that fails parseAgent', async () => {
    const p = await put('alpha')
    await expect(writeAgentBody(agentsDir, p, 'Body only, no frontmatter.\n')).rejects.toThrow()
    await expect(writeAgentBody(agentsDir, p, '---\nname: [alpha\n---\n\nBody.\n')).rejects.toThrow()
    expect(await fs.readFile(p, 'utf8')).toBe(FILE)
  })
  test('refuses a changed name', async () => {
    const p = await put('alpha')
    await expect(writeAgentBody(agentsDir, p, after.replace('name: alpha', 'name: beta'))).rejects.toThrow()
    expect(await fs.readFile(p, 'utf8')).toBe(FILE)
  })
  test('refuses any change to the frontmatter', async () => {
    const p = await put('alpha')
    await expect(writeAgentBody(agentsDir, p, after.replace('tools: Read', 'tools: Read, Write'))).rejects.toThrow()
    expect(await fs.readFile(p, 'utf8')).toBe(FILE)
  })
  test('refuses an agent file that does not parse now', async () => {
    const p = await put('alpha', 'no frontmatter\n')
    await expect(writeAgentBody(agentsDir, p, after)).rejects.toThrow()
  })
  test('error messages carry no path or text', async () => {
    const p = await put('alpha')
    const err = await writeAgentBody(agentsDir, p, 'secret rule text').catch((e: Error) => e)
    expect((err as Error).message).not.toContain(agentsDir)
    expect((err as Error).message).not.toContain('secret')
  })
})

describe('writeClaudeMd', () => {
  test('keeps an existing file mode', async () => {
    const p = join(tmp, 'CLAUDE.md')
    await touch(p, 'old')
    if (!isWindows) await fs.chmod(p, 0o640)
    await writeClaudeMd(p, 'new')
    expect(await fs.readFile(p, 'utf8')).toBe('new')
    if (!isWindows) expect((await fs.stat(p)).mode & 0o777).toBe(0o640)
  })
  test('makes no folder when told not to', async () => {
    const p = join(tmp, 'missing', 'CLAUDE.md')
    await expect(writeClaudeMd(p, 'x', false)).rejects.toThrow()
    await expect(fs.stat(join(tmp, 'missing'))).rejects.toThrow()
  })
  test('creates a new file, and the folder above it', async () => {
    const p = join(tmp, 'fresh', '.claude', 'CLAUDE.md')
    await writeClaudeMd(p, 'first')
    expect(await fs.readFile(p, 'utf8')).toBe('first')
  })
})
