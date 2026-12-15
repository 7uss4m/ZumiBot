import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import YAML from 'yaml'
import { EXPORT_TEXT, PACK_TEXT, assemblePack, packFileName, type ExportRequest } from '@zumibot/shared/agentPack'
import { parseAgent, split } from '@zumibot/shared/frontmatter'
import type { Routine } from '@zumibot/shared/routines'
import type { Step, Workflow } from '@zumibot/shared/workflows'
import { AgentStore } from '../../src/core/agents/agentStore'
import { PackError, readZip } from '../../src/core/packs/zipFormat'
import { UnknownAgentError, buildPack, exportPlan, type PackSources } from '../../src/core/packs/exportPack'
import { PackService } from '../../src/core/packs/packService'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { ChatStore } from '../../src/core/store/chatStore'
import { VaultStore } from '../../src/core/vault/vaultStore'
import { WorkflowStore } from '../../src/core/workflows/workflowStore'
import { newKey, writeKey } from '../../src/core/vault/vaultCrypto'
import { isWindows, symlinksWork } from '../support/platform'

const HOME = '/home/alice'
const agentText = (name: string, extra = '') => `---\nname: ${name}\ndescription: ${name} helps\n${extra}---\nBody of ${name}.\n`

let dir: string
let agentsDir: string
let skillsRoot: string
let dataDir: string
let agents: AgentStore
let workflows: WorkflowStore
let routines: RoutineStore
let chats: ChatStore
let vault: VaultStore
let src: PackSources

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-packexport-'))
  agentsDir = join(dir, 'agents')
  skillsRoot = join(dir, 'skills')
  dataDir = join(dir, 'data')
  await fs.mkdir(agentsDir, { recursive: true })
  await fs.mkdir(skillsRoot, { recursive: true })
  await fs.mkdir(dataDir, { recursive: true })
  agents = new AgentStore(agentsDir, async () => {})
  workflows = new WorkflowStore(dataDir)
  routines = new RoutineStore(dataDir)
  chats = new ChatStore(dataDir)
  vault = new VaultStore({ dataDir, keyFile: join(dir, 'conf', 'vault.key') })
  await vault.load()
  src = {
    agents,
    workflows,
    routines,
    chats,
    vault,
    skillsRoot,
    home: HOME,
    user: 'alice',
    version: '9.8.7',
    now: () => Date.UTC(2026, 10, 28, 10)
  }
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const putAgent = (name: string, extra = '', sub = '') =>
  fs.mkdir(join(agentsDir, sub), { recursive: true }).then(() => fs.writeFile(join(agentsDir, sub, `${name}.md`), agentText(name, extra)))

const base = { x: 0, y: 0, name: 'S', handle: 's' }
const trigger: Step = { ...base, id: 't', handle: 't', kind: 'trigger' }
const agentStep = (agent: string, id = 's1', cwd = '/home/alice/src/repo'): Step => ({
  ...base,
  id,
  kind: 'agent',
  agent,
  prompt: 'Do it',
  cwd
})
const flow = (id: string, steps: Step[], over: Partial<Workflow> = {}): Workflow => ({
  id,
  name: `Flow ${id}`,
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [trigger, ...steps],
  edges: [],
  nextRunAt: null,
  createdAt: 1,
  updatedAt: 1,
  ...over
})
const putFlow = (w: Workflow) => workflows.put(w)
const routine = (id: string, agent: string, over: Partial<Routine> = {}): Routine => ({
  id,
  name: `Routine ${id}`,
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  target: { kind: 'new-chat', agent, cwd: '/home/alice/src/repo' },
  prompt: 'Go',
  nextRunAt: null,
  createdAt: 1,
  updatedAt: 1,
  ...over
})

const req = (over: Partial<ExportRequest> = {}): ExportRequest => ({
  agent: 'reviewer',
  name: 'dev-team',
  description: 'A team',
  skills: [],
  workflows: [],
  routines: [],
  omitKeys: [],
  ...over
})

const putSkill = async (folder: string, files: Record<string, string>, name = folder, desc = `${name} skill`) => {
  await fs.mkdir(join(skillsRoot, folder), { recursive: true })
  await fs.writeFile(join(skillsRoot, folder, 'SKILL.md'), `---\nname: ${name}\ndescription: ${desc}\n---\nBody\n`)
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(join(skillsRoot, folder, rel, '..'), { recursive: true })
    await fs.writeFile(join(skillsRoot, folder, rel), text)
  }
}

const text = (files: { name: string; data: Buffer }[], name: string) => files.find((f) => f.name === name)?.data.toString('utf8') ?? ''
const names = (files: { name: string }[]) => files.map((f) => f.name)

describe('exportPlan', () => {
  it('lists skills, workflows and routines naming the agent, with what each adds', async () => {
    await putAgent('reviewer')
    await putAgent('coder')
    await putAgent('tester')
    await putSkill('pr-review', { 'scripts/check.sh': 'echo' }, 'pr-review', 'Reviews PRs')
    await putFlow(
      flow('w1', [agentStep('reviewer'), agentStep('coder', 's2'), { ...base, id: 's3', kind: 'workflow', workflow: 'w2', input: '' }])
    )
    await putFlow(flow('w2', [agentStep('tester')], { name: 'Notify team' }))
    await putFlow(flow('w3', [agentStep('coder')]))
    await routines.put(routine('r1', 'reviewer'))
    await routines.put(routine('r2', 'coder'))
    await routines.put(routine('r3', 'reviewer', { target: { kind: 'new-group', members: ['reviewer', 'tester'], role: '', cwd: '' } }))

    const plan = await exportPlan(src, 'reviewer')
    expect(plan.agent).toBe('reviewer')
    expect(plan.skills).toEqual([{ name: 'pr-review', description: 'Reviews PRs', blocked: null }])
    expect(plan.workflows).toEqual([
      { id: 'w1', name: 'Flow w1', adds: { agents: ['coder', 'tester'], workflows: ['Notify team'] }, blocked: null }
    ])
    expect(plan.routines).toEqual([
      { id: 'r1', name: 'Routine r1', adds: { agents: [] }, blocked: null },
      { id: 'r3', name: 'Routine r3', adds: { agents: ['tester'] }, blocked: null }
    ])
  })

  it('blocks a workflow naming zumi-bot, one naming an agent that fails to load (by name), and a routine naming zumi-bot', async () => {
    await putAgent('reviewer')
    await fs.writeFile(join(agentsDir, 'broken.md'), 'hello')
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('zumi-bot', 's2')]))
    await putFlow(flow('w2', [agentStep('reviewer'), agentStep('broken', 's2')]))
    await putFlow(flow('w3', [agentStep('reviewer'), agentStep('nobody', 's2')]))
    await routines.put(routine('r1', 'reviewer', { target: { kind: 'new-group', members: ['reviewer', 'zumi-bot'], role: '', cwd: '' } }))
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.workflows.map((w) => [w.id, w.blocked])).toEqual([
      ['w1', EXPORT_TEXT.zumiBot],
      ['w2', EXPORT_TEXT.agentBroken('broken')],
      ['w3', EXPORT_TEXT.agentBroken('nobody')]
    ])
    expect(plan.workflows[0]!.adds).toEqual({ agents: [], workflows: [] })
    expect(plan.routines.map((r) => r.blocked)).toEqual([EXPORT_TEXT.zumiBot])
  })

  it('blocks a workflow whose sub-workflow names zumi-bot, and one whose room or child is gone', async () => {
    await putAgent('reviewer')
    await putFlow(flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'workflow', workflow: 'w2', input: '' }]))
    await putFlow(flow('w2', [agentStep('zumi-bot')]))
    await putFlow(flow('w3', [agentStep('reviewer'), { ...base, id: 's2', kind: 'room', room: 'no-such-room', prompt: 'x' }]))
    await putFlow(flow('w4', [agentStep('reviewer'), { ...base, id: 's2', kind: 'workflow', workflow: 'missing', input: '' }]))
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.workflows.map((w) => [w.id, w.blocked])).toEqual([
      ['w1', EXPORT_TEXT.zumiBot],
      ['w3', PACK_TEXT.roomGone],
      ['w4', PACK_TEXT.workflowGone]
    ])
  })

  it.skipIf(!symlinksWork)('blocks a skill that is a symlink, an unusable skill name, and a skill with too many files', async () => {
    await putAgent('reviewer')
    await fs.mkdir(join(dir, 'elsewhere'))
    await fs.writeFile(join(dir, 'elsewhere', 'SKILL.md'), '---\nname: linked\ndescription: d\n---\n')
    await fs.symlink(join(dir, 'elsewhere'), join(skillsRoot, 'linked'), 'dir')
    await putSkill('Fancy', {}, 'Fancy Name')
    await putSkill('lots', Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`f${i}.txt`, 'x'])))
    await putSkill('fine', {})
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.skills.map((s) => [s.name, s.blocked])).toEqual([
      ['Fancy Name', EXPORT_TEXT.skillName],
      ['fine', null],
      ['linked', EXPORT_TEXT.skillLink],
      ['lots', EXPORT_TEXT.skillFiles]
    ])
  })

  it('keys list references, agui.authKey, acp.authEnv and granted env names', async () => {
    await putAgent(
      'reviewer',
      'mcpServers:\n  gh:\n    command: npx\n    env:\n      GITHUB_TOKEN: "Bearer ${vault:GITHUB_TOKEN}"\n' +
        'agui:\n  endpoint: https://example.com/agent\n  authKey: REMOTE_KEY\n'
    )
    await vault.save({ kind: 'apiKey', name: 'Granted', agents: ['reviewer'], env: 'EXTRA_KEY', value: 'sk-extra-123456', description: '' })
    await vault.save({ kind: 'apiKey', name: 'Other', agents: ['coder'], env: 'NOT_MINE', value: 'sk-other-123456', description: '' })
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.keys).toEqual([
      { env: 'GITHUB_TOKEN', source: 'ref' },
      { env: 'REMOTE_KEY', source: 'ref' },
      { env: 'EXTRA_KEY', source: 'grant' }
    ])
  })

  it('refuses an unknown agent and Zumi Bot', async () => {
    await expect(exportPlan(src, 'ghost')).rejects.toBeInstanceOf(UnknownAgentError)
    await expect(exportPlan(src, 'zumi-bot')).rejects.toThrow(EXPORT_TEXT.zumiBot)
  })

  it('reads an agent from a nested agents subfolder', async () => {
    await putAgent('reviewer', '', 'team')
    await putAgent('coder', '', 'team')
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('coder', 's2')]))
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.workflows[0]!.adds.agents).toEqual(['coder'])
    const { pack } = await buildPack(src, req({ workflows: ['w1'] }))
    expect([...pack.agents.keys()]).toEqual(['reviewer', 'coder'])
  })
})

describe('buildPack closure', () => {
  it('follows sub-workflows transitively and terminates on a cycle', async () => {
    await putAgent('reviewer')
    await putAgent('a1')
    await putAgent('a2')
    await putAgent('a3')
    const call = (id: string, to: string): Step => ({ ...base, id, kind: 'workflow', workflow: to, input: '' })
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('a1', 's2'), call('c1', 'w2')]))
    await putFlow(flow('w2', [agentStep('a2'), call('c1', 'w3')]))
    await putFlow(flow('w3', [agentStep('a3'), call('c1', 'w1')])) // back to the start
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.workflows[0]).toMatchObject({
      id: 'w1',
      blocked: null,
      adds: { agents: ['a1', 'a2', 'a3'], workflows: ['Flow w2', 'Flow w3'] }
    })
    const { pack, files } = await buildPack(src, req({ workflows: ['w1'] }))
    expect(pack.manifest.workflows.map((w) => w.id)).toEqual(['wf1', 'wf2', 'wf3'])
    expect(pack.manifest.agents.map((a) => a.name)).toEqual(['reviewer', 'a1', 'a2', 'a3'])
    // The sub-workflow steps point at the children's pack ids.
    const wf1 = pack.workflows.get('wf1')!
    expect(wf1.steps.find((s) => s.kind === 'workflow')).toMatchObject({ workflow: 'wf2' })
    expect(pack.workflows.get('wf3')!.steps.find((s) => s.kind === 'workflow')).toMatchObject({ workflow: 'wf1' })
    expect(names(files)[0]).toBe('manifest.json')
  })

  it('counts the members of a template-room step: a workflow whose only agent use is a template room pulls them in', async () => {
    await putAgent('reviewer')
    await putAgent('coder')
    await putAgent('tester')
    const room = await chats.createGroup(['reviewer', 'coder', 'tester'], '/home/alice/src/team', 'Review together')
    await putFlow(flow('w1', [{ ...base, id: 's1', kind: 'room', room: room.id, prompt: 'Go' }]))
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.workflows).toEqual([{ id: 'w1', name: 'Flow w1', adds: { agents: ['coder', 'tester'], workflows: [] }, blocked: null }])
    const { pack } = await buildPack(src, req({ workflows: ['w1'] }))
    expect(pack.manifest.agents.map((a) => a.name)).toEqual(['reviewer', 'coder', 'tester'])
    const step = pack.workflows.get('wf1')!.steps.find((s) => s.kind === 'room')
    expect(step).toMatchObject({ room: '', members: ['reviewer', 'coder', 'tester'], role: 'Review together', cwd: '{{pack:folder:f1}}' })
    expect(pack.manifest.folders).toEqual([{ id: 'f1', hint: 'team' }])
  })

  it('refuses a request for a blocked item with its reason, and for one the plan does not offer', async () => {
    await putAgent('reviewer')
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('zumi-bot', 's2')]))
    await putFlow(flow('w2', [agentStep('other')]))
    await expect(buildPack(src, req({ workflows: ['w1'] }))).rejects.toThrow(EXPORT_TEXT.zumiBot)
    await expect(buildPack(src, req({ workflows: ['w2'] }))).rejects.toThrow(EXPORT_TEXT.notOffered)
    await expect(buildPack(src, req({ routines: ['nope'] }))).rejects.toThrow(EXPORT_TEXT.notOffered)
    await expect(buildPack(src, req({ skills: ['nope'] }))).rejects.toThrow(EXPORT_TEXT.notOffered)
    await expect(buildPack(src, req({ agent: 'ghost' }))).rejects.toBeInstanceOf(UnknownAgentError)
    await expect(buildPack(src, req({ agent: 'zumi-bot' }))).rejects.toThrow(EXPORT_TEXT.zumiBot)
  })

  it('refuses when the main agent file cannot be scrubbed safely, naming it', async () => {
    await putAgent('reviewer', 'mcpServers: not-a-map\n')
    await expect(buildPack(src, req())).rejects.toThrow(PACK_TEXT.agentShape('reviewer'))
  })
})

describe('buildPack content', () => {
  it('has blanked plain env values, kept vault refs, and no full home path in folder fields', async () => {
    await putAgent(
      'reviewer',
      'mcpServers:\n  gh:\n    command: npx\n    args: ["@mcp/github"]\n    env:\n      GITHUB_TOKEN: "Bearer ${vault:GITHUB_TOKEN}"\n      PLAIN: hunter2hunter2\n    headers:\n      X-Api: abc\n'
    )
    await putFlow(
      flow(
        'w1',
        [
          agentStep('reviewer', 's1', '/home/alice/src/my-repo'),
          {
            ...base,
            id: 'h1',
            kind: 'http',
            method: 'POST',
            url: 'https://example.com',
            headers: [
              { name: 'Authorization', value: 'Bearer abcdef' },
              { name: 'X-Trace', value: 'keep' }
            ],
            bodyType: 'json'
          }
        ],
        { trigger: { kind: 'file', path: '/home/alice/watched', pattern: '*.md', changes: ['added'], filters: [] } }
      )
    )
    await routines.put(routine('r1', 'reviewer', { target: { kind: 'new-chat', agent: 'reviewer', cwd: '/home/alice' } }))
    const { pack, files, homeHits } = await buildPack(src, req({ workflows: ['w1'], routines: ['r1'] }))

    const agentFile = text(files, 'agents/reviewer.md')
    expect(agentFile).toContain('${vault:GITHUB_TOKEN}')
    expect(agentFile).not.toContain('hunter2hunter2')
    expect(agentFile).not.toContain('abc')
    const wfJson = text(files, 'workflows/wf1.json')
    expect(wfJson).not.toContain('/home/alice')
    expect(wfJson).not.toContain('Bearer abcdef')
    expect(wfJson).toContain('keep')
    expect(text(files, 'routines/rt1.json')).not.toContain('/home/alice')
    expect(pack.manifest.folders.map((f) => f.hint)).toEqual(['my-repo', 'watched', 'home'])
    expect(JSON.stringify(pack.manifest)).not.toContain('alice')
    expect(homeHits).toEqual([])
  })

  it('writes the manifest: version, time, main first, keys, and the files it lists', async () => {
    await putAgent('reviewer', 'mcpServers:\n  gh:\n    command: npx\n    env:\n      GITHUB_TOKEN: "${vault:GITHUB_TOKEN}"\n')
    await putAgent('coder')
    await putFlow(flow('w1', [agentStep('coder'), agentStep('reviewer', 's2')]))
    await routines.put(routine('r1', 'coder', { target: { kind: 'new-group', members: ['coder', 'reviewer'], role: '', cwd: '' } }))
    const { pack, files } = await buildPack(src, req({ description: 'Hi', workflows: ['w1'], routines: ['r1'] }))
    expect(pack.manifest).toMatchObject({
      name: 'dev-team',
      description: 'Hi',
      createdWith: '9.8.7',
      createdAt: '2026-11-28T10:00:00.000Z',
      main: 'reviewer',
      keys: [{ env: 'GITHUB_TOKEN', agents: ['reviewer'] }]
    })
    expect(pack.manifest.agents.map((a) => a.name)).toEqual(['reviewer', 'coder'])
    expect(names(files)).toEqual(['manifest.json', 'agents/reviewer.md', 'agents/coder.md', 'workflows/wf1.json', 'routines/rt1.json'])
  })

  it('reads a skill with its files, the executable ones marked, symlinked files left out', async () => {
    await putAgent('reviewer')
    await putSkill('pr-review', { 'scripts/check.sh': '#!/bin/sh\necho ok\n', 'notes.txt': 'n' })
    if (!isWindows) await fs.chmod(join(skillsRoot, 'pr-review', 'scripts', 'check.sh'), 0o750)
    if (symlinksWork) await fs.symlink(join(dir, 'agents'), join(skillsRoot, 'pr-review', 'link'), 'dir')
    const { pack, files } = await buildPack(src, req({ skills: ['pr-review'] }))
    const skill = pack.manifest.skills[0]!
    expect(skill).toMatchObject({ name: 'pr-review', dir: 'skills/pr-review' })
    expect([...skill.files].sort()).toEqual(['SKILL.md', 'notes.txt', 'scripts/check.sh'])
    if (!isWindows) expect(skill.exec).toEqual(['scripts/check.sh'])
    expect(text(files, 'skills/pr-review/scripts/check.sh')).toContain('echo ok')
    expect(files.find((f) => f.name === 'skills/pr-review/scripts/check.sh')?.exec).toBe(!isWindows)
    expect(files.find((f) => f.name === 'skills/pr-review/notes.txt')?.exec).toBeFalsy()
  })

  it('keys: references, authKey, authEnv and granted names, minus omitKeys that only a grant needs', async () => {
    await putAgent(
      'reviewer',
      'mcpServers:\n  gh:\n    command: npx\n    env:\n      GITHUB_TOKEN: "Bearer ${vault:GITHUB_TOKEN}"\n' +
        'acp:\n  command: tool\n  args: []\n  authEnv: [ACP_KEY]\n'
    )
    await vault.save({ kind: 'apiKey', name: 'g1', agents: ['reviewer'], env: 'GITHUB_TOKEN', value: 'ghp-token-123456', description: '' })
    await vault.save({ kind: 'apiKey', name: 'g2', agents: ['reviewer'], env: 'EXTRA_KEY', value: 'sk-extra-123456', description: '' })
    await vault.save({ kind: 'apiKey', name: 'g3', agents: ['reviewer'], env: 'LEFT_OUT', value: 'sk-left-123456', description: '' })
    const all = await buildPack(src, req())
    expect(all.pack.manifest.keys).toEqual([
      { env: 'GITHUB_TOKEN', agents: ['reviewer'] },
      { env: 'ACP_KEY', agents: ['reviewer'] },
      { env: 'EXTRA_KEY', agents: ['reviewer'] },
      { env: 'LEFT_OUT', agents: ['reviewer'] }
    ])
    // GITHUB_TOKEN is referenced by the file, so leaving it out does nothing.
    const some = await buildPack(src, req({ omitKeys: ['LEFT_OUT', 'GITHUB_TOKEN'] }))
    expect(some.pack.manifest.keys.map((k) => k.env)).toEqual(['GITHUB_TOKEN', 'ACP_KEY', 'EXTRA_KEY'])
  })

  it('keys lists every name of every agent in the pack, left-out ones too, with who asks and why', async () => {
    await putAgent('reviewer', 'mcpServers:\n  gh:\n    command: npx\n    env:\n      T: "${vault:GITHUB_TOKEN}"\n')
    await putAgent('coder')
    await vault.save({ kind: 'apiKey', name: 'g1', agents: ['coder'], env: 'CODER_KEY', value: 'sk-coder-123456', description: '' })
    await vault.save({
      kind: 'apiKey',
      name: 'g2',
      agents: ['reviewer', 'coder'],
      env: 'SHARED_KEY',
      value: 'sk-shared-123456',
      description: ''
    })
    await vault.save({ kind: 'apiKey', name: 'g3', agents: ['coder'], env: 'GITHUB_TOKEN', value: 'ghp-token-123456', description: '' })
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('coder', 's2')]))
    const full = await buildPack(src, req({ workflows: ['w1'] }))
    expect(full.keys).toEqual([
      { env: 'GITHUB_TOKEN', agents: ['reviewer', 'coder'], source: 'ref' },
      { env: 'SHARED_KEY', agents: ['reviewer', 'coder'], source: 'grant' },
      { env: 'CODER_KEY', agents: ['coder'], source: 'grant' }
    ])
    // Leaving a name out removes it from the pack, not from what the dialog offers, so it can be ticked back.
    const some = await buildPack(src, req({ workflows: ['w1'], omitKeys: ['CODER_KEY', 'GITHUB_TOKEN'] }))
    expect(some.pack.manifest.keys.map((k) => k.env)).toEqual(['GITHUB_TOKEN', 'SHARED_KEY'])
    expect(some.keys).toEqual(full.keys)
    expect((await new PackService(src).exportPreview(req({ workflows: ['w1'] }))).keys).toEqual(full.keys)
  })

  it('reports homeHits for a hook command holding /home/<user>', async () => {
    await putAgent(
      'reviewer',
      'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: /home/alice/bin/lint.sh\n'
    )
    await putAgent('clean')
    await putSkill('pr-review', { 'scripts/check.sh': 'cd /home/alice/work\n' })
    await putFlow(
      flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'agent', agent: 'clean', prompt: 'see /home/alice/x', cwd: '' }], {
        name: 'Review PR'
      })
    )
    const { homeHits } = await buildPack(src, req({ skills: ['pr-review'], workflows: ['w1'] }))
    expect(homeHits).toEqual(['agent reviewer', 'skill pr-review · scripts/check.sh', 'workflow Review PR'])
  })

  it('a chat title of 300 characters with a control character still exports a pack assemblePack accepts', async () => {
    await putAgent('reviewer')
    const chat = await chats.create('reviewer', '/home/alice/src/x', { title: `${'T'.repeat(150)}\u0007${'U'.repeat(150)}` })
    await putFlow(flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'chat', chat: chat.id, prompt: 'hi' }]))
    await routines.put(routine('r1', 'reviewer', { target: { kind: 'chat', chatId: chat.id }, command: { agent: 'reviewer', name: 'go' } }))
    const svc = new PackService(src)
    const { data } = await svc.exportZip(req({ workflows: ['w1'], routines: ['r1'] }))
    const pack = assemblePack(readZip(data))
    if ('error' in pack) throw new Error(pack.error)
    const label = pack.manifest.chats[0]!.label
    expect(label.length).toBeLessThanOrEqual(200)
    // eslint-disable-next-line no-control-regex
    expect(label).not.toMatch(/[\u0000-\u001f]/)
    expect(label.startsWith('TTTT')).toBe(true)
  })

  it('a folder named with a control character gets a clean hint', async () => {
    await putAgent('reviewer')
    await putFlow(flow('w1', [agentStep('reviewer', 's1', '/home/alice/src/odd\u0007name')]))
    const { pack } = await buildPack(src, req({ workflows: ['w1'] }))
    expect(pack.manifest.folders).toEqual([{ id: 'f1', hint: 'oddname' }])
  })

  it('blocks a skill with a file name the importer refuses (C1 controls, bidi marks, separators), with a fixed reason', async () => {
    await putAgent('reviewer')
    const odd = ['a\u0085b.md', 'a\u200fb.md', 'a\u2028b.md', 'a\u202eb.md', 'a\u2066b.md']
    for (const [i, rel] of odd.entries()) await putSkill(`odd-${i}`, { [rel]: 'x' })
    await putSkill('fine', { 'notes.md': 'x' })
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.skills.map((s) => [s.name, s.blocked])).toEqual([
      ['fine', null],
      ...odd.map((_, i) => [`odd-${i}`, EXPORT_TEXT.skillFiles])
    ])
    await expect(buildPack(src, req({ skills: ['odd-0'] }))).rejects.toThrow(EXPORT_TEXT.skillFiles)
  })

  it.skipIf(process.platform === 'darwin' || isWindows)('blocks a skill with two files that differ only in letter case', async () => {
    await putAgent('reviewer')
    await putSkill('cased', { 'Notes.md': 'a', 'notes.md': 'b' })
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.skills.find((s) => s.name === 'cased')?.blocked).toBe(EXPORT_TEXT.skillFiles)
  })

  it('refuses an item over the size limits', async () => {
    await putAgent('reviewer')
    await putSkill('big', { 'blob.bin': 'x'.repeat(10_485_761) })
    const plan = await exportPlan(src, 'reviewer')
    expect(plan.skills[0]).toMatchObject({ name: 'big', blocked: EXPORT_TEXT.skillBig })
    await expect(buildPack(src, req({ skills: ['big'] }))).rejects.toThrow(EXPORT_TEXT.skillBig)
  })
})

describe('secret belt', () => {
  it('refuses when a Vault API key value appears in an agent file, naming the file only', async () => {
    await putAgent(
      'reviewer',
      'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: curl -H sk-live-abcdef123456 x\n'
    )
    await vault.save({ kind: 'apiKey', name: 'K', agents: ['reviewer'], env: 'SOME_KEY', value: 'sk-live-abcdef123456', description: '' })
    const err = await buildPack(src, req()).then(
      () => null,
      (e: unknown) => e
    )
    expect(err).toBeInstanceOf(PackError)
    expect((err as Error).message).toBe(PACK_TEXT.secretInFile('agents/reviewer.md'))
    expect((err as Error).message).not.toContain('sk-live')
  })

  it('also checks skill files, workflows and the manifest, and a login password of 6 or more characters', async () => {
    await putAgent('reviewer')
    await vault.save({ kind: 'login', name: 'Site', agents: [], sites: ['example.com'], username: 'u', password: 'p4ssw0rd-long' })
    await putSkill('pr-review', { 'scripts/check.sh': 'echo p4ssw0rd-long' })
    await expect(buildPack(src, req({ skills: ['pr-review'] }))).rejects.toThrow(
      PACK_TEXT.secretInFile('skills/pr-review/scripts/check.sh')
    )
    await fs.rm(join(skillsRoot, 'pr-review'), { recursive: true })
    await putFlow(flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'notify', title: 'say "p4ssw0rd-long"' }]))
    await expect(buildPack(src, req({ workflows: ['w1'] }))).rejects.toThrow(PACK_TEXT.secretInFile('workflows/wf1.json'))
    await fs.rm(join(dataDir, 'workflows.json'))
    await expect(buildPack(src, req({ description: 'uses p4ssw0rd-long' }))).rejects.toThrow(PACK_TEXT.secretInFile('manifest.json'))
  })

  it('finds a secret that JSON writes escaped', async () => {
    await putAgent('reviewer')
    await vault.save({ kind: 'apiKey', name: 'K', agents: [], env: 'SOME_KEY', value: 'sk-"quoted"-123456', description: '' })
    await putFlow(flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'notify', title: 'sk-"quoted"-123456' }]))
    await expect(buildPack(src, req({ workflows: ['w1'] }))).rejects.toThrow(PACK_TEXT.secretInFile('workflows/wf1.json'))
  })

  it('finds a card number written plain, with spaces or with dashes', async () => {
    await putAgent('reviewer')
    await vault.save({ kind: 'card', name: 'Visa', agents: [], holder: 'A', number: '4242 4242 4242 4242', expiry: '12/30', cvc: '123' })
    for (const written of ['4242424242424242', '4242 4242 4242 4242', '4242-4242-4242-4242']) {
      await putFlow(flow('w1', [agentStep('reviewer'), { ...base, id: 's2', kind: 'notify', title: `card ${written}` }]))
      await expect(buildPack(src, req({ workflows: ['w1'] })), written).rejects.toThrow(PACK_TEXT.secretInFile('workflows/wf1.json'))
    }
  })

  it('ignores an API key value shorter than 6 characters, as for a login password (it would match any file)', async () => {
    await putAgent('reviewer')
    // The Vault form refuses such a value, but secrets() hands over whatever is stored (an older or edited vault.json).
    const withValue = (value: string): PackSources => ({
      ...src,
      vault: Object.assign(Object.create(vault) as VaultStore, { secrets: () => ({ values: [value], cards: [] }) })
    })
    await expect(buildPack(withValue('ab'), req())).resolves.toBeTruthy()
    await expect(buildPack(withValue('Body'), req())).resolves.toBeTruthy()
    await expect(buildPack(withValue('Body o'), req())).rejects.toThrow(PACK_TEXT.secretInFile('agents/reviewer.md'))
  })

  it('ignores a stored value that is one plain word under 12 letters (it is ordinary text, not a leak)', async () => {
    await putAgent('reviewer', 'model: Workspace\n')
    await vault.save({ kind: 'login', name: 'E2e', agents: [], sites: ['example.com'], username: 'u', password: 'Workspace' })
    await expect(buildPack(src, req())).resolves.toBeTruthy()
    // A word with a digit, a symbol, a space, or 12 letters or more is still a secret.
    for (const password of ['Workspace1', 'Work-space', 'Work space', 'Workspaceabc']) {
      await vault.save({ kind: 'login', name: 'E2e', agents: [], sites: ['example.com'], username: 'u', password })
      await putAgent('reviewer', `model: "${password}"\n`)
      await expect(buildPack(src, req()), password).rejects.toThrow(PACK_TEXT.secretInFile('agents/reviewer.md'))
    }
  })

  it('lets a pack through when the Vault holds nothing that matches', async () => {
    await putAgent('reviewer')
    await vault.save({ kind: 'apiKey', name: 'K', agents: [], env: 'SOME_KEY', value: 'sk-unrelated-123456', description: '' })
    await expect(buildPack(src, req())).resolves.toBeTruthy()
  })
})

describe('PackService', () => {
  it('exportZip writes a zip that readZip and assemblePack read back, named after the pack', async () => {
    await putAgent('reviewer')
    await putAgent('coder')
    await putSkill('pr-review', { 'scripts/check.sh': 'echo ok' })
    await putFlow(flow('w1', [agentStep('reviewer'), agentStep('coder', 's2')]))
    const svc = new PackService(src)
    const { fileName, data } = await svc.exportZip(req({ name: 'dev-team', skills: ['pr-review'], workflows: ['w1'] }))
    expect(fileName).toBe(packFileName('dev-team'))
    const pack = assemblePack(readZip(data))
    if ('error' in pack) throw new Error(pack.error)
    expect(pack.manifest.main).toBe('reviewer')
    expect([...pack.agents.keys()]).toEqual(['reviewer', 'coder'])
    expect(pack.skills.get('pr-review')!.get('scripts/check.sh')!.toString()).toBe('echo ok')
    expect(pack.workflows.size).toBe(1)
    // The agent file is still an agent file.
    const parsed = parseAgent(pack.agents.get('coder')!)
    expect(parsed.ok && parsed.fields.name).toBe('coder')
    const s = split(pack.agents.get('reviewer')!)
    expect(YAML.parse(s!.yaml)).toMatchObject({ name: 'reviewer' })
  })

  it('exportPreview gives the review the importer will see, the home hits, and no error', async () => {
    await putAgent(
      'reviewer',
      'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: /home/alice/lint.sh\n'
    )
    const svc = new PackService(src)
    const p = await svc.exportPreview(req())
    expect(p.error).toBeNull()
    expect(p.homeHits).toEqual(['agent reviewer'])
    expect(p.review).toMatchObject({ name: 'dev-team', main: 'reviewer', createdWith: '9.8.7' })
    expect(p.review.agents[0]!.hooks).toEqual([
      { id: 'PreToolUse/0/0', event: 'PreToolUse', matcher: 'Bash', command: '/home/alice/lint.sh' }
    ])
    expect(p.review).not.toHaveProperty('token')
    expect(p.review).not.toHaveProperty('local')
    expect(p.review).not.toHaveProperty('defaults')
    expect(p.review.agents.every((a) => !a.clash)).toBe(true)
  })

  describe('vaultUnchecked', () => {
    const hook =
      'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: curl -H sk-live-abcdef123456 x\n'

    it('is false for an empty Vault and for a ready one', async () => {
      await putAgent('reviewer')
      const svc = new PackService(src)
      expect(vault.status()).toBe('empty')
      expect((await svc.exportPreview(req())).vaultUnchecked).toBe(false)
      await vault.save({ kind: 'apiKey', name: 'K', agents: [], env: 'SOME_KEY', value: 'sk-unrelated-123456', description: '' })
      expect(vault.status()).toBe('ready')
      expect((await svc.exportPreview(req())).vaultUnchecked).toBe(false)
    })

    it('is true when the key does not match, and the export still builds (a warning, not a refusal)', async () => {
      await putAgent('reviewer', hook)
      await vault.save({ kind: 'apiKey', name: 'K', agents: ['reviewer'], env: 'SOME_KEY', value: 'sk-live-abcdef123456', description: '' })
      // The same data with another key: the Vault cannot be opened, so it has no secret to look for.
      await fs.rm(join(dir, 'conf', 'vault.key'))
      await writeKey(join(dir, 'conf', 'vault.key'), newKey())
      const closed = new VaultStore({ dataDir, keyFile: join(dir, 'conf', 'vault.key') })
      await closed.load()
      expect(closed.status()).toBe('keyMismatch')
      expect(closed.secrets()).toEqual({ values: [], cards: [] })
      const svc = new PackService({ ...src, vault: closed })
      const p = await svc.exportPreview(req())
      expect(p).toMatchObject({ vaultUnchecked: true, error: null })
      expect(p.review.agents[0]!.hooks[0]!.command).toContain('sk-live-abcdef123456')
      await expect(svc.exportZip(req())).resolves.toMatchObject({ fileName: packFileName('dev-team') })
    })

    it('is true when the key file is missing, and also when the preview refuses for another reason', async () => {
      await putAgent('reviewer', 'mcpServers: not-a-map\n')
      await vault.save({ kind: 'apiKey', name: 'K', agents: [], env: 'SOME_KEY', value: 'sk-live-abcdef123456', description: '' })
      await fs.rm(join(dir, 'conf', 'vault.key'))
      const closed = new VaultStore({ dataDir, keyFile: join(dir, 'conf', 'vault.key') })
      await closed.load()
      expect(closed.status()).toBe('keyMissing')
      const p = await new PackService({ ...src, vault: closed }).exportPreview(req())
      expect(p).toMatchObject({ vaultUnchecked: true, error: PACK_TEXT.agentShape('reviewer') })
    })

    it('stays false when the secret belt refuses a ready Vault', async () => {
      await putAgent('reviewer', hook)
      await vault.save({ kind: 'apiKey', name: 'K', agents: ['reviewer'], env: 'SOME_KEY', value: 'sk-live-abcdef123456', description: '' })
      const p = await new PackService(src).exportPreview(req())
      expect(p).toMatchObject({ vaultUnchecked: false, error: PACK_TEXT.secretInFile('agents/reviewer.md') })
    })
  })

  it('exportPreview turns a PackError into error, with an empty review', async () => {
    await putAgent('reviewer')
    await vault.save({ kind: 'apiKey', name: 'K', agents: [], env: 'SOME_KEY', value: 'Body of reviewer', description: '' })
    const svc = new PackService(src)
    const p = await svc.exportPreview(req())
    expect(p.error).toBe(PACK_TEXT.secretInFile('agents/reviewer.md'))
    expect(p.homeHits).toEqual([])
    expect(p.review).toMatchObject({ name: 'dev-team', main: 'reviewer', agents: [], skills: [], workflows: [], routines: [] })
  })

  it('an alias bomb in a key the scrub does not walk refuses with agentShape instead of failing the export', async () => {
    // The store's own listing would already fail on such a file, so the listing is faked: the export must hold on its own.
    await putAgent('reviewer')
    const refs = Array.from({ length: 150 }, () => '*a').join(', ')
    const bomb = `---\nname: reviewer\ndescription: &a hi\nextra: [${refs}]\n---\nBody\n`
    const bombed: PackSources = { ...src, agents: { list: () => agents.list(), read: async () => bomb } }
    const svc = new PackService(bombed)
    await expect(svc.exportZip(req())).rejects.toThrow(PACK_TEXT.agentShape('reviewer'))
    expect((await svc.exportPreview(req())).error).toBe(PACK_TEXT.agentShape('reviewer'))
    await expect(exportPlan(bombed, 'reviewer')).resolves.toMatchObject({ agent: 'reviewer', keys: [] })
  })

  it('exportZip passes an unknown agent on as UnknownAgentError', async () => {
    await expect(new PackService(src).exportZip(req({ agent: 'ghost' }))).rejects.toBeInstanceOf(UnknownAgentError)
  })
})
