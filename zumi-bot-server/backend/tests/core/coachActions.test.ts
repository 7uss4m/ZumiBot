import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { COACH_DISMISS_UNDO_MS, COACH_UNDO_MS, type CoachProposal, type CoachTarget } from '@zumibot/shared/coach'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { CoachActions } from '../../src/core/coach/coachActions'
import { CoachStore } from '../../src/core/coach/coachStore'
import { hashText } from '../../src/core/coach/coachTargets'
import { MemoryStore } from '../../src/core/memory/memoryStore'

const CHANGED = 'The file changed. Review the new diff.'
const SINCE = 'The file changed since. Undo it by hand.'
const LATE = 'Too late to undo.'
const GONE = 'That suggestion is gone.'
const AGENT_FILE = '---\nname: alpha\ndescription: d\ntools: Read\nmemory: user\n---\n\nBody text.\n'
const REPO_FILE = '# Repo\n\nUse tabs.\n'

let tmp: string
let home: string
let claudeDir: string
let agentsDir: string
let repo: string
let agentPath: string
let now: number
let told: number
let trashed: string[]
let store: CoachStore
let memory: MemoryStore
let chatsById: Map<string, ChatMeta>
let agentList: AgentSummary[]
let actions: CoachActions

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-coach-actions-')))
  home = join(tmp, 'home')
  claudeDir = join(home, '.claude')
  agentsDir = join(claudeDir, 'agents')
  repo = join(home, 'work', 'repo')
  await fs.mkdir(agentsDir, { recursive: true })
  await fs.mkdir(join(repo, '.git'), { recursive: true })
  await fs.writeFile(join(repo, 'CLAUDE.md'), REPO_FILE)
  agentPath = join(agentsDir, 'alpha.md')
  await fs.writeFile(agentPath, AGENT_FILE)
  now = 10 * 86_400_000
  told = 0
  trashed = []
  store = new CoachStore(join(tmp, 'coach.json'), () => now)
  memory = new MemoryStore({ root: join(tmp, 'agent-memory'), trash: async (p) => void trashed.push(p), log: () => {} })
  chatsById = new Map([['c1', { id: 'c1', cwd: repo, title: 'Fix login', agentName: 'alpha' } as unknown as ChatMeta]])
  agentList = [summary()]
  actions = new CoachActions({
    store,
    chats: { get: async (id) => chatsById.get(id) ?? null },
    agents: async () => agentList,
    memory,
    agentsDir,
    home,
    claudeDir,
    changed: () => void told++,
    now: () => now
  })
})
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true })
})

const summary = (o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: agentPath,
  name: 'alpha',
  description: 'd',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  memory: 'user',
  ...o
})
const prop = (id: string, o: Partial<CoachProposal> = {}): CoachProposal => ({
  id,
  chatId: 'c1',
  chatTitle: 'Fix login',
  agent: 'alpha',
  quote: 'no, use pnpm',
  rule: 'Use pnpm, never npm.',
  target: 'project',
  scope: join(repo, 'CLAUDE.md'),
  projectPath: join(repo, 'CLAUDE.md'),
  createdAt: now,
  status: 'pending',
  updatedAt: now,
  ...o
})
const seed = (...ps: CoachProposal[]): Promise<unknown> => store.mutate((f) => ({ ...f, proposals: [...f.proposals, ...ps] }))
const stored = async (id: string): Promise<CoachProposal> => (await store.read()).proposals.find((p) => p.id === id)!
const preview = async (id: string, target: CoachTarget) => {
  const e = (await actions.list()).find((x) => x.proposal.id === id)!
  return e.previews.find((p) => p.target === target)!
}
const apply = async (id: string, target: CoachTarget, rule = 'Use pnpm, never npm.'): Promise<void> =>
  actions.apply(id, target, rule, (await preview(id, target)).hash)
const read = (p: string): Promise<string> => fs.readFile(p, 'utf8')

describe('list', () => {
  test('gives a preview per valid target with before text and hash', async () => {
    await seed(prop('p1'))
    const [e] = await actions.list()
    expect(e.proposal.id).toBe('p1')
    expect(e.previews.map((p) => p.target)).toEqual(['agent', 'memory', 'project', 'everyone'])
    const by = Object.fromEntries(e.previews.map((p) => [p.target, p]))
    expect(by.agent).toMatchObject({ label: "@Alpha's instructions", path: agentPath, before: AGENT_FILE, hash: hashText(AGENT_FILE) })
    expect(by.project).toMatchObject({
      label: 'Project CLAUDE.md',
      path: join(repo, 'CLAUDE.md'),
      before: REPO_FILE,
      hash: hashText(REPO_FILE)
    })
    expect(by.everyone).toMatchObject({ path: join(claudeDir, 'CLAUDE.md'), before: null, hash: 'new' })
    expect(by.memory).toMatchObject({ label: "@Alpha's memory", path: memory.dirOf('alpha'), before: null, hash: 'new' })
  })

  test('hides the memory preview while the agent is at its limit', async () => {
    await seed(prop('p1'))
    for (let i = 0; i < 50; i++) {
      await memory.save('alpha', null, { title: `t${i}`, description: 'd', type: 'feedback', body: 'b' }, null, 50)
    }
    agentList = [summary({ memoryLimit: 50 })]
    const [e] = await actions.list()
    expect(e.previews.map((p) => p.target)).not.toContain('memory')
  })

  test('a deleted chat still lists, using projectPath', async () => {
    await seed(prop('p1'))
    chatsById.clear()
    const [e] = await actions.list()
    expect(e.proposal.chatTitle).toBe('Fix login')
    expect(e.previews.find((p) => p.target === 'project')?.path).toBe(join(repo, 'CLAUDE.md'))
  })

  test('a deleted chat with no projectPath has no project preview', async () => {
    await seed(prop('p1', { projectPath: undefined, target: 'agent', scope: 'alpha' }))
    chatsById.clear()
    const [e] = await actions.list()
    expect(e.previews.map((p) => p.target)).toEqual(['agent', 'memory', 'everyone'])
  })

  test('drops a proposal whose agent is gone or whose file does not parse', async () => {
    await seed(prop('p1'), prop('p2', { agent: 'ghost' }))
    expect((await actions.list()).map((e) => e.proposal.id)).toEqual(['p1'])
    agentList = [summary({ error: 'bad' })]
    expect(await actions.list()).toEqual([])
  })

  test('applied proposals stay listed for the undo window, dismissed ones for the short one, both without previews', async () => {
    await seed(
      prop('a', { status: 'applied', decidedAt: now - 1000, applied: { target: 'project', path: 'x', at: now - 1000 } }),
      prop('old', {
        status: 'applied',
        decidedAt: now - COACH_UNDO_MS - 1,
        applied: { target: 'project', path: 'x', at: now - COACH_UNDO_MS - 1 }
      }),
      prop('d', { status: 'dismissed', decidedAt: now - 1000 }),
      prop('oldd', { status: 'dismissed', decidedAt: now - COACH_DISMISS_UNDO_MS - 1 })
    )
    const list = await actions.list()
    expect(list.map((e) => e.proposal.id).sort()).toEqual(['a', 'd'])
    expect(list.every((e) => e.previews.length === 0)).toBe(true)
  })

  test('pending duplicates from two machines collapse to the oldest', async () => {
    await seed(
      prop('late', { createdAt: now - 10, rule: 'use PNPM, never npm' }),
      prop('early', { createdAt: now - 500 }),
      prop('other', { rule: 'Something else.' })
    )
    const ids = (await actions.list()).map((e) => e.proposal.id).sort()
    expect(ids).toEqual(['early', 'other'])
    expect((await stored('late')).status).toBe('dismissed')
    // Stays gone: marked in the file, not only hidden.
    expect((await actions.list()).map((e) => e.proposal.id).sort()).toEqual(['early', 'other'])
  })
})

describe('apply', () => {
  test('to project writes the bullet and records before/after', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project')
    const after = `${REPO_FILE}\n## Learned from corrections\n\n- Use pnpm, never npm.\n`
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(after)
    const p = await stored('p1')
    expect(p).toMatchObject({ status: 'applied', rule: 'Use pnpm, never npm.', decidedAt: now, updatedAt: now })
    expect(p.applied).toEqual({ target: 'project', path: join(repo, 'CLAUDE.md'), before: REPO_FILE, after, at: now })
  })

  test('to agent changes only the body', async () => {
    await seed(prop('p1', { target: 'agent', scope: 'alpha' }))
    await apply('p1', 'agent')
    const text = await read(agentPath)
    expect(text.startsWith('---\nname: alpha\ndescription: d\ntools: Read\nmemory: user\n---\n')).toBe(true)
    expect(text).toContain('Body text.\n\n## Learned from corrections\n\n- Use pnpm, never npm.\n')
    expect((await stored('p1')).applied?.path).toBe(agentPath)
  })

  test('to memory creates a feedback memory and its index line', async () => {
    await seed(prop('p1', { target: 'memory', scope: 'alpha' }))
    await apply('p1', 'memory')
    const dir = memory.dirOf('alpha')
    const file = (await stored('p1')).applied!.path
    expect(file).toMatch(/^feedback_.*\.md$/)
    const text = await read(join(dir, file))
    expect(text).toContain('Use pnpm, never npm.')
    expect(text).toContain('**Why:** you said “no, use pnpm”')
    expect(await read(join(dir, 'MEMORY.md'))).toContain(file)
  })

  test('to everyone writes ~/.claude/CLAUDE.md', async () => {
    await seed(prop('p1', { target: 'everyone', scope: 'everyone' }))
    await apply('p1', 'everyone')
    expect(await read(join(claudeDir, 'CLAUDE.md'))).toBe('## Learned from corrections\n\n- Use pnpm, never npm.\n')
  })

  test('refuses a stale hash and writes nothing', async () => {
    await seed(prop('p1'))
    const hash = (await preview('p1', 'project')).hash
    await fs.appendFile(join(repo, 'CLAUDE.md'), 'Hand edit.\n')
    await expect(actions.apply('p1', 'project', 'Use pnpm, never npm.', hash)).rejects.toThrow(CHANGED)
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(`${REPO_FILE}Hand edit.\n`)
    expect((await stored('p1')).status).toBe('pending')
  })

  test('a second proposal on the same file needs the new hash', async () => {
    await seed(prop('p1'), prop('p2', { rule: 'Run tests first.' }))
    const old = (await preview('p2', 'project')).hash
    await apply('p1', 'project')
    await expect(actions.apply('p2', 'project', 'Run tests first.', old)).rejects.toThrow(CHANGED)
    await actions.apply('p2', 'project', 'Run tests first.', (await preview('p2', 'project')).hash)
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(
      `${REPO_FILE}\n## Learned from corrections\n\n- Use pnpm, never npm.\n- Run tests first.\n`
    )
  })

  test('an edited rule is the text that is written and stored', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project', '  Use pnpm only.  ')
    expect(await read(join(repo, 'CLAUDE.md'))).toContain('- Use pnpm only.\n')
    expect((await stored('p1')).rule).toBe('Use pnpm only.')
  })

  test('refuses a rule with a problem', async () => {
    await seed(prop('p1'))
    const hash = (await preview('p1', 'project')).hash
    await expect(actions.apply('p1', 'project', 'one\ntwo', hash)).rejects.toThrow('The rule must be one line.')
    await expect(actions.apply('p1', 'project', '', hash)).rejects.toThrow('The rule must be 1 to 200 characters.')
    await expect(actions.apply('p1', 'project', '# head', hash)).rejects.toThrow("The rule can't start with #, --- or -.")
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(REPO_FILE)
  })

  test('refuses an unknown id, a decided proposal and a target the agent cannot take', async () => {
    await seed(prop('p1'), prop('d', { status: 'dismissed', decidedAt: now }))
    await expect(actions.apply('nope', 'agent', 'Rule.', 'x')).rejects.toThrow(GONE)
    await expect(actions.apply('d', 'agent', 'Rule.', 'x')).rejects.toThrow(GONE)
    agentList = [summary({ provider: 'codex' })]
    await expect(actions.apply('p1', 'project', 'Rule.', 'x')).rejects.toThrow(GONE)
  })

  test('a failing write says no path', async () => {
    await seed(prop('p1'))
    const hash = (await preview('p1', 'project')).hash
    await fs.rm(join(repo, 'CLAUDE.md'))
    await fs.mkdir(join(repo, 'CLAUDE.md')) // a folder: the read fails with EISDIR, naming the path
    const err = await actions.apply('p1', 'project', 'Use pnpm.', hash).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).not.toContain(repo)
  })
})

describe('dismiss', () => {
  test('marks the proposal dismissed and refuses it twice', async () => {
    await seed(prop('p1'))
    await actions.dismiss('p1')
    expect(await stored('p1')).toMatchObject({ status: 'dismissed', decidedAt: now, updatedAt: now })
    await expect(actions.dismiss('p1')).rejects.toThrow(GONE)
    await expect(actions.dismiss('nope')).rejects.toThrow(GONE)
  })
})

describe('undo', () => {
  test('restores the file and makes the proposal pending again', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project')
    now += 1000
    await actions.undo('p1')
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(REPO_FILE)
    const p = await stored('p1')
    expect(p.status).toBe('pending')
    expect(p.applied).toBeUndefined()
    expect(p.updatedAt).toBe(now)
  })

  test('removes a CLAUDE.md the apply created', async () => {
    await seed(prop('p1', { target: 'everyone', scope: 'everyone' }))
    await apply('p1', 'everyone')
    await actions.undo('p1')
    await expect(fs.stat(join(claudeDir, 'CLAUDE.md'))).rejects.toThrow()
  })

  test('restores an agent file byte for byte', async () => {
    await seed(prop('p1', { target: 'agent', scope: 'alpha' }))
    await apply('p1', 'agent')
    await actions.undo('p1')
    expect(await read(agentPath)).toBe(AGENT_FILE)
  })

  test('after a hand edit says to undo by hand and writes nothing', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project')
    await fs.appendFile(join(repo, 'CLAUDE.md'), 'Hand edit.\n')
    await expect(actions.undo('p1')).rejects.toThrow(SINCE)
    expect(await read(join(repo, 'CLAUDE.md'))).toContain('Hand edit.')
    expect((await stored('p1')).status).toBe('applied')
  })

  test('past 24 h is too late', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project')
    now += COACH_UNDO_MS + 1
    await expect(actions.undo('p1')).rejects.toThrow(LATE)
  })

  test('with before/after already dropped is too late', async () => {
    await seed(prop('p1', { status: 'applied', decidedAt: now, applied: { target: 'project', path: join(repo, 'CLAUDE.md'), at: now } }))
    await expect(actions.undo('p1')).rejects.toThrow(LATE)
  })

  test('of a memory moves the file to the trash and removes its index line', async () => {
    await seed(prop('p1', { target: 'memory', scope: 'alpha' }))
    await apply('p1', 'memory')
    const dir = memory.dirOf('alpha')
    const file = (await stored('p1')).applied!.path
    await actions.undo('p1')
    expect(trashed).toEqual([join(dir, file)])
    expect(await read(join(dir, 'MEMORY.md'))).not.toContain(file)
    expect((await stored('p1')).status).toBe('pending')
  })

  test('of a memory edited since is refused', async () => {
    await seed(prop('p1', { target: 'memory', scope: 'alpha' }))
    await apply('p1', 'memory')
    const file = join(memory.dirOf('alpha'), (await stored('p1')).applied!.path)
    await fs.appendFile(file, '\nMore.\n')
    await expect(actions.undo('p1')).rejects.toThrow(SINCE)
    expect(trashed).toEqual([])
  })

  test('a dismissal can be undone inside its window only', async () => {
    await seed(prop('p1'))
    await actions.dismiss('p1')
    now += 5000
    await actions.undo('p1')
    const p = await stored('p1')
    expect(p.status).toBe('pending')
    expect(p.decidedAt).toBeUndefined()
    await actions.dismiss('p1')
    now += COACH_DISMISS_UNDO_MS + 1
    await expect(actions.undo('p1')).rejects.toThrow(LATE)
  })

  test('refuses an unknown id and a pending proposal', async () => {
    await seed(prop('p1'))
    await expect(actions.undo('nope')).rejects.toThrow(GONE)
    await expect(actions.undo('p1')).rejects.toThrow(GONE)
  })
})

const NOT_RECORDED = 'The change was made but not recorded.'
const FAILED = 'Could not save the change.'
const failWrite = (): void => {
  vi.spyOn(store, 'mutate').mockRejectedValue(new Error(`EACCES: permission denied, open '${tmp}/coach.json'`))
}

describe('a coach.json write that fails', () => {
  afterEach(() => vi.restoreAllMocks())

  test('apply says the change was made but not recorded, and no path', async () => {
    await seed(prop('p1'))
    const hash = (await preview('p1', 'project')).hash
    failWrite()
    const err = (await actions.apply('p1', 'project', 'Use pnpm.', hash).catch((e: Error) => e)) as Error
    expect(err.message).toBe(NOT_RECORDED)
    expect(await read(join(repo, 'CLAUDE.md'))).toContain('- Use pnpm.')
  })

  test('undo says the same after the file was restored', async () => {
    await seed(prop('p1'))
    await apply('p1', 'project')
    failWrite()
    const err = (await actions.undo('p1').catch((e: Error) => e)) as Error
    expect(err.message).toBe(NOT_RECORDED)
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(REPO_FILE)
  })

  test('dismiss and a dismissal undo give one fixed sentence', async () => {
    await seed(prop('p1'), prop('p2', { rule: 'Other.', status: 'dismissed', decidedAt: now }))
    failWrite()
    expect(((await actions.dismiss('p1').catch((e: Error) => e)) as Error).message).toBe(FAILED)
    expect(((await actions.undo('p2').catch((e: Error) => e)) as Error).message).toBe(FAILED)
  })

  test('list still answers, with duplicates left out', async () => {
    await seed(prop('a', { createdAt: now - 5 }), prop('b'))
    failWrite()
    expect((await actions.list()).map((e) => e.proposal.id)).toEqual(['a'])
  })
})

describe('stored paths are not trusted', () => {
  test('a deleted chat whose projectPath folder does not exist offers no project', async () => {
    await seed(prop('p1', { projectPath: join(tmp, 'elsewhere', 'CLAUDE.md') }))
    chatsById.clear()
    const [e] = await actions.list()
    expect(e.previews.map((p) => p.target)).not.toContain('project')
  })

  test('a projectPath not named CLAUDE.md is ignored', async () => {
    await seed(prop('p1', { projectPath: join(repo, 'notes.md') }))
    chatsById.clear()
    const [e] = await actions.list()
    expect(e.previews.map((p) => p.target)).not.toContain('project')
  })

  test('a chat that exists decides the project path, not the stored one', async () => {
    await seed(prop('p1', { projectPath: join(tmp, 'elsewhere', 'CLAUDE.md') }))
    const [e] = await actions.list()
    expect(e.previews.find((p) => p.target === 'project')?.path).toBe(join(repo, 'CLAUDE.md'))
  })

  test('undo with a tampered applied.path refuses and touches nothing', async () => {
    const victim = join(tmp, 'victim.md')
    await fs.writeFile(victim, 'X')
    await seed(
      prop('p1', { status: 'applied', decidedAt: now, applied: { target: 'project', path: victim, before: null, after: 'X', at: now } })
    )
    await expect(actions.undo('p1')).rejects.toThrow(SINCE)
    expect(await read(victim)).toBe('X')
    await fs.writeFile(join(tmp, 'x.md'), 'Y')
    await seed(
      prop('p2', {
        status: 'applied',
        decidedAt: now,
        applied: { target: 'memory', path: '../../x.md', before: null, after: 'Y', at: now }
      })
    )
    await expect(actions.undo('p2')).rejects.toThrow(SINCE)
    expect(await read(join(tmp, 'x.md'))).toBe('Y')
    expect(trashed).toEqual([])
  })

  test('a project write never creates folders', async () => {
    await seed(prop('p1'))
    const hash = (await preview('p1', 'project')).hash
    await fs.rm(repo, { recursive: true })
    await expect(actions.apply('p1', 'project', 'Use pnpm.', hash)).rejects.toThrow()
    await expect(fs.stat(repo)).rejects.toThrow()
  })
})

test('decided entries of a deleted agent are not listed', async () => {
  await seed(
    prop('a', { status: 'applied', decidedAt: now, applied: { target: 'project', path: 'x', before: null, after: '', at: now } }),
    prop('d', { status: 'dismissed', decidedAt: now, rule: 'Other.' })
  )
  expect((await actions.list()).map((e) => e.proposal.id).sort()).toEqual(['a', 'd'])
  agentList = []
  expect(await actions.list()).toEqual([])
  expect((await stored('a')).status).toBe('applied') // kept for dedupe
})

describe('batch applyMany and dismissMany', () => {
  test('applyMany applies multiple proposals to the same file using their shared initial hash', async () => {
    await seed(prop('p1', { rule: 'Use pnpm.' }), prop('p2', { rule: 'Run tests before commit.' }))
    const hash = (await preview('p1', 'project')).hash
    const res = await actions.applyMany([
      { id: 'p1', target: 'project', rule: 'Use pnpm.', hash },
      { id: 'p2', target: 'project', rule: 'Run tests before commit.', hash }
    ])
    expect(res).toEqual({ applied: ['p1', 'p2'], failed: [] })
    const text = await read(join(repo, 'CLAUDE.md'))
    expect(text).toContain('- Use pnpm.')
    expect(text).toContain('- Run tests before commit.')
    // Sequential undo (newest first) cleanly restores the file
    await actions.undo('p2')
    await actions.undo('p1')
    expect(await read(join(repo, 'CLAUDE.md'))).toBe(REPO_FILE)
  })

  test('applyMany continues after a failing item and reports partial results', async () => {
    await seed(prop('p1', { rule: 'Use pnpm.' }), prop('p2', { rule: 'Stay concise.' }))
    const hash = (await preview('p1', 'project')).hash
    const res = await actions.applyMany([
      { id: 'p1', target: 'project', rule: '# invalid heading', hash },
      { id: 'p2', target: 'project', rule: 'Stay concise.', hash }
    ])
    expect(res.applied).toEqual(['p2'])
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0].id).toBe('p1')
    expect(await read(join(repo, 'CLAUDE.md'))).toContain('- Stay concise.')
  })

  test('dismissMany dismisses all pending ids in one write and keeps Undo working', async () => {
    await seed(prop('p1'), prop('p2', { rule: 'Other.' }), prop('p3', { rule: 'Done.', status: 'dismissed', decidedAt: now - 10 }))
    const res = await actions.dismissMany(['p1', 'p2', 'p3', 'missing'])
    expect(res).toEqual({ dismissed: 2 })
    expect((await stored('p1')).status).toBe('dismissed')
    expect((await stored('p2')).status).toBe('dismissed')
    await actions.undo('p1')
    expect((await stored('p1')).status).toBe('pending')
  })

  test('applyMany handles memory targets alongside file targets', async () => {
    await seed(prop('p1', { rule: 'Use pnpm.' }), prop('p2', { rule: 'Team deploys on Tuesdays.', target: 'memory' }))
    const fileHash = (await preview('p1', 'project')).hash
    const memHash = (await preview('p2', 'memory')).hash
    const res = await actions.applyMany([
      { id: 'p1', target: 'project', rule: 'Use pnpm.', hash: fileHash },
      { id: 'p2', target: 'memory', rule: 'Team deploys on Tuesdays.', hash: memHash }
    ])
    expect(res).toEqual({ applied: ['p1', 'p2'], failed: [] })
    expect(await read(join(repo, 'CLAUDE.md'))).toContain('- Use pnpm.')
    expect((await stored('p2')).applied?.target).toBe('memory')
  })

  test('applyMany refuses the second item if another process edits the target file mid-batch', async () => {
    await seed(prop('p1', { rule: 'Use pnpm.' }), prop('p2', { rule: 'Run tests.' }))
    const hash = (await preview('p1', 'project')).hash
    const origMutate = store.mutate.bind(store)
    let tampered = false
    vi.spyOn(store, 'mutate').mockImplementation(async (fn) => {
      const out = await origMutate(fn)
      if (!tampered) {
        tampered = true
        await fs.appendFile(join(repo, 'CLAUDE.md'), '\nExternal edit.\n')
      }
      return out
    })
    try {
      const res = await actions.applyMany([
        { id: 'p1', target: 'project', rule: 'Use pnpm.', hash },
        { id: 'p2', target: 'project', rule: 'Run tests.', hash }
      ])
      expect(res.applied).toEqual(['p1'])
      expect(res.failed).toEqual([{ id: 'p2', error: CHANGED }])
      expect(await read(join(repo, 'CLAUDE.md'))).toContain('External edit.')
      expect(await read(join(repo, 'CLAUDE.md'))).not.toContain('- Run tests.')
    } finally {
      vi.restoreAllMocks()
    }
  })
})
