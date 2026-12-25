import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatStore } from '../../src/core/store/chatStore'
import { ChatService, type ChatServiceDeps } from '../../src/core/chat/chatService'
import { GroupService } from '../../src/core/chat/groupService'
import { CouncilService } from '../../src/core/chat/councilService'
import { TaskQueue } from '../../src/core/chat/taskQueue'
import type { SynthesisEntry } from '../../src/core/chat/councilPrompts'
import type { ModeratorAnswer } from '../../src/core/chat/groupQueue'
import type { TurnEnd } from '@zumibot/shared/notify'
import type { RoomTurnEnd } from '../../src/core/chat/readMarks'
import type { RunEvent } from '../../src/core/chat/streamParser'
import type { RunHandle, RunOptions, RunOutcome } from '../../src/core/chat/claudeRunner'
import type { UserContent } from '../../src/core/chat/controlProtocol'
import { COUNCIL_TEXT } from '@zumibot/shared/council'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary, ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'

interface Script {
  text?: string
  events?: RunEvent[]
  outcome?: Partial<RunOutcome>
  hang?: boolean
}
interface Live {
  finish(): void
}

const okResult: RunEvent = {
  kind: 'result',
  subtype: 'success',
  isError: false,
  numTurns: 1,
  sessionId: 's',
  denials: [],
  windows: {},
  uuid: null,
  cost: null
}
const baseOutcome = (o: Partial<RunOutcome> = {}): RunOutcome => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  spawnError: null,
  result: okResult as RunOutcome['result'],
  stopped: false,
  ...o
})
const agentSummary = (name: string): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: `${name} role`,
  color: null,
  icon: null,
  error: null,
  builtIn: false
})
const failing: Script = { events: [], outcome: { exitCode: 1, result: null, stderr: 'boom' } }

let dir: string
let store: ChatStore
let chats: ChatService
let chatDeps: ChatServiceDeps
let files: AttachmentStore
let groups: GroupService
let council: CouncilService
let roundEnds: { chatId: string; outcome: string; reply: string }[]
type TextRun = RunOptions & { text: string }
let calls: TextRun[]
let live: Live[]
let scripts: Record<string, Script[]>
let pushes: ChatPush[]
let sessions: number
let synth: { question: string; entries: SynthesisEntry[]; signal: AbortSignal }[]
let synthAnswer: (() => Promise<string | null>) | null
let moderated: number
let turnEnds: RoomTurnEnd[]
let chatTurnEnds: TurnEnd[]
let n: number
let idled: string[]

const textOf = (c: UserContent): string => (typeof c === 'string' ? c : c[0]?.type === 'text' ? c[0].text : '')
const fakeRun = (o: RunOptions): RunHandle => {
  calls.push({ ...o, text: textOf(o.stdin as UserContent) })
  const agent = o.args[2]
  const s = scripts[agent]?.shift() ?? {}
  // A new session id per run, so a critique can be told to resume its own answer's session.
  const id = `s-${agent}-${++sessions}`
  const text = s.text ?? `${agent} says`
  const events = s.events ?? [{ kind: 'init', sessionId: id }, { kind: 'textDelta', text }, { kind: 'assistantText', text }, okResult]
  let resolveDone: (x: RunOutcome) => void = () => {}
  const done = new Promise<RunOutcome>((resolve) => (resolveDone = resolve))
  let ended = false
  const end = (x: RunOutcome) => {
    if (!ended) {
      ended = true
      resolveDone(x)
    }
  }
  const finish = () => {
    events.forEach((e) => o.onEvent(e))
    end(baseOutcome(s.outcome))
  }
  live.push({ finish })
  if (!s.hang) setImmediate(finish)
  return { stop: () => end(baseOutcome({ exitCode: null, signal: 'SIGINT', result: null, stopped: true })), send: () => true, done }
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-council-'))
  calls = []
  live = []
  scripts = {}
  pushes = []
  sessions = 0
  synth = []
  synthAnswer = null
  moderated = 0
  turnEnds = []
  chatTurnEnds = []
  roundEnds = []
  n = 0
  idled = []
  const agentList = ['ui', 'wk', 'ps'].map(agentSummary)
  store = new ChatStore(dir)
  files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
  chats = new ChatService(
    (chatDeps = {
      store,
      files,
      locate: async () => '/bin/claude',
      run: fakeRun,
      dropsTurn: async () => true,
      push: (p) => pushes.push(p),
      now: () => 1000 + n,
      newId: () => `x${++n}`,
      permissionMode: 'auto',
      disallowedToolsFor: () => [],
      houseStyle: async () => false,
      agentRules: { cli: () => [], addCli: async () => {}, has: () => false, add: () => {} },
      onIdle: (id) => idled.push(id),
      onTurnEnd: (e) => chatTurnEnds.push(e)
    })
  )
  const common = {
    store,
    chats,
    files,
    agents: async () => agentList,
    push: (p: ChatPush) => pushes.push(p),
    now: () => 1000 + n,
    newId: () => `x${++n}`,
    disallowedToolsFor: () => [] as string[]
  }
  council = new CouncilService({
    ...common,
    synthesize: async (question, entries, _cwd, signal) => {
      synth.push({ question, entries, signal })
      return synthAnswer ? synthAnswer() : 'the final answer'
    },
    onTurnEnd: (e) => turnEnds.push(e),
    onRoundEnd: (e) => roundEnds.push(e)
  })
  groups = new GroupService({
    ...common,
    moderate: async (): Promise<ModeratorAnswer | null> => {
      moderated++
      return { next: [], drop: [], skip: [], askUser: false }
    },
    council
  })
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean, what = 'condition') => {
  for (let i = 0; i < 1000 && !cond(); i++) await sleep(2)
  if (!cond()) throw new Error(`timed out waiting for ${what}`)
}
const idle = (id: string) => until(() => !chats.isRunning(id), 'the round to end')
const room = (members = ['ui', 'wk', 'ps']) => store.createGroup(members, dir, '', { mode: 'council' })
const metaOf = async (id: string) => (await store.get(id)) as ChatMeta & { group: NonNullable<ChatMeta['group']> }
const resumeOf = (o: RunOptions): string | undefined => (o.args.includes('--resume') ? o.args[o.args.indexOf('--resume') + 1] : undefined)
const ask = async (id: string, text = 'Which database?') => {
  await groups.send(id, text)
  await idle(id)
}
const stampOf = (i: ChatItem) => ('council' in i ? i.council : undefined)
const assistants = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { type: 'assistant' }> => i.type === 'assistant')

describe('CouncilService round', () => {
  it('runs answer, critique and final', async () => {
    const c = await room()
    await ask(c.id)
    expect(calls).toHaveLength(6)
    expect(synth).toHaveLength(1)
    const items = await store.loadItems(c.id)
    const final = assistants(items).find((i) => i.council?.phase === 'final')!
    expect(final.text).toBe('the final answer')
    expect(final.agent).toBeUndefined()
    const user = items.find((i) => i.type === 'user')!
    expect(final.council).toEqual({ round: user.id, phase: 'final' })
    const members = assistants(items).filter((i) => i.agent)
    expect(members).toHaveLength(6)
    for (const i of members) {
      expect(i.council?.round).toBe(user.id)
      expect('turn' in i).toBe(false)
    }
    expect(members.filter((i) => i.council?.phase === 'answer')).toHaveLength(3)
    expect(members.filter((i) => i.council?.phase === 'critique')).toHaveLength(3)
    expect(turnEnds).toHaveLength(6)
    // ChatService's own turn end (which notifies) says each is a council member turn, so no notification per member.
    expect(chatTurnEnds).toHaveLength(6)
    expect(chatTurnEnds.every((e) => e.council === true)).toBe(true)
    const meta = await metaOf(c.id)
    expect(meta.inFlight).toBe(false)
    expect(meta.group.active).toEqual([])
    expect(meta.title).toBe('Which database?')
    expect(synth[0].entries.map((e) => [e.name, e.answer, e.critique])).toEqual([
      ['ui', 'ui says', 'ui says'],
      ['wk', 'wk says', 'wk says'],
      ['ps', 'ps says', 'ps says']
    ])
  })

  it('answers are blind', async () => {
    const c = await room()
    await ask(c.id)
    const answers = calls.slice(0, 3)
    for (const a of answers) {
      expect(a.text).toContain('Which database?')
      for (const m of ['ui', 'wk', 'ps']) expect(a.text).not.toContain(`${m} says`)
    }
  })

  it('critique hides authors and own answer', async () => {
    scripts = { ui: [{ text: 'UI-ANSWER' }], wk: [{ text: 'WK-ANSWER' }], ps: [{ text: 'PS-ANSWER' }] }
    const c = await room()
    await ask(c.id)
    const critiques = calls.slice(3)
    expect(critiques).toHaveLength(3)
    const byAgent = Object.fromEntries(critiques.map((x) => [x.args[2], x.text]))
    expect(byAgent.ui).toContain('WK-ANSWER')
    expect(byAgent.ui).toContain('PS-ANSWER')
    expect(byAgent.ui).not.toContain('UI-ANSWER')
    expect(byAgent.wk).not.toContain('WK-ANSWER')
    expect(byAgent.ps).not.toContain('PS-ANSWER')
    for (const text of Object.values(byAgent)) {
      for (const m of ['ui', 'wk', 'ps']) {
        expect(text).not.toContain(`@${m}`)
        expect(text).not.toContain(displayName(m))
      }
    }
  })

  it('answer starts fresh, critique resumes it', async () => {
    scripts = { ui: [{ text: 'a1' }, { text: 'c1' }, { text: 'a2' }] }
    synthAnswer = async () => 'FINAL-ONE'
    const c = await room()
    await ask(c.id, 'first?')
    const answer = calls.find((x) => x.args[2] === 'ui')!
    const critique = calls.filter((x) => x.args[2] === 'ui')[1]
    expect(resumeOf(answer)).toBeUndefined()
    expect(resumeOf(critique)).toBe('s-ui-1')
    const before = calls.length
    await ask(c.id, 'second?')
    const round2 = calls.slice(before).filter((x) => x.args[2] === 'ui')[0]
    expect(resumeOf(round2)).toBeUndefined()
    expect(round2.text).toContain('FINAL-ONE')
    expect(round2.text).toContain('second?')
    // The first round's own text is not carried over.
    expect(round2.text).not.toContain('first?')
  })

  it('a failed answer does not stop the round', async () => {
    scripts = { ui: [failing] }
    const c = await room()
    await ask(c.id)
    // Three answers, then all three critique: the failed member too, from a fresh session.
    expect(calls).toHaveLength(6)
    const uiCritique = calls.slice(3).find((x) => x.args[2] === 'ui')!
    expect(resumeOf(uiCritique)).toBeUndefined()
    expect(uiCritique.text).toContain('wk says')
    expect(uiCritique.text).toContain('ps says')
    expect(synth).toHaveLength(1)
    expect(synth[0].entries.find((e) => e.name === 'ui')).toMatchObject({ answer: null, critique: 'ui says' })
    const items = await store.loadItems(c.id)
    const err = items.find((i) => i.type === 'error' && i.text === 'boom')!
    expect(stampOf(err)).toMatchObject({ phase: 'answer' })
    // The error names its member, so the thread can tie it to the right entry once the turn's id is gone.
    expect(err).toMatchObject({ agent: 'ui' })
    expect('turn' in err).toBe(false)
    expect(assistants(items).some((i) => i.council?.phase === 'final')).toBe(true)
    expect(turnEnds.find((e) => e.agent === 'ui' && e.outcome === 'error')).toBeDefined()
  })

  it('one answer skips critique', async () => {
    scripts = { ui: [failing], wk: [failing] }
    const c = await room()
    await ask(c.id)
    expect(calls).toHaveLength(3)
    expect(synth).toHaveLength(1)
    expect(synth[0].entries.filter((e) => e.answer !== null).map((e) => e.name)).toEqual(['ps'])
    expect(synth[0].entries.every((e) => e.critique === null)).toBe(true)
  })

  it('no answers → error', async () => {
    scripts = { ui: [failing], wk: [failing], ps: [failing] }
    const c = await room()
    await ask(c.id)
    expect(calls).toHaveLength(3)
    expect(synth).toHaveLength(0)
    const items = await store.loadItems(c.id)
    const err = items.find((i) => i.type === 'error' && i.text === COUNCIL_TEXT.noAnswers)!
    expect(err).toBeDefined()
    expect(stampOf(err)).toMatchObject({ phase: 'final' })
  })

  it('a failed final call is an error item', async () => {
    synthAnswer = async () => null
    const c = await room()
    await ask(c.id)
    const items = await store.loadItems(c.id)
    const err = items.find((i) => i.type === 'error' && i.text === COUNCIL_TEXT.finalFailed)!
    expect(stampOf(err)).toMatchObject({ phase: 'final' })
  })

  it('stop during critique ends the round', async () => {
    scripts = { ui: [{}, { hang: true }], wk: [{}, { hang: true }], ps: [{}, { hang: true }] }
    const c = await room()
    await groups.send(c.id, 'Which database?')
    await until(() => calls.length === 6, 'the critiques to start')
    chats.stop(c.id)
    await idle(c.id)
    expect(synth).toHaveLength(0)
    const items = await store.loadItems(c.id)
    const stopped = items.filter((i) => i.type === 'notice' && i.kind === 'stopped')
    expect(stopped).toHaveLength(1)
    expect(stampOf(stopped[0])).toMatchObject({ phase: 'critique' })
    expect(items.some((i) => 'turn' in i && i.turn !== undefined)).toBe(false)
    expect((await metaOf(c.id)).inFlight).toBe(false)
  })

  it('stop during the final call cancels it', async () => {
    synthAnswer = () => new Promise(() => {})
    const c = await room()
    await groups.send(c.id, 'Which database?')
    await until(() => synth.length === 1, 'the final call')
    chats.stop(c.id)
    await idle(c.id)
    expect(synth[0].signal.aborted).toBe(true)
    const items = await store.loadItems(c.id)
    expect(items.filter((i) => i.type === 'notice' && i.kind === 'stopped')).toHaveLength(1)
    expect(stampOf(items.find((i) => i.type === 'notice' && i.kind === 'stopped')!)).toMatchObject({ phase: 'final' })
    expect(items.some((i) => i.type === 'error')).toBe(false)
  })

  it('pause after the answers starts no critique and lands paused', async () => {
    scripts = { ui: [{ hang: true }] }
    const c = await room()
    await groups.send(c.id, 'Which database?')
    await until(() => calls.length === 3, 'the answers to start')
    await store.update(c.id, { pause: 'pausing', held: true })
    expect(groups.requestPause(c.id)).toBe(true)
    live[0].finish()
    await idle(c.id)
    expect(calls).toHaveLength(3)
    expect(synth).toHaveLength(0)
    const meta = await metaOf(c.id)
    expect(meta.pause).toBe('paused')
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ type: 'notice', kind: 'userPaused' })
  })

  it('a second question waits for the first round', async () => {
    scripts = { ui: [{ hang: true }] }
    const queue = new TaskQueue({ store, chats, groups, files, push: (p) => pushes.push(p), now: () => 1000 + n, newId: () => `x${++n}` })
    chatDeps.onIdle = (id) => {
      idled.push(id)
      queue.idle(id)
    }
    const c = await room()
    await queue.submit(c.id, 'first?', [])
    await until(() => calls.length === 3, 'round one to start')
    await queue.submit(c.id, 'second?', [])
    expect((await metaOf(c.id)).tasks).toHaveLength(1)
    expect(calls).toHaveLength(3)
    live[0].finish()
    await until(() => synth.length === 2, 'both rounds')
    await idle(c.id)
    await sleep(20)
    const items = await store.loadItems(c.id)
    const users = items.filter((i) => i.type === 'user')
    expect(users.map((u) => u.type === 'user' && u.text)).toEqual(['first?', 'second?'])
    const finals = assistants(items).filter((i) => i.council?.phase === 'final')
    expect(finals.map((f) => f.council!.round)).toEqual(users.map((u) => u.id))
  })
})

describe('CouncilService round end', () => {
  it('fires once, for the final answer, not per member turn', async () => {
    const c = await room()
    await ask(c.id)
    expect(turnEnds).toHaveLength(6)
    expect(roundEnds).toEqual([{ chatId: c.id, outcome: 'ok', reply: 'the final answer' }])
  })

  it('reports an error outcome when no member could answer, and nothing for a Stop', async () => {
    scripts = { ui: [failing], wk: [failing], ps: [failing] }
    const c = await room()
    await ask(c.id)
    expect(roundEnds).toEqual([{ chatId: c.id, outcome: 'error', reply: '' }])
    roundEnds = []
    scripts = { ui: [{ hang: true }] }
    await groups.send(c.id, 'again?')
    await until(() => calls.length === 6, 'the answers to start')
    chats.stop(c.id)
    await idle(c.id)
    expect(roundEnds).toEqual([])
  })
})

describe('CouncilService rename', () => {
  it('a rename mid-round is followed by items, group state and later phases', async () => {
    scripts = { ui: [{ hang: true }] }
    const c = await room()
    await groups.send(c.id, 'Which database?')
    await until(() => calls.length === 3, 'the answers to start')
    // wk has answered by now (its items carry its name); ui still works.
    await until(
      () => pushes.some((p) => p.kind === 'items' && p.items.some((i) => i.type === 'assistant' && i.agent === 'wk')),
      'wk to answer'
    )
    // Its turn end lands a tick after its items; wait so the rename can't come between them.
    await until(() => turnEnds.some((e) => e.agent === 'wk'), 'wk turn to end')
    const endsBefore = turnEnds.length
    // As app.ts renames: running rooms first, then the stored chats.
    council.renameAgent('wk', 'w2')
    chats.renameAgent('wk', 'w2')
    await store.renameAgent('wk', 'w2')
    live[0].finish()
    await idle(c.id)
    // The critiques ran on the new name, and no turn asked for the old agent again.
    expect(
      calls
        .slice(3)
        .map((x) => x.args[2])
        .sort()
    ).toEqual(['ps', 'ui', 'w2'])
    const meta = await metaOf(c.id)
    expect(Object.keys(meta.group.sessions).sort()).toEqual(['ps', 'ui', 'w2'])
    expect(meta.group.members).toContain('w2')
    expect(meta.group.members).not.toContain('wk')
    expect(Object.keys(meta.group.sessionEngines ?? {})).not.toContain('wk')
    const items = await store.loadItems(c.id)
    for (const i of items) {
      if ('agent' in i) expect(i.agent).not.toBe('wk')
      expect(i.end?.agent).not.toBe('wk')
    }
    expect(assistants(items).filter((i) => i.agent === 'w2')).toHaveLength(2)
    expect(items.some((i) => i.type === 'error')).toBe(false)
    expect(synth[0].entries.map((e) => e.name)).toContain('w2')
    // Turns that end after the rename report the new name.
    expect(turnEnds.slice(endsBefore).some((e) => e.agent === 'wk')).toBe(false)
  })
})

describe('CouncilService refusals', () => {
  it('auto message refused', async () => {
    const c = await room()
    await groups.send(c.id, 'from a routine', [], undefined, undefined, undefined, undefined, undefined, true)
    await sleep(20)
    expect(calls).toHaveLength(0)
    const items = await store.loadItems(c.id)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ type: 'notice', text: COUNCIL_TEXT.autoRefused })
    expect(chats.isRunning(c.id)).toBe(false)
  })

  it('resume refused', async () => {
    const c = await room()
    await store.updateGroup(c.id, (g) => ({ ...g, paused: { members: ['ui'], queue: [] } }))
    await groups.resume(c.id)
    expect(calls).toHaveLength(0)
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ type: 'notice', text: COUNCIL_TEXT.resumeRefused })
    expect((await metaOf(c.id)).group.paused).toBeUndefined()
  })

  it('rerun refused', async () => {
    const c = await room()
    await ask(c.id)
    const user = (await store.loadItems(c.id)).find((i) => i.type === 'user')!
    await expect(groups.rerun(c.id, user.id, null)).rejects.toThrow(COUNCIL_TEXT.resend)
  })

  it('compact refused', async () => {
    const c = await room()
    await expect(groups.compact(c.id, 'ui', '')).rejects.toThrow(COUNCIL_TEXT.compact)
  })
})

describe('normal room', () => {
  it('still asks the moderator', async () => {
    const c = await store.createGroup(['ui', 'wk'], dir)
    await groups.send(c.id, 'hello')
    await idle(c.id)
    expect(moderated).toBeGreaterThan(0)
    expect(synth).toHaveLength(0)
  })
})

it('private councils omit private text and send ordinary text', async () => {
  const secret = await room()
  await store.update(secret.id, { private: true })
  await expect(ask(secret.id, 'secret-unique-council')).rejects.toThrow('This chat is private')
  const ordinary = await room()
  await ask(ordinary.id, 'ordinary-unique-council')
  expect(JSON.stringify([...calls, ...synth])).not.toContain('secret-unique-council')
  expect(JSON.stringify([...calls, ...synth])).toContain('ordinary-unique-council')
})
