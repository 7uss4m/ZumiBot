import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { basename, join } from 'node:path'
import { PACK_TEXT, assemblePack, type Pack } from '@zumibot/shared/agentPack'
import { reviewOf, type PackChoices, type PackReview } from '@zumibot/shared/agentPackReview'
import { engineCaps } from '@zumibot/shared/engine'
import { AgentStore } from '../../src/core/agents/agentStore'
import { agentSaveChecks } from '../../src/core/agents/agentSaveChecks'
import { installPack, packBlocks, packLocal, reviewFor, type InstallDeps } from '../../src/core/packs/installPack'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { routineEditing } from '../../src/core/routines/routineEditing'
import { ChatStore } from '../../src/core/store/chatStore'
import { VaultStore } from '../../src/core/vault/vaultStore'
import { WorkflowStore } from '../../src/core/workflows/workflowStore'
import { workflowEditing } from '../../src/core/workflows/workflowEditing'

// ---- A pack made the way a zip reader hands it over ----

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

interface PackSpec {
  main?: string
  agents: Record<string, string>
  skills?: Record<string, { files: Record<string, string>; exec?: string[] }>
  workflows?: Record<string, unknown>
  routines?: Record<string, unknown>
  keys?: { env: string; agents: string[] }[]
  folders?: { id: string; hint: string }[]
  httpKeys?: { id: string; label: string }[]
  chats?: { id: string; label: string }[]
  emailAccounts?: { id: string; label: string }[]
}

function packOf(o: PackSpec): Pack {
  const entries = new Map<string, Uint8Array>()
  const manifest = {
    format: 'zumibot-pack',
    version: 1,
    name: 'dev-team',
    description: 'A team',
    createdWith: '0.1.4',
    createdAt: '2026-11-28T10:00:00Z',
    main: o.main ?? Object.keys(o.agents)[0],
    agents: Object.keys(o.agents).map((name) => ({ name, file: `agents/${name}.md` })),
    skills: Object.entries(o.skills ?? {}).map(([name, s]) => ({
      name,
      dir: `skills/${name}`,
      files: Object.keys(s.files),
      exec: s.exec ?? []
    })),
    workflows: Object.keys(o.workflows ?? {}).map((id) => ({ id, file: `workflows/${id}.json` })),
    routines: Object.keys(o.routines ?? {}).map((id) => ({ id, file: `routines/${id}.json` })),
    folders: o.folders ?? [],
    keys: o.keys ?? [],
    httpKeys: o.httpKeys ?? [],
    chats: o.chats ?? [],
    emailAccounts: o.emailAccounts ?? []
  }
  entries.set('manifest.json', enc(JSON.stringify(manifest)))
  for (const [name, text] of Object.entries(o.agents)) entries.set(`agents/${name}.md`, enc(text))
  for (const [name, s] of Object.entries(o.skills ?? {}))
    for (const [path, text] of Object.entries(s.files)) entries.set(`skills/${name}/${path}`, enc(text))
  for (const [id, w] of Object.entries(o.workflows ?? {})) entries.set(`workflows/${id}.json`, enc(JSON.stringify(w)))
  for (const [id, r] of Object.entries(o.routines ?? {})) entries.set(`routines/${id}.json`, enc(JSON.stringify(r)))
  const pack = assemblePack(entries)
  if ('error' in pack) throw new Error(`test pack refused: ${pack.error}`)
  return pack
}

const agentText = (name: string, extra = '') => `---\nname: ${name}\ndescription: ${name} helps\n${extra}---\nBody of ${name}.\n`
const reviewerExtra =
  'hooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ./lint.sh\n' +
  'mcpServers:\n  - github:\n      command: npx\n      args: ["@mcp/github"]\n      env:\n        TOKEN: ${vault:GH_TOKEN}\n'
const skillMd = (name: string, desc = 'does a thing') => `---\nname: ${name}\ndescription: ${desc}\n---\nUse it.\n`

const stepBase = { x: 0, y: 0, name: 'S', handle: 's' }
const portableFlow = (packId: string, steps: unknown[], over: Record<string, unknown> = {}) => ({
  packId,
  name: `Flow ${packId}`,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [{ ...stepBase, id: 't', handle: 't', kind: 'trigger' }, ...steps],
  edges: [],
  ...over
})
const agentStep = (agent: string, id = 'a1', cwd = '{{pack:folder:f1}}') => ({
  ...stepBase,
  id,
  handle: id,
  kind: 'agent',
  agent,
  prompt: `Ask @${agent}`,
  cwd
})
const callStep = (workflow: string, id = 'c1') => ({ ...stepBase, id, handle: id, kind: 'workflow', workflow, input: '' })
const portableRoutine = (packId: string, agent: string, over: Record<string, unknown> = {}) => ({
  packId,
  name: `Routine ${packId}`,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  target: { kind: 'new-chat', agent, cwd: '{{pack:folder:f1}}' },
  prompt: 'Go',
  limitPolicy: 'wait',
  missedPolicy: 'run-once',
  sessionPolicy: 'continue',
  command: null,
  ...over
})

// ---- The machine ----

let dir: string
let agentsDir: string
let skillsRoot: string
let dataDir: string
let stashRoot: string
let trashDir: string
let agents: AgentStore
let workflows: WorkflowStore
let routines: RoutineStore
let chats: ChatStore
let vault: VaultStore
let deps: InstallDeps
let calls: string[]
let logs: string[]
let trashed: string[]
// Fails the nth call (1-based) of a step with an error whose message holds a path and a secret.
let failing: { step: string; nth: number } | null
let counts: Record<string, number>

const hit = (step: string): void => {
  calls.push(step)
  counts[step] = (counts[step] ?? 0) + 1
  if (failing && failing.step === step && failing.nth === counts[step])
    throw Object.assign(new Error('boom at /home/alice/secret-path sk-live-123456'), { code: 'EIO' })
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-packinstall-'))
  agentsDir = join(dir, 'agents')
  skillsRoot = join(dir, 'skills')
  dataDir = join(dir, 'data')
  stashRoot = join(dataDir, 'pack-stash')
  trashDir = join(dir, 'trash')
  for (const d of [agentsDir, skillsRoot, dataDir, trashDir]) await fs.mkdir(d, { recursive: true })
  calls = []
  logs = []
  trashed = []
  counts = {}
  failing = null
  const trash = async (p: string): Promise<void> => {
    trashed.push(p)
    await fs.rename(p, join(trashDir, `${trashed.length}-${basename(p)}`))
  }
  agents = new AgentStore(agentsDir, trash)
  workflows = new WorkflowStore(dataDir)
  routines = new RoutineStore(dataDir)
  chats = new ChatStore(dataDir)
  vault = new VaultStore({ dataDir, keyFile: join(dir, 'conf', 'vault.key') })
  await vault.load()
  const scheduler = { rearm: async () => {} }
  const wf = workflowEditing({
    store: workflows,
    runner: { problems: async () => [], stopAllOf: async () => {} },
    scheduler,
    changed: () => {},
    newSecret: () => 'a-secret-long-enough-1234'
  })
  const rt = routineEditing({ store: routines, scheduler, changed: () => {}, newSecret: () => 'a-secret-long-enough-1234' })
  deps = {
    agents: {
      list: () => agents.list(),
      save: async (from, text) => {
        hit('agent')
        return agents.save(from, text)
      },
      trash: (p) => agents.trash(p)
    },
    workflows: {
      save: async (input, o) => {
        hit('workflow')
        return wf.save(input, o)
      },
      remove: (id) => wf.remove(id)
    },
    routines: {
      save: async (input, o) => {
        hit('routine')
        return rt.save(input, o)
      },
      remove: (id) => rt.remove(id)
    },
    vault: {
      list: () => vault.list(),
      save: async (input, at) => {
        hit('grant')
        return vault.save(input, at)
      }
    },
    chats,
    skillsRoot,
    stashRoot,
    trash,
    reservedNames: () => ['zumi-bot'],
    saveChecks: (fields, o) => agentSaveChecks(fields, { caps: engineCaps }, o),
    log: (step, code) => {
      logs.push(`${step}:${code}`)
    }
  }
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const putAgent = (name: string, extra = '', declared = name) => fs.writeFile(join(agentsDir, `${name}.md`), agentText(declared, extra))
const putSkill = async (folder: string, name = folder, files: Record<string, string> = {}) => {
  await fs.mkdir(join(skillsRoot, folder), { recursive: true })
  await fs.writeFile(join(skillsRoot, folder, 'SKILL.md'), skillMd(name, 'mine'))
  for (const [rel, text] of Object.entries(files)) await fs.writeFile(join(skillsRoot, folder, rel), text)
}
const putKey = (env: string, over: Record<string, unknown> = {}) =>
  vault.save({ kind: 'apiKey', name: `Key ${env}`, agents: [], env, value: 'ghp_0123456789abcdef', description: '', ...over } as never)

const reviewOfPack = (pack: Pack): Promise<PackReview> => reviewFor(deps, pack, 'tok')
const choicesFor = async (pack: Pack, edit: (c: PackChoices) => void = () => {}): Promise<PackChoices> => {
  const c = structuredClone((await reviewOfPack(pack)).defaults)
  edit(c)
  return c
}
const run = async (pack: Pack, edit?: (c: PackChoices) => void) => installPack(deps, pack, await choicesFor(pack, edit))

const names = async (d: string) => (await fs.readdir(d).catch(() => [])).sort()
interface Snapshot {
  agents: string[]
  skills: string[]
  workflows: string[]
  routines: string[]
  grants: Record<string, string[]>
}
const snapshot = async (): Promise<Snapshot> => ({
  agents: await names(agentsDir),
  skills: await names(skillsRoot),
  workflows: (await workflows.list()).map((w) => w.id),
  routines: (await routines.list()).map((r) => r.id),
  grants: Object.fromEntries(vault.list().map((i) => [i.id, i.agents]))
})

/** A pack with something at every step: a skill, two agents, a key, workflows (one calls the other) and a routine. */
const fullPack = () =>
  packOf({
    main: 'reviewer',
    agents: { reviewer: agentText('reviewer', reviewerExtra), helper: agentText('helper') },
    skills: {
      'pr-review': {
        files: { 'SKILL.md': skillMd('pr-review'), 'scripts/check.sh': '#!/bin/sh\n', 'notes.txt': 'n' },
        exec: ['scripts/check.sh']
      }
    },
    keys: [{ env: 'GH_TOKEN', agents: ['reviewer'] }],
    folders: [{ id: 'f1', hint: 'repo' }],
    workflows: {
      w1: portableFlow('w1', [agentStep('reviewer'), callStep('w2')]),
      w2: portableFlow('w2', [agentStep('helper')])
    },
    routines: { r1: portableRoutine('r1', 'helper') }
  })

describe('install', () => {
  it('writes skills, agents, grants, workflows (children first, ids remapped), routines — all off', async () => {
    const pack = fullPack()
    const key = await putKey('GITHUB_TOKEN')
    const r = await run(pack, (c) => {
      c.folders['f1'] = dir
      c.keys['GH_TOKEN'] = key.id
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return

    // Order: skills, agents, grants, workflows (the child before its caller), routines.
    expect(calls).toEqual(['agent', 'agent', 'grant', 'workflow', 'workflow', 'routine'])
    expect(r.main).toBe('reviewer')
    expect(r.agents).toEqual(['reviewer', 'helper'])
    expect(r.skills).toEqual(['pr-review'])

    const skill = join(skillsRoot, 'pr-review')
    expect(await names(skill)).toEqual(['SKILL.md', 'notes.txt', 'scripts'])
    // Windows has no Unix mode bits.
    if (process.platform !== 'win32') {
      expect((await fs.stat(join(skill, 'scripts', 'check.sh'))).mode & 0o777).toBe(0o755)
      expect((await fs.stat(join(skill, 'notes.txt'))).mode & 0o777).toBe(0o644)
    }

    expect(await names(agentsDir)).toEqual(['helper.md', 'reviewer.md'])
    // The key was granted to the agent that needs it, and its reference follows the picked key's own env name.
    const reviewer = await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')
    expect(reviewer).toContain('${vault:GITHUB_TOKEN}')
    expect(reviewer).not.toContain('GH_TOKEN')
    expect(vault.list().find((i) => i.id === key.id)?.agents).toEqual(['reviewer'])

    // Both workflows are off, the folder is filled, and the parent names the id its child was saved under.
    const saved = await workflows.list()
    expect(saved).toHaveLength(2)
    expect(saved.every((w) => !w.enabled)).toBe(true)
    const parent = saved.find((w) => w.name === 'Flow w1')!
    const child = saved.find((w) => w.name === 'Flow w2')!
    expect(r.workflows).toEqual([child.id, parent.id])
    const call = parent.steps.find((s) => s.kind === 'workflow')
    expect(call && 'workflow' in call && call.workflow).toBe(child.id)
    const step = parent.steps.find((s) => s.kind === 'agent')
    expect(step && 'cwd' in step && step.cwd).toBe(dir)
    const [routine] = await routines.list()
    expect(routine!.enabled).toBe(false)
    expect(r.routines).toEqual([routine!.id])
    expect(routine!.target).toMatchObject({ kind: 'new-chat', agent: 'helper', cwd: dir })
  })

  it('renames agents everywhere a workflow or routine names them', async () => {
    await putAgent('helper')
    const pack = fullPack()
    const r = await run(pack, (c) => {
      c.folders['f1'] = dir
    })
    // `helper` clashes: it is installed as helper-2, and the workflow and routine that name it follow.
    expect(r).toMatchObject({ ok: true, agents: ['reviewer', 'helper-2'] })
    const child = (await workflows.list()).find((w) => w.name === 'Flow w2')!
    const step = child.steps.find((s) => s.kind === 'agent')
    expect(step && 'agent' in step && step.agent).toBe('helper-2')
    expect(step && 'prompt' in step && step.prompt).toBe('Ask @helper-2')
    expect((await routines.list())[0]!.target).toMatchObject({ agent: 'helper-2' })
  })

  it('installs a cycle of sub-workflows, each naming the other under its new id', async () => {
    const pack = packOf({
      agents: { reviewer: agentText('reviewer') },
      folders: [{ id: 'f1', hint: 'repo' }],
      workflows: {
        a: portableFlow('a', [callStep('b')]),
        b: portableFlow('b', [callStep('a')])
      }
    })
    const r = await run(pack)
    expect(r.ok).toBe(true)
    const [a, b] = ['Flow a', 'Flow b'].map((n) => workflows.list().then((l) => l.find((w) => w.name === n)!))
    const [wa, wb] = [await a, await b]
    const target = (w: typeof wa) => w.steps.find((s) => s.kind === 'workflow') as { workflow: string }
    expect(target(wa).workflow).toBe(wb.id)
    expect(target(wb).workflow).toBe(wa.id)
  })

  it('records no launch trust for an ACP agent', async () => {
    // Import writes through AgentStore.save(null, text): the deps hold no launch-trust call at all, and the agents:save handler
    // (the only one that records trust) is never reached. The file lands, launch block and all.
    const acp = 'provider: acp\nacp:\n  command: gemini\n  args: ["--acp"]\n'
    const pack = packOf({ agents: { gem: agentText('gem', acp) } })
    const r = await run(pack)
    expect(r).toMatchObject({ ok: true, agents: ['gem'] })
    expect(await fs.readFile(join(agentsDir, 'gem.md'), 'utf8')).toContain('command: gemini')
    expect(calls).toEqual(['agent'])
  })

  it('refuses a name taken since the review, writing nothing', async () => {
    const pack = fullPack()
    const choices = await choicesFor(pack, (c) => {
      c.folders['f1'] = dir
    })
    await putAgent('reviewer')
    const before = await snapshot()
    expect(await installPack(deps, pack, choices)).toEqual({ ok: false, error: PACK_TEXT.nameTaken('reviewer') })
    expect(await snapshot()).toEqual(before)
    expect(calls).toEqual([])
  })

  it('a second install of the same pack right after the first is refused by name, and the first agent file is untouched', async () => {
    const pack = packOf({ agents: { reviewer: agentText('reviewer') } })
    const choices = await choicesFor(pack)
    expect((await installPack(deps, pack, choices)).ok).toBe(true)
    const written = await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')
    expect(await installPack(deps, pack, choices)).toEqual({ ok: false, error: PACK_TEXT.nameTaken('reviewer') })
    expect(await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')).toBe(written)
    expect(calls).toEqual(['agent'])
  })

  it('compares names without letter case (an existing agent that differs only in case clashes)', async () => {
    await putAgent('Reviewer', '', 'Reviewer')
    const pack = packOf({ agents: { reviewer: agentText('reviewer') } })
    const review = await reviewOfPack(pack)
    expect(review.agents[0]).toMatchObject({ clash: true, suggestedName: 'reviewer-2' })
    const c = structuredClone(review.defaults)
    c.agents['reviewer']!.name = 'reviewer'
    expect(await installPack(deps, pack, c)).toEqual({ ok: false, error: PACK_TEXT.nameTaken('reviewer') })
    expect(calls).toEqual([])
  })

  it('never overwrites an existing agent file, even when the name check saw a stale list', async () => {
    const pack = packOf({ agents: { reviewer: agentText('reviewer') } })
    const choices = await choicesFor(pack)
    await fs.writeFile(join(agentsDir, 'reviewer.md'), agentText('reviewer').replace('helps', 'MINE'))
    const stale = { ...deps, agents: { ...deps.agents, list: async () => [] } }
    const r = await installPack(stale, pack, choices)
    expect(r).toEqual({ ok: false, error: PACK_TEXT.installFailed })
    expect(await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')).toContain('MINE')
    expect(await names(agentsDir)).toEqual(['reviewer.md'])
  })

  it('refuses when nothing is ticked, and writes nothing', async () => {
    const pack = fullPack()
    const r = await run(pack, (c) => {
      for (const a of Object.values(c.agents)) a.install = false
      for (const s of Object.values(c.skills)) s.install = false
      for (const w of Object.values(c.workflows)) w.install = false
      for (const x of Object.values(c.routines)) x.install = false
    })
    expect(r).toEqual({ ok: false, error: PACK_TEXT.nothingToInstall })
    expect(calls).toEqual([])
  })

  it('leaves out an unticked hook and server, and keeps a ticked one', async () => {
    const pack = fullPack()
    const r = await run(pack, (c) => {
      c.folders['f1'] = dir
      c.agents['reviewer']!.hooks['PreToolUse/0/0'] = false
    })
    expect(r.ok).toBe(true)
    const text = await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')
    expect(text).not.toContain('lint.sh')
    expect(text).toContain('@mcp/github')
  })

  it('keeps step rules and local-network opt-ins only when ticked', async () => {
    const room = {
      ...stepBase,
      id: 'r1',
      handle: 'r1',
      kind: 'room',
      room: '',
      prompt: 'x',
      members: ['reviewer', 'helper'],
      rules: [{ tool: 'Bash', command: 'npm test' }]
    }
    const http = {
      ...stepBase,
      id: 'h1',
      handle: 'h1',
      kind: 'http',
      method: 'GET',
      url: 'http://localhost:3000/x',
      headers: [],
      body: '',
      allowLocalNetwork: true
    }
    const pack = packOf({
      agents: { reviewer: agentText('reviewer'), helper: agentText('helper') },
      workflows: { w1: portableFlow('w1', [room, http]) }
    })
    const off = await run(pack)
    expect(off.ok).toBe(true)
    const saved = (await workflows.list())[0]!
    expect((saved.steps.find((s) => s.kind === 'room') as { rules?: unknown[] }).rules ?? []).toEqual([])
    expect((saved.steps.find((s) => s.kind === 'http') as { allowLocalNetwork?: boolean }).allowLocalNetwork).toBeUndefined()
    await fs.rm(agentsDir, { recursive: true })
    await fs.mkdir(agentsDir)

    const on = await run(pack, (c) => {
      c.workflows['w1']!.rules['r1/0'] = true
      c.workflows['w1']!.localNetwork['h1'] = true
    })
    expect(on.ok).toBe(true)
    const second = (await workflows.list()).find((w) => w.id !== saved.id)!
    expect((second.steps.find((s) => s.kind === 'room') as { rules?: unknown[] }).rules).toEqual([{ tool: 'Bash', command: 'npm test' }])
    expect((second.steps.find((s) => s.kind === 'http') as { allowLocalNetwork?: boolean }).allowLocalNetwork).toBe(true)
  })

  describe('a failure part-way undoes everything written before it', () => {
    it.each(['skill', 'agent', 'grant', 'workflow', 'routine'])('at %s', async (step) => {
      const pack = packOf({
        main: 'reviewer',
        agents: { reviewer: agentText('reviewer', reviewerExtra), helper: agentText('helper') },
        skills: { 'pr-review': { files: { 'SKILL.md': skillMd('pr-review') } }, 'lint-it': { files: { 'SKILL.md': skillMd('lint-it') } } },
        keys: [{ env: 'GH_TOKEN', agents: ['reviewer'] }],
        folders: [{ id: 'f1', hint: 'repo' }],
        workflows: { w1: portableFlow('w1', [agentStep('reviewer'), callStep('w2')]), w2: portableFlow('w2', [agentStep('helper')]) },
        routines: { r1: portableRoutine('r1', 'helper') }
      })
      const key = await putKey('GITHUB_TOKEN')
      await putSkill('mine-lint', 'lint-it', { 'mine.txt': 'keep me' })
      const choices = await choicesFor(pack, (c) => {
        c.folders['f1'] = dir
        c.keys['GH_TOKEN'] = key.id
        c.skills['lint-it']!.replace = true
      })
      if (step === 'skill') {
        // The stash is a file, so Replace cannot park the old lint-it: the skill step fails after pr-review was written.
        await fs.writeFile(stashRoot, 'not a folder')
      } else failing = { step, nth: step === 'workflow' || step === 'agent' ? 2 : 1 }
      const before = await snapshot()
      const r = await installPack(deps, pack, choices)
      expect(r).toEqual({ ok: false, error: PACK_TEXT.installFailed })
      expect(await snapshot()).toEqual(before)
      expect(await fs.readFile(join(skillsRoot, 'mine-lint', 'mine.txt'), 'utf8')).toBe('keep me')
      // The log holds the step and a code, never the message (a path and a secret).
      expect(logs.join('\n')).not.toMatch(/alice|sk-live|secret-path/)
      expect(logs.some((l) => /^install:[A-Z]+$/.test(l))).toBe(true)
    })
  })

  it('a failure restores the grants an item had before, not an empty list', async () => {
    const key = await putKey('GITHUB_TOKEN', { agents: ['someone-else'] })
    const pack = fullPack()
    const choices = await choicesFor(pack, (c) => {
      c.folders['f1'] = dir
      c.keys['GH_TOKEN'] = key.id
    })
    failing = { step: 'routine', nth: 1 }
    expect(await installPack(deps, pack, choices)).toEqual({ ok: false, error: PACK_TEXT.installFailed })
    expect(vault.list().find((i) => i.id === key.id)?.agents).toEqual(['someone-else'])
    // The stored secret is still there: grants are saved with no secret field.
    expect(vault.get(key.id)).toMatchObject({ kind: 'apiKey', value: 'ghp_0123456789abcdef' })
    expect(await workflows.list()).toEqual([])
  })

  describe('Replace mine', () => {
    const pack = () =>
      packOf({
        agents: { reviewer: agentText('reviewer') },
        skills: { 'pr-review': { files: { 'SKILL.md': skillMd('pr-review', 'from the pack') } } }
      })

    it('parks the old skill outside the skills root, and moves it to the Trash only after the whole install', async () => {
      await putSkill('my-folder', 'pr-review', { 'mine.txt': 'keep me' })
      const p = pack()
      expect((await reviewOfPack(p)).skills[0]).toMatchObject({ clash: true })
      const choices = await choicesFor(p, (c) => {
        c.skills['pr-review']!.replace = true
      })
      const seen: { trashedYet: number; parked: boolean; rootHasOld: boolean }[] = []
      deps = {
        ...deps,
        agents: {
          ...deps.agents,
          save: async (f, t) => {
            // Mid-install: the old folder is out of the skills root, in the stash, and not in the Trash yet.
            const stash = await fs.readdir(stashRoot).catch(() => [])
            seen.push({
              trashedYet: trashed.length,
              parked: stash.length === 1,
              rootHasOld: (await names(skillsRoot)).includes('my-folder')
            })
            return agents.save(f, t)
          }
        }
      }
      const r = await installPack(deps, p, choices)
      expect(r).toMatchObject({ ok: true, skills: ['pr-review'] })
      expect(seen).toEqual([{ trashedYet: 0, parked: true, rootHasOld: false }])
      expect(await names(skillsRoot)).toEqual(['pr-review'])
      expect(await fs.readFile(join(skillsRoot, 'pr-review', 'SKILL.md'), 'utf8')).toContain('from the pack')
      // The old folder went to the Trash, with its files.
      expect(trashed).toHaveLength(1)
      expect(await fs.readFile(join(trashDir, '1-my-folder', 'mine.txt'), 'utf8')).toBe('keep me')
    })

    it('puts the old skill back when the install fails', async () => {
      await putSkill('my-folder', 'pr-review', { 'mine.txt': 'keep me' })
      const p = pack()
      const choices = await choicesFor(p, (c) => {
        c.skills['pr-review']!.replace = true
      })
      failing = { step: 'agent', nth: 1 }
      const r = await installPack(deps, p, choices)
      expect(r).toEqual({ ok: false, error: PACK_TEXT.installFailed })
      expect(await names(skillsRoot)).toEqual(['my-folder'])
      expect(await fs.readFile(join(skillsRoot, 'my-folder', 'mine.txt'), 'utf8')).toBe('keep me')
      expect(await fs.readFile(join(skillsRoot, 'my-folder', 'SKILL.md'), 'utf8')).toContain('mine')
      // Only the pack's new folder was taken out of the way; the user's own folder never saw the Trash.
      expect(trashed.every((t) => basename(t) === 'pr-review')).toBe(true)
      expect(await names(stashRoot)).toEqual([])
    })

    it('skips the pack skill when Replace is off, and leaves the old one alone', async () => {
      await putSkill('my-folder', 'PR-Review')
      const p = pack()
      // Case differs ("PR-Review" vs "pr-review"): still a clash.
      expect((await reviewOfPack(p)).skills[0]).toMatchObject({ clash: true })
      const r = await run(p)
      expect(r).toMatchObject({ ok: true, skills: [], agents: ['reviewer'] })
      expect(await names(skillsRoot)).toEqual(['my-folder'])
      expect(trashed).toEqual([])
    })

    it('refuses when another folder already holds the pack skill’s folder name', async () => {
      // `pr-review` is a folder whose SKILL.md names a different skill: not a clash by name, but the folder is taken.
      await putSkill('pr-review', 'something-else')
      const r = await run(pack())
      expect(r).toEqual({ ok: false, error: PACK_TEXT.skillTaken('pr-review') })
      expect(calls).toEqual([])
    })
  })

  it('does not install a skill whose SKILL.md names another skill, even when ticked by hand', async () => {
    const p = packOf({
      agents: { reviewer: agentText('reviewer') },
      skills: { 'pr-review': { files: { 'SKILL.md': skillMd('something-else') } } }
    })
    const review = await reviewOfPack(p)
    expect(review.skills[0]).toMatchObject({ blocked: PACK_TEXT.badSkill })
    expect(review.defaults.skills['pr-review']!.install).toBe(false)
    const c = structuredClone(review.defaults)
    c.skills['pr-review']!.install = true
    expect(await installPack(deps, p, c)).toEqual({ ok: false, error: PACK_TEXT.badSkill })
    expect(await names(skillsRoot)).toEqual([])
  })

  describe('picked values are checked against the state now', () => {
    const needs = () =>
      packOf({
        agents: { reviewer: agentText('reviewer', reviewerExtra) },
        keys: [{ env: 'GH_TOKEN', agents: ['reviewer'] }],
        folders: [{ id: 'f1', hint: 'repo' }],
        httpKeys: [{ id: 'k1', label: 'API' }],
        chats: [{ id: 'c1', label: 'Standup' }],
        emailAccounts: [{ id: 'e1', label: 'inbox' }],
        workflows: {
          w1: portableFlow('w1', [
            agentStep('reviewer'),
            {
              ...stepBase,
              id: 'h1',
              handle: 'h1',
              kind: 'http',
              method: 'GET',
              url: 'https://x.test/',
              headers: [],
              body: '',
              key: '{{pack:httpKey:k1}}'
            },
            { ...stepBase, id: 'ch', handle: 'ch', kind: 'chat', chat: '{{pack:chat:c1}}', prompt: 'hi' }
          ])
        }
      })
    const refusal = { ok: false, error: PACK_TEXT.badChoice }

    it('a folder must be an absolute existing directory', async () => {
      const p = needs()
      for (const pick of ['relative/dir', join(dir, 'missing'), join(agentsDir, '..', 'agents', 'nope'), 'x\0y']) {
        expect(await run(p, (c) => void (c.folders['f1'] = pick)), pick).toEqual(refusal)
      }
      // A file is not a directory.
      await fs.writeFile(join(dir, 'file.txt'), 'x')
      expect(await run(p, (c) => void (c.folders['f1'] = join(dir, 'file.txt')))).toEqual(refusal)
      expect(calls).toEqual([])
    })

    it('a key must be an existing API key whose env name the Vault accepts', async () => {
      const p = needs()
      const login = await vault.save({ kind: 'login', name: 'Mail', agents: [], sites: ['example.com'], username: 'u', password: 'p' })
      const withKey = (id: string) => (c: PackChoices) => {
        c.folders['f1'] = dir
        c.keys['GH_TOKEN'] = id
      }
      expect(await run(p, withKey(login.id))).toEqual(refusal)
      expect(await run(p, withKey('no-such-item'))).toEqual(refusal)
      // An env name that fails the rule is not rewritten into the agent file.
      const odd = { ...(await putKey('ODD_ONE')), env: 'bad-env' }
      deps = { ...deps, vault: { ...deps.vault, list: () => [...vault.list().filter((i) => i.id !== odd.id), odd] } }
      expect(await run(p, withKey(odd.id))).toEqual(refusal)
      expect(calls).toEqual([])
    })

    it('an HTTP key needs the workflows switch; a chat must exist; an email account must be a login', async () => {
      const p = needs()
      const plain = await putKey('PLAIN_KEY')
      const login = await vault.save({ kind: 'login', name: 'Mail', agents: [], sites: ['example.com'], username: 'u', password: 'p' })
      const flowKey = await putKey('FLOW_KEY', { workflows: true })
      const chat = await chats.create('reviewer', dir)
      const ok = (c: PackChoices) => {
        c.folders['f1'] = dir
        c.httpKeys['k1'] = flowKey.id
        c.chats['c1'] = chat.id
        c.emailAccounts['e1'] = login.id
      }
      expect(await run(p, (c) => (ok(c), void (c.httpKeys['k1'] = plain.id)))).toEqual(refusal)
      expect(await run(p, (c) => (ok(c), void (c.chats['c1'] = 'gone')))).toEqual(refusal)
      expect(await run(p, (c) => (ok(c), void (c.emailAccounts['e1'] = flowKey.id)))).toEqual(refusal)
      expect(calls).toEqual([])
      expect((await run(p, ok)).ok).toBe(true)
      const step = (await workflows.list())[0]!.steps.find((s) => s.kind === 'http') as { key?: string }
      expect(step.key).toBe(flowKey.id)
    })

    it('two picked keys that give one agent the same variable name are refused', async () => {
      const p = packOf({
        agents: { reviewer: agentText('reviewer') },
        keys: [
          { env: 'ONE', agents: ['reviewer'] },
          { env: 'TWO', agents: ['reviewer'] }
        ]
      })
      const a = await putKey('SAME_NAME')
      // The Vault allows two keys with one name while no agent holds both; granting both to one agent would break that.
      const b = await putKey('SAME_NAME', { name: 'Other' })
      expect(
        await run(p, (c) => {
          c.keys['ONE'] = a.id
          c.keys['TWO'] = b.id
        })
      ).toEqual(refusal)
      expect(calls).toEqual([])
    })
  })

  it('a routine that needs a chat is blocked until one is picked', async () => {
    const p = packOf({
      agents: { reviewer: agentText('reviewer') },
      chats: [{ id: 'c1', label: 'Standup' }],
      routines: { r1: portableRoutine('r1', 'reviewer', { target: { kind: 'chat', chatId: '{{pack:chat:c1}}' }, command: null }) }
    })
    const review = await reviewOfPack(p)
    expect(review.routines[0]).toMatchObject({ needsChat: 'c1', blocked: null })
    expect(await installPack(deps, p, review.defaults)).toEqual({ ok: false, error: PACK_TEXT.pickChat('Routine r1') })
    const chat = await chats.create('reviewer', dir)
    const c = structuredClone(review.defaults)
    c.chats['c1'] = chat.id
    expect((await installPack(deps, p, c)).ok).toBe(true)
    expect((await routines.list())[0]!.target).toEqual({ kind: 'chat', chatId: chat.id })
  })

  it('shows a routine its parser refuses as blocked and unticked, and refuses it if ticked anyway', async () => {
    const p = packOf({
      agents: { reviewer: agentText('reviewer') },
      folders: [{ id: 'f1', hint: 'repo' }],
      routines: { bad: portableRoutine('bad', 'reviewer', { timeZone: 'Not/AZone' }), good: portableRoutine('good', 'reviewer') }
    })
    const review = await reviewOfPack(p)
    expect(review.routines.map((r) => [r.id, r.blocked])).toEqual([
      ['bad', PACK_TEXT.badFile],
      ['good', null]
    ])
    expect(review.defaults.routines['bad']!.install).toBe(false)
    expect(review.defaults.routines['good']!.install).toBe(true)
    // A client that ticks it anyway is refused before any write.
    const c = structuredClone(review.defaults)
    c.routines['bad']!.install = true
    c.folders['f1'] = dir
    expect(await installPack(deps, p, c)).toEqual({ ok: false, error: PACK_TEXT.badFile })
    expect(calls).toEqual([])
  })

  it('shows an agent that fails the save checks as blocked, with the check’s sentence, and unticks what needs it', async () => {
    const p = packOf({
      agents: {
        reviewer: agentText('reviewer'),
        gem: agentText('gem', 'provider: acp\nacp:\n  command: gemini\n  args: ["--acp", "--yolo"]\n')
      },
      folders: [{ id: 'f1', hint: 'repo' }],
      workflows: { w1: portableFlow('w1', [agentStep('gem')]) },
      routines: { r1: portableRoutine('r1', 'gem') }
    })
    const blocks = await packBlocks(deps, p)
    expect(blocks.agents?.['gem']).toMatch(/--yolo/)
    const review = await reviewOfPack(p)
    expect(review.agents.find((a) => a.packName === 'gem')?.blocked).toMatch(/--yolo/)
    expect(review.defaults.agents['gem']!.install).toBe(false)
    expect(review.defaults.workflows['w1']!.install).toBe(false)
    expect(review.defaults.routines['r1']!.install).toBe(false)
    // Ticked by hand: still refused, with the same sentence.
    const c = structuredClone(review.defaults)
    c.agents['gem']!.install = true
    const r = await installPack(deps, p, c)
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error).toMatch(/--yolo/)
    expect(calls).toEqual([])
  })

  it('never forwards a store’s message: an agent the store refuses is a fixed sentence', async () => {
    const p = packOf({ agents: { reviewer: agentText('reviewer') } })
    const c = await choicesFor(p)
    deps = {
      ...deps,
      agents: { ...deps.agents, save: async () => ({ ok: false, error: 'An agent file named /home/alice/x.md already exists' }) }
    }
    const r = await installPack(deps, p, c)
    expect(r).toEqual({ ok: false, error: PACK_TEXT.installFailed })
    expect(JSON.stringify(r)).not.toMatch(/alice/)
  })

  it('refuses a choices object that is not the shape of this pack’s review, before anything runs', async () => {
    const p = fullPack()
    const good = await choicesFor(p)
    for (const bad of [
      null,
      'x',
      {},
      { ...good, agents: { nobody: { install: true, name: 'x', hooks: {}, servers: {} } } },
      { ...good, folders: { f1: 7 } }
    ]) {
      expect(await installPack(deps, p, bad as unknown as PackChoices)).toEqual({ ok: false, error: PACK_TEXT.badChoice })
    }
    expect(calls).toEqual([])
  })

  const aguiAgent = (name: string, host = 'agents.example.com') =>
    agentText(name, `provider: ag-ui\nagui:\n  endpoint: https://${host}/run\n`)

  it('staging a pack with a remote agent looks no hostname up; the lookup happens at install', async () => {
    const lookups: string[] = []
    const lookup = async (host: string) => {
      lookups.push(host)
      return [{ address: '93.184.216.34', family: 4 }]
    }
    deps = {
      ...deps,
      saveChecks: (fields, o) => agentSaveChecks(fields, { caps: engineCaps, aguiEndpoint: { allowLocal: false, lookup } }, o)
    }
    const p = packOf({ agents: { reviewer: agentText('reviewer'), remote: aguiAgent('remote') } })
    const review = await reviewFor(deps, p, 't')
    expect(lookups).toEqual([])
    expect(review.agents.find((a) => a.packName === 'remote')?.blocked).toBeNull()
    // Install checks the final text with the lookup.
    expect((await installPack(deps, p, review.defaults)).ok).toBe(true)
    expect(lookups).toEqual(['agents.example.com'])
  })

  it('a hostname that resolves to a private address is not refused at staging but is at install, with the check’s sentence', async () => {
    const lookup = async () => [{ address: '10.0.0.5', family: 4 }]
    deps = {
      ...deps,
      saveChecks: (fields, o) => agentSaveChecks(fields, { caps: engineCaps, aguiEndpoint: { allowLocal: false, lookup } }, o)
    }
    const p = packOf({ agents: { remote: aguiAgent('remote') } })
    const review = await reviewFor(deps, p, 't')
    expect(review.agents[0]!.blocked).toBeNull()
    expect(review.defaults.agents['remote']!.install).toBe(true)
    const r = await installPack(deps, p, review.defaults)
    expect(r).toMatchObject({ ok: false })
    expect(!r.ok && r.error).toMatch(/agents\.example\.com/)
    expect(calls).toEqual([])
  })

  it('staging still refuses what is wrong without a lookup: a plain-http or non-URL endpoint, a refused argument', async () => {
    const lookup = async () => {
      throw new Error('no lookup at staging')
    }
    deps = {
      ...deps,
      saveChecks: (fields, o) => agentSaveChecks(fields, { caps: engineCaps, aguiEndpoint: { allowLocal: false, lookup } }, o)
    }
    const p = packOf({
      agents: {
        reviewer: agentText('reviewer'),
        plain: agentText('plain', 'provider: ag-ui\nagui:\n  endpoint: http://agents.example.com/run\n')
      }
    })
    const blocks = await packBlocks(deps, p)
    expect(blocks.agents?.['plain']).toBeTruthy()
    expect(blocks.agents?.['reviewer']).toBeUndefined()
  })

  it('an alias bomb agent stages as a blocked, unticked agent instead of throwing, and cannot be installed even when ticked', async () => {
    const refs = Array.from({ length: 150 }, () => '*a').join(', ')
    const bomb = `---\nname: bomb\ndescription: &a hi\nextra: [${refs}]\n---\nBody\n`
    const p = packOf({ agents: { reviewer: agentText('reviewer'), bomb } })
    const blocks = await packBlocks(deps, p)
    expect(blocks.agents).toEqual({})
    const review = await reviewFor(deps, p, 't')
    expect(review.agents.find((a) => a.packName === 'bomb')?.blocked).toBe(PACK_TEXT.badAgent)
    expect(review.defaults.agents['bomb']!.install).toBe(false)
    const c = structuredClone(review.defaults)
    c.agents['bomb']!.install = true
    expect(await installPack(deps, p, c)).toEqual({ ok: false, error: PACK_TEXT.badAgent })
    expect(calls).toEqual([])
  })

  describe('key grants and where the picked key goes', () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }]
    beforeEach(() => {
      deps = {
        ...deps,
        saveChecks: (fields, o) =>
          agentSaveChecks(fields, { caps: engineCaps, aguiEndpoint: { allowLocal: false, lookup: publicLookup } }, o)
      }
    })

    it('rewrites an AG-UI authKey and ACP authEnv to the picked key’s env name, and grants the key to those agents', async () => {
      const p = packOf({
        main: 'remote',
        agents: {
          remote: agentText('remote', 'provider: ag-ui\nagui:\n  endpoint: https://agents.example.com/run\n  authKey: TEAM_KEY\n'),
          cli: agentText('cli', 'provider: acp\nacp:\n  command: gem\n  args: ["--acp"]\n  authEnv: [TEAM_KEY, OTHER_KEY]\n')
        },
        keys: [{ env: 'TEAM_KEY', agents: ['remote', 'cli'] }]
      })
      const key = await putKey('MINE_KEY')
      const r = await run(p, (c) => {
        c.keys['TEAM_KEY'] = key.id
      })
      expect(r.ok).toBe(true)
      expect(await fs.readFile(join(agentsDir, 'remote.md'), 'utf8')).toContain('authKey: MINE_KEY')
      const cli = await fs.readFile(join(agentsDir, 'cli.md'), 'utf8')
      expect(cli).toContain('MINE_KEY')
      expect(cli).toContain('OTHER_KEY')
      expect(cli).not.toContain('TEAM_KEY')
      expect(
        vault
          .list()
          .find((i) => i.id === key.id)
          ?.agents.sort()
      ).toEqual(['cli', 'remote'])
    })

    it('grants a key the manifest only claims for an installed agent, and to no agent that is not installed', async () => {
      const p = packOf({
        agents: { reviewer: agentText('reviewer'), helper: agentText('helper'), idle: agentText('idle') },
        keys: [{ env: 'ENV_KEY', agents: ['helper', 'idle'] }]
      })
      const key = await putKey('MINE_KEY')
      const r = await run(p, (c) => {
        c.keys['ENV_KEY'] = key.id
        c.agents['idle']!.install = false
      })
      expect(r).toMatchObject({ ok: true, agents: ['reviewer', 'helper'] })
      expect(vault.list().find((i) => i.id === key.id)?.agents).toEqual(['helper'])
    })

    it('grants nothing to an agent the manifest does not list for the name, even when its file refers to it', async () => {
      const p = packOf({
        agents: {
          listed: agentText('listed'),
          unlisted: agentText('unlisted', 'mcpServers:\n  - gh:\n      command: x\n      env:\n        T: ${vault:ENV_KEY}\n')
        },
        keys: [{ env: 'ENV_KEY', agents: ['listed'] }]
      })
      const key = await putKey('MINE_KEY')
      await run(p, (c) => {
        c.keys['ENV_KEY'] = key.id
      })
      expect(vault.list().find((i) => i.id === key.id)?.agents).toEqual(['listed'])
    })
  })

  it('strips a BOM from the agent file before it is saved', async () => {
    const p = packOf({ agents: { reviewer: '﻿' + agentText('reviewer') } })
    expect((await run(p)).ok).toBe(true)
    expect((await fs.readFile(join(agentsDir, 'reviewer.md'), 'utf8')).charCodeAt(0)).not.toBe(0xfeff)
  })
})

describe('the review of a staged pack', () => {
  it('local state: agents, reserved names, skills by frontmatter name, keys, logins and chats', async () => {
    await putAgent('coder')
    await putSkill('folder-a', 'skill-a')
    await putKey('K_ONE', { workflows: true })
    await vault.save({ kind: 'login', name: 'Mail', agents: [], sites: ['example.com'], username: 'u', password: 'p' })
    const chat = await chats.create('coder', dir)
    const local = await packLocal(deps)
    expect(local.agentNames).toEqual(['coder'])
    expect(local.reserved).toEqual(['zumi-bot'])
    expect(local.skillNames).toEqual(['skill-a'])
    expect(local.apiKeys).toMatchObject([{ env: 'K_ONE', workflows: true }])
    expect(local.logins).toMatchObject([{ name: 'Mail' }])
    expect(local.chats).toEqual([{ id: chat.id, title: chat.title }])
    // The same pack, reviewed straight from reviewOf with that local state, matches what reviewFor builds.
    const p = packOf({ agents: { coder: agentText('coder') } })
    expect((await reviewFor(deps, p, 't')).agents[0]).toMatchObject({ clash: true, suggestedName: 'coder-2' })
    expect(reviewOf(p, local, 't').agents[0]).toMatchObject({ clash: true })
  })
})
