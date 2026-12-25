import { describe, expect, it } from 'vitest'
import { CommandResolver } from '../../src/core/chat/commandResolver'
import type { AgentCommand } from '@zumibot/shared/commands'
import { rememberPrompt } from '@zumibot/shared/remember'
import { GOAL_EMPTY, GOAL_ROOM, goalPrompt } from '@zumibot/shared/reachGoal'
import type { SwitchEngine } from '@zumibot/shared/engine'
import type { CommandEngine } from '@zumibot/shared/engineCommands'
import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'

const check: AgentCommand = { name: 'check', description: 'c', prompt: 'Use check on $ARGUMENTS' }
const fix: AgentCommand = { name: 'fix', description: 'f', prompt: 'Fix $ARGUMENTS' }

// What the resolver asked the engine list, per call: a hand-typed name asks cache-only, a pick does not.
let asked: Array<{ agent: string; cachedOnly: boolean; engine?: SwitchEngine }> = []

type EngineAnswer = { engine: CommandEngine; rows: { name: string }[] } | null

const agentRow = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  memory: 'user',
  ...extra
})
const agentsWithMemory: Record<string, AgentSummary> = { wk: agentRow('wk'), rv: agentRow('rv') }

function setup(
  map: Record<string, AgentCommand[]> = { wk: [check, fix], rv: [check] },
  items: ChatItem[] = [],
  engineOf: (agent: string, folder: string) => EngineAnswer = () => null,
  agents: Record<string, AgentSummary> = agentsWithMemory
) {
  asked = []
  const metas: Record<string, unknown> = {
    single: { id: 'single', agentName: 'wk', cwd: '/proj' },
    switched: { id: 'switched', agentName: 'wk', cwd: '/proj', engine: 'codex' },
    onAgy: { id: 'onAgy', agentName: 'wk', cwd: '/proj', engine: 'agy' },
    held: { id: 'held', agentName: 'wk', cwd: '/proj', engine: 'codex', engineReturn: { at: 1, once: true } },
    returning: { id: 'returning', agentName: 'wk', cwd: '/proj', engine: 'codex', engineReturn: { at: 1 } },
    room: { id: 'room', agentName: '', group: { members: ['wk', 'rv'] } }
  }
  return new CommandResolver({
    store: {
      get: async (id: string) => (metas[id] ?? null) as ChatMeta | null,
      loadItems: async () => items
    },
    commandsOf: async (agent) => {
      if (!(agent in map)) throw new Error('gone')
      return map[agent]
    },
    agentOf: async (agent) => agents[agent],
    engineCommandsOf: async (agent, folder, o) => {
      asked.push({ agent, cachedOnly: o?.cachedOnly === true, ...(o?.engine ? { engine: o.engine } : {}) })
      return engineOf(agent, folder)
    }
  })
}

const userItem = (id: string, text: string, command?: { agent: string; name: string; prompt: string; engine?: CommandEngine }) =>
  ({ type: 'user', id, text, ts: 1, command }) as ChatItem

describe('CommandResolver', () => {
  it('single chat resolves a hand-typed command', async () => {
    expect(await setup().forSend('single', '/check L')).toEqual({ agent: 'wk', name: 'check', prompt: 'Use check on L' })
  })

  it('unknown and uppercase names stay plain', async () => {
    const r = setup()
    // A spaced name is no leading command, but it is one written in the text (see below).
    expect(await r.forSend('single', ' /check L')).toMatchObject({ name: 'check', prompt: 'Use check on L' })
    for (const t of ['/nope L', '/Check L']) expect(await r.forSend('single', t)).toBeUndefined()
  })

  it('room: unique owner resolves without a pick', async () => {
    expect(await setup().forSend('room', '/fix L')).toMatchObject({ agent: 'wk', name: 'fix' })
  })

  it('room: duplicate name without a pick is refused', async () => {
    await expect(setup().forSend('room', '/check L')).rejects.toThrow('Several members have /check (Wk, Rv): pick one from the / menu')
  })

  it('room: a pick chooses the owner', async () => {
    expect(await setup().forSend('room', '/check L', { agent: 'rv', name: 'check' })).toMatchObject({ agent: 'rv' })
  })

  it('a pick for an agent outside the chat is refused', async () => {
    const r = setup({ wk: [check], rv: [check], other: [check] })
    await expect(r.forSend('room', '/check L', { agent: 'other', name: 'check' })).rejects.toThrow('Other is not in this chat')
    // a pick for another name is still ignored
    expect(await r.forSend('single', '/check L', { agent: 'other', name: 'fix' })).toMatchObject({ agent: 'wk' })
  })

  it('a stale pick is refused', async () => {
    const r = setup({ wk: [check, fix], rv: [] })
    await expect(r.forSend('room', '/check L', { agent: 'rv', name: 'check' })).rejects.toThrow('Rv has no /check command any more')
  })

  it('a failing commandsOf counts as no commands', async () => {
    expect(await setup({ rv: [check] }).forSend('room', '/check L')).toMatchObject({ agent: 'rv' })
  })

  it('resend falls back to the saved prompt', async () => {
    const saved = { agent: 'wk', name: 'check', prompt: 'old' }
    const r = setup({ wk: [] }, [userItem('u1', '/check L', saved)])
    expect(await r.forRerun('single', 'u1', null)).toEqual(saved)
  })

  it('edit re-resolves and keeps the room pick', async () => {
    const r = setup(undefined, [userItem('u1', '/check L', { agent: 'rv', name: 'check', prompt: 'old' })])
    expect(await r.forRerun('room', 'u1', '/check M')).toEqual({ agent: 'rv', name: 'check', prompt: 'Use check on M' })
  })

  it('edit to another command takes the menu pick, in a room where several members have the name', async () => {
    const r = setup(undefined, [userItem('u1', 'plain text')])
    await expect(r.forRerun('room', 'u1', '/check M')).rejects.toThrow('Several members have /check')
    expect(await r.forRerun('room', 'u1', '/check M', { agent: 'rv', name: 'check' })).toEqual({
      agent: 'rv',
      name: 'check',
      prompt: 'Use check on M'
    })
  })

  it('edit prefers the menu pick over the old command agent', async () => {
    const r = setup(undefined, [userItem('u1', '/check L', { agent: 'rv', name: 'check', prompt: 'old' })])
    expect(await r.forRerun('room', 'u1', '/check M', { agent: 'wk', name: 'check' })).toEqual({
      agent: 'wk',
      name: 'check',
      prompt: 'Use check on M'
    })
  })

  it('edit with a menu pick that no longer holds is refused, not retried without it', async () => {
    const r = setup({ wk: [check], rv: [] }, [userItem('u1', '/check L', { agent: 'wk', name: 'check', prompt: 'old' })])
    await expect(r.forRerun('room', 'u1', '/check M', { agent: 'rv', name: 'check' })).rejects.toThrow('Rv has no /check command any more')
  })

  it('resend of a plain message stays plain after the agent gains the command', async () => {
    const r = setup(undefined, [userItem('u1', '/check x')])
    expect(await r.forRerun('single', 'u1', null)).toBeUndefined()
  })

  it('edit after the agent lost the command resolves to plain text', async () => {
    const r = setup({ wk: [] }, [userItem('u1', '/check A', { agent: 'wk', name: 'check', prompt: 'old' })])
    expect(await r.forRerun('single', 'u1', '/check B')).toBeUndefined()
  })

  it('room edit whose owner left resolves to the remaining unique owner', async () => {
    const r = setup({ wk: [check], rv: [] }, [userItem('u1', '/check A', { agent: 'gone', name: 'check', prompt: 'old' })])
    expect(await r.forRerun('room', 'u1', '/check B')).toMatchObject({ agent: 'wk', prompt: 'Use check on B' })
  })

  it('edit that retries into an ambiguous name still throws', async () => {
    const r = setup(undefined, [userItem('u1', '/check A', { agent: 'gone', name: 'check', prompt: 'old' })])
    await expect(r.forRerun('room', 'u1', '/check B')).rejects.toThrow('Several members have /check')
  })

  it('a missing user item resolves to nothing', async () => {
    expect(await setup().forRerun('single', 'nope', null)).toBeUndefined()
  })

  describe('/todo', () => {
    const day: AgentCommand = { name: 'day', description: 'd', prompt: 'Plan $ARGUMENTS', todos: true }

    it('a flagged command carries todos: true, an unflagged one does not', async () => {
      const r = setup({ wk: [day, check] })
      expect(await r.forSend('single', '/day today')).toEqual({ agent: 'wk', name: 'day', prompt: 'Plan today', todos: true })
      expect('todos' in (await r.forSend('single', '/check L'))!).toBe(false)
    })

    it("a command's model goes on the sent command; an invalid one does not", async () => {
      const card: AgentCommand = { name: 'card', description: 'd', prompt: 'Card $ARGUMENTS', model: 'sonnet' }
      const odd: AgentCommand = { name: 'odd', description: 'd', prompt: 'Odd', model: 'gpt' }
      const r = setup({ wk: [card, odd, check] })
      expect(await r.forSend('single', '/card x')).toEqual({ agent: 'wk', name: 'card', prompt: 'Card x', model: 'sonnet' })
      expect('model' in ((await r.forSend('single', '/check L')) ?? {})).toBe(false)
    })

    it('edit resolves the command after /todo, and keeps the old pick for it', async () => {
      const r = setup(undefined, [userItem('u1', '/todo /check L', { agent: 'rv', name: 'check', prompt: 'old' })])
      expect(await r.forRerun('room', 'u1', '/todo /check M')).toEqual({ agent: 'rv', name: 'check', prompt: 'Use check on M' })
    })

    it('resend falls back to the saved command and a bare /todo stays plain', async () => {
      const saved = { agent: 'wk', name: 'check', prompt: 'old' }
      expect(await setup({ wk: [] }, [userItem('u1', '/todo /check L', saved)]).forRerun('single', 'u1', null)).toEqual(saved)
      expect(await setup(undefined, [userItem('u1', '/todo plan', undefined)]).forRerun('single', 'u1', '/todo plan')).toBeUndefined()
    })

    it('resend re-resolves the command after /todo with the same pick', async () => {
      const r = setup(undefined, [userItem('u1', '/todo /check L', { agent: 'rv', name: 'check', prompt: 'old' })])
      expect(await r.forRerun('room', 'u1', null)).toEqual({ agent: 'rv', name: 'check', prompt: 'Use check on L' })
    })

    it('a routine never resolves /todo or a command behind it', async () => {
      const r = setup()
      expect(await r.forRoutine('single', '/todo /check {{body.pr}}', '/todo /check 42')).toBeUndefined()
      expect(await r.forRoutine('single', '/todo {{body.x}}', '/todo plan')).toBeUndefined()
    })
  })

  describe('a command written anywhere in the text', () => {
    it('single chat: the first command the agent owns runs, the text without it as its arguments', async () => {
      expect(await setup().forSend('single', 'Run /check to see the login page')).toEqual({
        agent: 'wk',
        name: 'check',
        prompt: 'Use check on Run to see the login page'
      })
      expect(await setup().forSend('single', '@wk /fix the build')).toEqual({ agent: 'wk', name: 'fix', prompt: 'Fix @wk the build' })
    })

    it('carries the command model and to-do flag', async () => {
      const card: AgentCommand = { name: 'card', description: 'c', prompt: 'Card: $ARGUMENTS', model: 'sonnet', todos: true }
      expect(await setup({ wk: [card] }).forSend('single', 'please /card make one')).toEqual({
        agent: 'wk',
        name: 'card',
        prompt: 'Card: please make one',
        model: 'sonnet',
        todos: true
      })
    })

    it('a path, code, an unknown name or a word glued to the slash stay text', async () => {
      const r = setup()
      expect(await r.forSend('single', 'look at /etc/hosts')).toBeUndefined()
      expect(await r.forSend('single', 'type `/check` to run it')).toBeUndefined()
      expect(await r.forSend('single', 'and/check this')).toBeUndefined()
      expect(await r.forSend('single', 'an /unknown word')).toBeUndefined()
    })

    it('an unknown leading name still finds a later command', async () => {
      expect(await setup().forSend('single', '/nope then /fix it')).toMatchObject({ name: 'fix', prompt: 'Fix /nope then it' })
    })

    it('room: one owner runs it; a name several members own stays text', async () => {
      const r = setup()
      expect(await r.forSend('room', 'go /fix it')).toMatchObject({ agent: 'wk', name: 'fix' })
      expect(await r.forSend('room', 'go /check it')).toBeUndefined()
    })

    it('anywhere: false resolves only a leading command', async () => {
      expect(await setup().forSend('single', 'Run /check now', undefined, { anywhere: false })).toBeUndefined()
      expect(await setup().forRoutine('single', 'Summarize {{x}}', 'Summarize /check this')).toBeUndefined()
    })
  })

  describe('forRoutine', () => {
    it("resolves the saved prompt's command, with the filled-in text as its arguments", async () => {
      expect(await setup().forRoutine('single', '/check {{body.pr}}', '/check 42')).toEqual({
        agent: 'wk',
        name: 'check',
        prompt: 'Use check on 42'
      })
    })

    it('a command only a webhook field put at the start stays plain text', async () => {
      const r = setup()
      expect(await r.forRoutine('single', '{{body.text}}', '/fix everything')).toBeUndefined()
      expect(await r.forRoutine('single', '{{body.text}} later', '/check x later')).toBeUndefined()
    })

    it('a plain prompt and an unknown name stay plain', async () => {
      const r = setup()
      expect(await r.forRoutine('single', 'Summarize', 'Summarize')).toBeUndefined()
      expect(await r.forRoutine('single', '/nope x', '/nope x')).toBeUndefined()
    })

    it('room: the saved pick chooses between members with the same name', async () => {
      const r = setup()
      expect(await r.forRoutine('room', '/check L', '/check L', { agent: 'rv', name: 'check' })).toMatchObject({ agent: 'rv' })
      await expect(r.forRoutine('room', '/check L', '/check L')).rejects.toThrow('Several members have /check')
    })

    it('a pick gone stale falls back to the name, and only a real ambiguity is refused', async () => {
      // rv left the room's commands: wk is the one owner left.
      expect(await setup({ wk: [check], rv: [] }).forRoutine('room', '/check L', '/check L', { agent: 'rv', name: 'check' })).toMatchObject(
        { agent: 'wk' }
      )
      // A member outside the room, while two inside have the name.
      const both = setup({ wk: [check], rv: [check], gone: [check] })
      await expect(both.forRoutine('room', '/check L', '/check L', { agent: 'gone', name: 'check' })).rejects.toThrow(
        'Several members have /check'
      )
      // The agent lost it and nobody else has it: plain text, as a hand-typed unknown name.
      expect(await setup({ wk: [], rv: [] }).forRoutine('room', '/check L', '/check L', { agent: 'wk', name: 'check' })).toBeUndefined()
    })

    it("a pick for another name than the prompt's is ignored", async () => {
      expect(await setup().forRoutine('single', '/check L', '/check L', { agent: 'rv', name: 'fix' })).toMatchObject({
        agent: 'wk',
        name: 'check'
      })
    })
  })

  describe('engine commands', () => {
    const claude = (...names: string[]): EngineAnswer => ({ engine: 'claude', rows: names.map((name) => ({ name })) })
    const codex = (...names: string[]): EngineAnswer => ({ engine: 'codex', rows: names.map((name) => ({ name })) })
    const goal: AgentCommand = { name: 'goal', description: 'g', prompt: 'Own goal $ARGUMENTS' }

    it('a Claude pick sends the text as given, even over an agent command of the same name', async () => {
      const calls: [string, string][] = []
      const r = setup({ wk: [goal] }, [], (a, f) => (calls.push([a, f]), claude('goal')))
      expect(await r.forSend('single', '/goal ship it', { agent: 'wk', name: 'goal', engine: 'claude' })).toEqual({
        agent: 'wk',
        name: 'goal',
        prompt: '/goal ship it',
        engine: 'claude'
      })
      expect(calls).toEqual([]) // the CLI decides; no list check
    })

    it('a Codex pick sends $name args when the skill is listed, and is refused when it is gone', async () => {
      const pick = { agent: 'wk', name: 'pdf', engine: 'codex' as const }
      expect(await setup(undefined, [], () => codex('pdf')).forSend('single', '/pdf read a.pdf', pick)).toEqual({
        agent: 'wk',
        name: 'pdf',
        prompt: '$pdf read a.pdf',
        engine: 'codex'
      })
      expect(await setup(undefined, [], () => codex('pdf')).forSend('single', '/pdf', pick)).toMatchObject({ prompt: '$pdf' })
      await expect(setup(undefined, [], () => codex('other')).forSend('single', '/pdf read a.pdf', pick)).rejects.toThrow(
        'Codex has no $pdf skill any more'
      )
      await expect(setup(undefined, [], () => null).forSend('single', '/pdf read a.pdf', pick)).rejects.toThrow(
        'Codex has no $pdf skill any more'
      )
    })

    it('an engine pick is refused in a room, and for an agent outside the chat', async () => {
      const r = setup(undefined, [], () => claude('goal'))
      await expect(r.forSend('room', '/goal x', { agent: 'wk', name: 'goal', engine: 'claude' })).rejects.toThrow(
        'Engine commands run only in a single chat'
      )
      await expect(r.forSend('single', '/goal x', { agent: 'rv', name: 'goal', engine: 'claude' })).rejects.toThrow(
        'Rv is not in this chat'
      )
    })

    it('an engine pick for another name than the text is ignored', async () => {
      const r = setup(undefined, [], () => null)
      expect(await r.forSend('single', '/check L', { agent: 'wk', name: 'goal', engine: 'claude' })).toEqual({
        agent: 'wk',
        name: 'check',
        prompt: 'Use check on L'
      })
      expect(await r.forSend('single', 'plain', { agent: 'wk', name: 'goal', engine: 'claude' })).toBeUndefined()
    })

    it('a hand-typed engine command resolves only when the list has it', async () => {
      const calls: [string, string][] = []
      const r = setup(undefined, [], (a, f) => (calls.push([a, f]), claude('superpowers:brainstorming')))
      expect(await r.forSend('single', '/superpowers:brainstorming x')).toEqual({
        agent: 'wk',
        name: 'superpowers:brainstorming',
        prompt: '/superpowers:brainstorming x',
        engine: 'claude'
      })
      expect(calls).toEqual([['wk', '/proj']])
      expect(await r.forSend('single', '/superpowers:other x')).toBeUndefined()
      expect(await setup(undefined, [], () => null).forSend('single', '/superpowers:brainstorming x')).toBeUndefined()
    })

    it('a hand-typed name asks the list cache-only; a Codex pick does not', async () => {
      await setup(undefined, [], () => claude('goal')).forSend('single', '/goal x')
      expect(asked).toEqual([{ agent: 'wk', cachedOnly: true }])
      const r = setup(undefined, [], () => codex('pdf'))
      await r.forSend('single', '/pdf a', { agent: 'wk', name: 'pdf', engine: 'codex' })
      expect(asked).toEqual([{ agent: 'wk', cachedOnly: false }])
    })

    it('a chat running on Codex resolves a Codex skill and does not send a Claude command as text', async () => {
      const r = setup(undefined, [], () => codex('pdf'))
      expect(await r.forSend('switched', '/pdf a.pdf')).toEqual({
        agent: 'wk',
        name: 'pdf',
        prompt: '$pdf a.pdf',
        engine: 'codex'
      })
      expect(asked).toEqual([{ agent: 'wk', cachedOnly: false, engine: 'codex' }])
      await expect(r.forSend('switched', '/goal x', { agent: 'wk', name: 'goal', engine: 'claude' })).rejects.toThrow(
        'not available while this chat runs on Codex'
      )
      expect(await setup({ wk: [] }, [], () => claude('goal')).forSend('switched', '/goal x')).toBeUndefined()
    })

    it('a chat moved to Antigravity asks for its rows and never sends a Claude command as text', async () => {
      // Antigravity has no rows of its own: the list answers null for it.
      const r = setup(undefined, [], () => null)
      expect(await r.forSend('onAgy', '/goal x')).toBeUndefined()
      expect(asked).toEqual([{ agent: 'wk', cachedOnly: true, engine: 'agy' }])
      await expect(r.forSend('onAgy', '/goal x', { agent: 'wk', name: 'goal', engine: 'claude' })).rejects.toThrow(
        'not available while this chat runs on Antigravity'
      )
      // A list still answered for Claude (a stale cache) never makes the text a Claude command there.
      expect(await setup({ wk: [] }, [], () => claude('goal')).forSend('onAgy', '/goal x')).toBeUndefined()
    })

    it('a chat whose return to Claude is due does not send a Codex skill, even while engine is still Codex', async () => {
      const r = setup(undefined, [], () => codex('pdf'))
      expect(await r.forSend('returning', '/pdf a.pdf')).toBeUndefined()
      await expect(r.forSend('returning', '/pdf a.pdf', { agent: 'wk', name: 'pdf', engine: 'codex' })).rejects.toThrow(
        'once this chat returns to Claude'
      )
      expect(await setup(undefined, [], () => codex('pdf')).forSend('held', '/pdf a.pdf')).toMatchObject({
        prompt: '$pdf a.pdf',
        engine: 'codex'
      })
    })

    it('a hand-typed Codex skill becomes $name', async () => {
      expect(await setup(undefined, [], () => codex('pdf')).forSend('single', '/pdf a.pdf')).toEqual({
        agent: 'wk',
        name: 'pdf',
        prompt: '$pdf a.pdf',
        engine: 'codex'
      })
    })

    it("the agent's own command wins over an engine row when nothing was picked", async () => {
      const r = setup({ wk: [check] }, [], () => claude('check', 'review'))
      expect(await r.forSend('single', '/check L')).toEqual({ agent: 'wk', name: 'check', prompt: 'Use check on L' })
      expect(await r.forSend('single', '/review')).toMatchObject({ engine: 'claude' })
    })

    it('a room never gets an engine command from typing', async () => {
      expect(await setup(undefined, [], () => claude('goal')).forSend('room', '/goal x')).toBeUndefined()
    })

    it('a failing engine list leaves the text plain', async () => {
      const r = new CommandResolver({
        store: { get: async () => ({ id: 's', agentName: 'wk', cwd: '/p' }) as ChatMeta, loadItems: async () => [] },
        commandsOf: async () => [],
        agentOf: async () => undefined,
        engineCommandsOf: async () => null
      })
      expect(await r.forSend('s', '/goal x')).toBeUndefined()
    })

    it('resend keeps engine: codex, re-checked against the list, and falls back to the stored command', async () => {
      const saved = { agent: 'wk', name: 'pdf', prompt: '$pdf a', engine: 'codex' as const }
      const items = [userItem('u1', '/pdf a', saved)]
      expect(await setup(undefined, items, () => codex('pdf')).forRerun('single', 'u1', null)).toEqual(saved)
      expect(await setup(undefined, items, () => codex('other')).forRerun('single', 'u1', null)).toEqual(saved)
    })

    it('edit of an engine command re-resolves it with the stored engine', async () => {
      const saved = { agent: 'wk', name: 'pdf', prompt: '$pdf a', engine: 'codex' as const }
      const r = setup(undefined, [userItem('u1', '/pdf a', saved)], () => codex('pdf'))
      expect(await r.forRerun('single', 'u1', '/pdf b')).toEqual({ agent: 'wk', name: 'pdf', prompt: '$pdf b', engine: 'codex' })
    })

    it('resend of a namespaced Claude command keeps its name', async () => {
      const saved = { agent: 'wk', name: 'superpowers:brainstorming', prompt: '/superpowers:brainstorming a', engine: 'claude' as const }
      const r = setup(undefined, [userItem('u1', '/superpowers:brainstorming a', saved)], () => null)
      expect(await r.forRerun('single', 'u1', null)).toEqual(saved)
    })
  })

  describe('built-in /remember', () => {
    const remembered = (args: string) => ({ agent: 'wk', name: 'remember', prompt: rememberPrompt(args), builtin: true })

    it('resolves in a single chat to the built-in prompt', async () => {
      expect(await setup().forSend('single', '/remember I use pnpm')).toEqual(remembered('I use pnpm'))
      expect(await setup().forSend('single', '/remember')).toEqual(remembered(''))
    })

    it('wins over an agent command of the same name, and ignores a pick', async () => {
      const own: AgentCommand = { name: 'remember', description: 'r', prompt: 'Own $ARGUMENTS' }
      const r = setup({ wk: [own], rv: [] })
      expect(await r.forSend('single', '/remember x')).toEqual(remembered('x'))
      expect(await r.forSend('single', '/remember x', { agent: 'wk', name: 'remember' })).toEqual(remembered('x'))
    })

    it('other names that only start with remember stay plain', async () => {
      expect(await setup().forSend('single', '/remembered x')).toBeUndefined()
    })

    it('is refused in a room, without memory and for a remote agent', async () => {
      await expect(setup().forSend('room', '/remember x')).rejects.toThrow('Use /remember in a chat with one agent')
      const off = setup(undefined, [], () => null, { wk: agentRow('wk', { memory: undefined }) })
      await expect(off.forSend('single', '/remember x')).rejects.toThrow('Wk has no memory')
      const remote = setup(undefined, [], () => null, { wk: agentRow('wk', { provider: 'ag-ui' }) })
      await expect(remote.forSend('single', '/remember x')).rejects.toThrow("This agent can't keep memories")
    })

    it('stays plain text in a routine run', async () => {
      expect(await setup().forRoutine('single', '/remember x', '/remember x')).toBeUndefined()
    })

    it('resend keeps the stored prompt after the agent lost its memory', async () => {
      const saved = remembered('x')
      const r = setup(undefined, [userItem('u1', '/remember x', saved)], () => null, { wk: agentRow('wk', { memory: undefined }) })
      expect(await r.forRerun('single', 'u1', null)).toEqual(saved)
    })
  })

  describe('built-in /reach-goal', () => {
    it('resolves in a single chat to the goal prompt, over an agent command of that name', async () => {
      const goal = { agent: 'wk', name: 'reach-goal', prompt: goalPrompt('all tests pass'), builtin: true }
      expect(await setup().forSend('single', '/reach-goal all tests pass')).toEqual(goal)
      const own: AgentCommand = { name: 'reach-goal', description: 'r', prompt: 'Own' }
      expect(await setup({ wk: [own], rv: [] }).forSend('single', '/reach-goal all tests pass')).toEqual(goal)
    })

    it('is refused with no goal and in a room, and stays plain in a routine run', async () => {
      await expect(setup().forSend('single', '/reach-goal')).rejects.toThrow(GOAL_EMPTY)
      await expect(setup().forSend('room', '/reach-goal x')).rejects.toThrow(GOAL_ROOM)
      expect(await setup().forRoutine('single', '/reach-goal x', '/reach-goal x')).toBeUndefined()
    })
  })
})
