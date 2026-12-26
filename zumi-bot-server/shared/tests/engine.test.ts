import { expect, test } from 'vitest'
import {
  AGUI_REFUSALS,
  AGY_REFUSALS,
  bridgeRefusal,
  byEngine,
  capRefusal,
  chatEngine,
  CODEX_REFUSALS,
  commentAskRefusal,
  engineCaps,
  engineOfAgent,
  ENGINE_LABEL,
  ENGINES,
  GROK_REFUSALS,
  isolationRefusal,
  markEngine,
  withChatEngine,
  parseProvider,
  providerOf,
  roomRefusal,
  sessionMark,
  spendCapRefusal,
  todoRefusal,
  unguardedNoticeText
} from '@zumibot/shared/engine'
import { modelFits } from '@zumibot/shared/chatModel'
import { NOTICE_TEXT, type AgentSummary } from '@zumibot/shared/types'

const agent = (name: string, provider?: 'codex' | 'acp'): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...(provider ? { provider } : {})
})

test('engineCaps: every flag true for claude but remote, false for codex except rewind, compact, btw, questions, files, vaultKeys, pause, dispatch, steer, plan, memory, rooms and the 1b flags', () => {
  const { remote: claudeRemote, ...claudeRest } = engineCaps('claude')
  const claude = Object.values(claudeRest)
  const {
    rewind,
    compact,
    btw,
    questions,
    files,
    vaultKeys,
    pause,
    dispatch,
    steer,
    rooms,
    resend,
    fork,
    cost,
    models,
    bridges,
    desktop,
    processes,
    plan,
    memory,
    isolation,
    ...rest
  } = engineCaps('codex')
  expect(claude.length).toBe(22)
  expect(claude.every((v) => v === true)).toBe(true)
  // Claude runs on this machine.
  expect(claudeRemote).toBe(false)
  expect(Object.keys(rest).sort()).toEqual(['container', 'keepWarm', 'remote'])
  expect(Object.values(rest).every((v) => v === false)).toBe(true)
  // Phase 1b's flags keep what Codex always had: Edit, Resend, Fork, spend caps, the model picker and the bridges.
  expect([resend, fork, cost, models, bridges]).toEqual([true, true, true, true, true])
  expect(rewind).toBe(true)
  expect(compact).toBe(true)
  expect(plan).toBe(true)
  expect(memory).toBe(true)
  expect(steer).toBe(true)
  expect(btw).toBe(true)
  expect(questions).toBe(true)
  expect(files).toBe(true)
  // Phase 3: the vault guard runs as a trusted Codex hook, so granted API keys reach Codex runs too.
  expect(vaultKeys).toBe(true)
  // The pause hook runs as a trusted Codex hook beside the vault's, so a Codex reply can be paused.
  expect(pause).toBe(true)
  // Codex subagents (multi_agent) show in the Dispatched agents panel, stopped with the process and finishing under a pause.
  expect(dispatch).toBe(true)
  // A Codex agent joins a room: each member runs on its own engine, the moderator stays Claude.
  expect(rooms).toBe(true)
})

test('engineOfAgent: only provider codex is codex', () => {
  expect(engineOfAgent(agent('x', 'codex'))).toBe('codex')
  expect(engineOfAgent(agent('x'))).toBe('claude')
  expect(engineOfAgent(undefined)).toBe('claude')
})

test('chatEngine: a single chat follows its agent; a room member follows its own agent, and the room itself is claude', () => {
  const agents = [agent('x', 'codex'), agent('y')]
  expect(chatEngine({ agentName: 'x' }, agents)).toBe('codex')
  expect(chatEngine({ agentName: 'y' }, agents)).toBe('claude')
  expect(chatEngine({ agentName: 'gone' }, agents)).toBe('claude')
  // A member names nothing in a single chat: its agent decides.
  expect(chatEngine({ agentName: 'x' }, agents, 'y')).toBe('codex')
  const group = { members: ['x', 'y'] } as any
  // The room as a whole (its moderator, the CLI it needs to route) is Claude's.
  expect(chatEngine({ agentName: '', group }, agents)).toBe('claude')
  expect(chatEngine({ agentName: 'x', group }, agents)).toBe('claude')
  expect(chatEngine({ agentName: '', group }, agents, 'x')).toBe('codex')
  expect(chatEngine({ agentName: '', group }, agents, 'y')).toBe('claude')
  expect(chatEngine({ agentName: '', group }, agents, 'gone')).toBe('claude')
})

test('chatEngine and withChatEngine: a Continue on Codex chat runs its Claude agent on Codex, never a room or another engine', () => {
  const agents = [agent('x', 'codex'), agent('y'), agent('z', 'acp')]
  expect(chatEngine({ agentName: 'y', engine: 'codex' }, agents)).toBe('codex')
  expect(chatEngine({ agentName: 'x', engine: 'codex' }, agents)).toBe('codex')
  // An agent that moved to another engine since runs there.
  expect(chatEngine({ agentName: 'z', engine: 'codex' }, agents)).toBe('acp')
  const group = { members: ['y'] } as any
  expect(chatEngine({ agentName: '', group, engine: 'codex' }, agents, 'y')).toBe('claude')
  expect(withChatEngine({}, 'claude')).toBe('claude')
  expect(withChatEngine({ engine: 'codex' }, 'claude')).toBe('codex')
  expect(withChatEngine({ engine: 'codex', group }, 'claude')).toBe('claude')
})

test('CODEX_REFUSALS copy', () => {
  expect(CODEX_REFUSALS.btw).toBe('Side questions are not available for Codex agents yet.')
  expect(CODEX_REFUSALS.pause).toBe('Pause is not available for Codex agents yet.')
  expect(CODEX_REFUSALS.room('Bo')).toBe("Bo runs on Codex, and Codex agents can't join a room yet.")
  expect(CODEX_REFUSALS.notFound).toBe('Codex CLI not found. Install it and run `codex login` on this machine.')
  expect(CODEX_REFUSALS.signedOut).toBe('Codex is not signed in on this machine. Run `codex login` in a terminal.')
  // Phase 1's, back for a compact flag turned off.
  expect(CODEX_REFUSALS.compact).toBe('Compact is not available for Codex agents yet.')
  expect(CODEX_REFUSALS.threadGone).toBe('The Codex thread to answer from is gone.')
})

test('CODEX_REFUSALS.forkIgnored names Codex and its version when known, never Claude Code or --fork-session', () => {
  const named = CODEX_REFUSALS.forkIgnored('0.164.0')
  expect(named).toBe(
    "Codex 0.164.0 did not fork the thread, so this reply was stopped before it could change an earlier version's memory. Edit, Resend, Fork and switching versions need an update for this Codex version."
  )
  expect(CODEX_REFUSALS.forkIgnored(undefined)).toBe(named.replace('Codex 0.164.0', 'Codex'))
  expect(named).not.toMatch(/Claude|--fork-session/)
})

test('unguardedNoticeText names only what the hookless run lost', () => {
  const all = unguardedNoticeText({ vault: true, keys: true, pause: true })
  expect(all).toBe(
    "Codex didn't confirm ZumiBot's hooks, so this reply runs without the vault guard or the agent's API keys, and Pause takes effect only when it ends."
  )
  // The stored kind's default is the full text.
  expect(NOTICE_TEXT.unguarded).toBe(all)
  // No keys granted: none to lose.
  expect(unguardedNoticeText({ vault: true, keys: false, pause: true })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so this reply runs without the vault guard, and Pause takes effect only when it ends."
  )
  expect(unguardedNoticeText({ vault: true, keys: true, pause: false })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so this reply runs without the vault guard or the agent's API keys."
  )
  expect(unguardedNoticeText({ vault: true, keys: false, pause: false })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so this reply runs without the vault guard."
  )
  // Keys ride only beside the vault guard: without it there were none to lose.
  expect(unguardedNoticeText({ vault: false, keys: true, pause: true })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so Pause takes effect only when this reply ends."
  )
  expect(unguardedNoticeText({ vault: false, keys: false, pause: false })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so this reply runs without them."
  )
  expect(unguardedNoticeText({ engine: 'grok', vault: true, keys: true, pause: false })).toBe(
    "Grok didn't confirm ZumiBot's hooks, so this reply runs without the vault guard or the agent's API keys."
  )
})

test('unguardedNoticeText names a room member', () => {
  expect(unguardedNoticeText({ vault: true, keys: true, pause: true, member: 'Code Smith' })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so Code Smith's reply runs without the vault guard or the agent's API keys, and Pause takes effect only when it ends."
  )
  expect(unguardedNoticeText({ vault: false, keys: false, pause: true, member: 'Code Smith' })).toBe(
    "Codex didn't confirm ZumiBot's hooks, so Pause takes effect only when Code Smith's reply ends."
  )
})

test('desktop and background processes are available on local engines with server-side guards', () => {
  for (const engine of ['claude', 'codex', 'acp', 'agy', 'grok', 'ag-ui'] as const) {
    expect(engineCaps(engine)).toMatchObject({ desktop: engine !== 'ag-ui', processes: engine !== 'ag-ui' })
  }
})

test("parseProvider: the fork's old Ollama engine reads as Local, so its agents never fall back to Claude", () => {
  expect(parseProvider('ollama')).toBe('local')
  expect(parseProvider('Ollama')).toBeNull()
  expect(ENGINES).not.toContain('ollama')
})

test('parseProvider: only an exact known engine name, never claude or a near miss', () => {
  expect(parseProvider('codex')).toBe('codex')
  expect(parseProvider('acp')).toBe('acp')
  expect(parseProvider('ag-ui')).toBe('ag-ui')
  for (const v of [
    'Codex',
    'codex ',
    'claude',
    '',
    undefined,
    null,
    1,
    'constructor',
    '__proto__',
    'ACP',
    'acp ',
    'AG-UI',
    'ag-ui ',
    'agui',
    'ag_ui'
  ])
    expect(parseProvider(v)).toBeNull()
})

test('sessionMark and markEngine: Claude is the absent mark, every other engine marks itself', () => {
  expect(sessionMark('claude')).toBeUndefined()
  expect(sessionMark('codex')).toBe('codex')
  expect(markEngine(undefined)).toBe('claude')
  expect(markEngine('codex')).toBe('codex')
  expect(providerOf('claude')).toBeNull()
  expect(providerOf('codex')).toBe('codex')
})

test('ENGINES lists every engine once, with its label', () => {
  expect(ENGINES).toEqual(['claude', 'codex', 'agy', 'grok', 'acp', 'ag-ui', 'local'])
  expect(ENGINES.map((e) => ENGINE_LABEL[e])).toEqual(['Claude', 'Codex', 'Antigravity', 'Grok', 'ACP', 'AG-UI', 'Local'])
})

test('engineCaps: ACP has bridges, btw, compact, files, memory, rooms and questions, plus Edit, Resend and Fork by reseeding (no rewind)', () => {
  const caps = engineCaps('acp')
  expect(Object.keys(caps).length).toBe(23)
  expect(
    Object.entries(caps)
      .filter(([, v]) => v)
      .map(([k]) => k)
      .sort()
  ).toEqual([
    'bridges',
    'btw',
    'compact',
    'desktop',
    'files',
    'fork',
    'memory',
    'models',
    'pause',
    'processes',
    'questions',
    'resend',
    'rooms'
  ])
  expect(caps.rewind).toBe(false)
  expect(caps.models).toBe(true)
  expect(engineCaps('ag-ui').models).toBe(false)
})

test('ACP: its own refusal sentences, a mark of its own, and a plain model id', () => {
  expect(capRefusal('acp', 'btw')).toBe('Side questions are not available for ACP agents.')
  expect(capRefusal('acp', 'compact')).toBe('Compact is not available for ACP agents.')
  expect(capRefusal('acp', 'pause')).toBe('Pause is not available for ACP agents.')
  expect(roomRefusal('acp', 'Gem')).toBe("Gem runs on an ACP agent, and it can't join a room.")
  for (const text of [capRefusal('acp', 'btw'), roomRefusal('acp', 'Gem')]) expect(text).not.toMatch(/Codex|Claude/)
  expect(sessionMark('acp')).toBe('acp')
  expect(markEngine('acp')).toBe('acp')
  expect(providerOf('acp')).toBe('acp')
  expect(engineOfAgent({ provider: 'acp' })).toBe('acp')
  // A command name is a legal id: the session list, not this check, decides whether the agent offers it.
  for (const m of ['opus', 'gpt-5', 'gemini-2.5-pro']) expect(modelFits('acp', m)).toBe(true)
  expect(modelFits('acp', 'inherit')).toBe(false)
  expect(modelFits('acp', 'has space')).toBe(false)
  expect(modelFits('ag-ui', 'gemini-2.5-pro')).toBe(false)
})

test('engineOfAgent ignores a provider value no engine has', () => {
  expect(engineOfAgent({ provider: 'nope' as unknown as 'codex' })).toBe('claude')
})

test('agy engine: caps, refusals, marks and modelFits', () => {
  expect(engineCaps('agy')).toMatchObject({
    files: true,
    rooms: true,
    questions: true,
    models: true,
    bridges: true,
    btw: true,
    compact: true,
    pause: true,
    rewind: false,
    desktop: true,
    processes: true,
    cost: false,
    isolation: false
  })
  expect(capRefusal('agy', 'btw')).toMatch(/Antigravity/)
  expect(roomRefusal('agy', 'Gem')).toBe("Gem runs on Antigravity, and Antigravity agents can't join a room yet.")
  expect(sessionMark('agy')).toBe('agy')
  expect(markEngine('agy')).toBe('agy')
  expect(providerOf('agy')).toBe('agy')
  expect(engineOfAgent({ provider: 'agy' })).toBe('agy')
  expect(modelFits('agy', 'gemini-4-neon-high')).toBe(true)
  expect(modelFits('agy', 'claude-opus-5-5-medium')).toBe(true)
  expect(modelFits('agy', 'opus')).toBe(false)
})

test('grok engine: provider, label, caps like agy, refusals', () => {
  expect(parseProvider('grok')).toBe('grok')
  expect(ENGINE_LABEL.grok).toBe('Grok')
  // Grok's plan is a request that waits for an answer; Antigravity sends none over ACP.
  // And it reports its subagents, and takes a guard hook ZumiBot can confirm.
  expect(engineCaps('grok')).toEqual({ ...engineCaps('agy'), plan: true, dispatch: true, vaultKeys: true })
  expect(capRefusal('grok', 'pause')).toContain('Grok')
  expect(roomRefusal('grok', 'Gem')).toContain('Grok')
  expect(GROK_REFUSALS.notFound).toContain('`grok`')
  expect(GROK_REFUSALS.signedOut).toContain('`grok login`')
  expect(Object.keys(GROK_REFUSALS)).toEqual([...Object.keys(AGY_REFUSALS), 'hooks'])
  expect(sessionMark('grok')).toBe('grok')
  expect(engineOfAgent({ provider: 'grok' })).toBe('grok')
})

test('byEngine: a stored name no engine has gets the fallback, never a prototype member', () => {
  const table = { claude: 1, codex: 2, agy: 5, ollama: 6, grok: 7, acp: 3, 'ag-ui': 4, local: 8 }
  expect(byEngine(table, 'codex', 0)).toBe(2)
  for (const name of ['toString', 'constructor', '__proto__', 'gemini']) expect(byEngine(table, name, 0)).toBe(0)
  expect(engineCaps('toString' as 'claude')).toEqual(engineCaps('claude'))
})

test('resend, fork, spend caps and bridges: a fixed sentence per engine, naming the agent where there is one', () => {
  expect(capRefusal('acp', 'resend')).toBe('Edit, Resend and switching versions are not available for ACP agents.')
  expect(capRefusal('acp', 'fork')).toBe('Fork is not available for ACP agents.')
  expect(capRefusal('codex', 'resend')).toMatch(/Codex/)
  expect(capRefusal('claude', 'fork')).not.toMatch(/Codex|ACP/)
  expect(spendCapRefusal('acp', 'Gem')).toBe("Gem is an ACP agent that may omit billable usage, so a spend cap can't hold for it.")
  expect(bridgeRefusal('acp', 'Gem')).toBe(
    "Gem is an ACP agent and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards."
  )
  for (const engine of ENGINES)
    for (const text of [spendCapRefusal(engine, 'Gem'), bridgeRefusal(engine, 'Gem')]) expect(text).toContain('Gem')
  // The ACP sentences name no other engine.
  for (const text of [capRefusal('acp', 'resend'), capRefusal('acp', 'fork'), spendCapRefusal('acp', 'Gem'), bridgeRefusal('acp', 'Gem')])
    expect(text).not.toMatch(/Codex|Claude(?!Bot)/)
})

test('/todo: a sentence of its own per engine, naming the agent, never the card sentence', () => {
  expect(todoRefusal('acp', 'Gem')).toBe(
    "Gem is an ACP agent and gets none of ZumiBot's to-do tools, so /todo and commands that make to-dos can't be used with it."
  )
  expect(todoRefusal('ag-ui', 'Rem')).toBe(
    "Rem is a remote agent and gets none of ZumiBot's to-do tools, so /todo and commands that make to-dos can't be used with it."
  )
  for (const engine of ENGINES) {
    expect(todoRefusal(engine, 'Gem')).toContain('Gem')
    expect(todoRefusal(engine, 'Gem')).not.toBe(bridgeRefusal(engine, 'Gem'))
    expect(todoRefusal(engine, 'Gem')).not.toMatch(/cards/)
  }
  for (const engine of ['acp', 'ag-ui'] as const) expect(todoRefusal(engine, 'Gem')).not.toMatch(/Codex|Claude(?!Bot)/)
})

test("engineCaps: AG-UI has only questions, resend, fork and remote (the design's column)", () => {
  const caps = engineCaps('ag-ui')
  expect(Object.keys(caps).length).toBe(23)
  expect(
    Object.entries(caps)
      .filter(([, v]) => v)
      .map(([k]) => k)
      .sort()
  ).toEqual(['fork', 'pause', 'questions', 'remote', 'resend'])
  // Only AG-UI runs outside this machine.
  expect(ENGINES.filter((e) => engineCaps(e).remote)).toEqual(['ag-ui'])
})

test('AG-UI: its own refusal sentences, a mark of its own, and no model picked by hand', () => {
  expect(capRefusal('ag-ui', 'btw')).toBe(AGUI_REFUSALS.btw)
  expect(capRefusal('ag-ui', 'compact')).toBe('Compact is not available for remote agents.')
  expect(capRefusal('ag-ui', 'pause')).toBe('Pause is not available for remote agents.')
  expect(capRefusal('ag-ui', 'resend')).toBe('Edit, Resend and switching versions are not available for remote agents.')
  expect(capRefusal('ag-ui', 'fork')).toBe('Fork is not available for remote agents.')
  expect(roomRefusal('ag-ui', 'Rem')).toBe("Rem is a remote agent, and it can't join a room.")
  expect(spendCapRefusal('ag-ui', 'Rem')).toBe(
    "Rem runs on a remote server that may omit billable usage, so a spend cap can't hold for it."
  )
  expect(bridgeRefusal('ag-ui', 'Rem')).toBe(
    "Rem is a remote agent and gets none of ZumiBot's to-do, vault, ask or browser tools, so it can't be given cards."
  )
  const texts = [
    ...(['btw', 'compact', 'pause', 'resend', 'fork'] as const).map((c) => capRefusal('ag-ui', c)),
    roomRefusal('ag-ui', 'Rem'),
    spendCapRefusal('ag-ui', 'Rem'),
    bridgeRefusal('ag-ui', 'Rem')
  ]
  for (const text of texts) expect(text).not.toMatch(/Codex|ACP|Claude(?!Bot)/)
  expect(sessionMark('ag-ui')).toBe('ag-ui')
  expect(markEngine('ag-ui')).toBe('ag-ui')
  expect(providerOf('ag-ui')).toBe('ag-ui')
  expect(engineOfAgent({ provider: 'ag-ui' })).toBe('ag-ui')
  for (const m of ['opus', 'gpt-5', 'gemini-2.5-pro']) expect(modelFits('ag-ui', m)).toBe(false)
  // A remote agent's notice carries its own text; the kind's stand-in names nothing local.
  expect(NOTICE_TEXT.remote).toMatch(/remote agent/)
})

test('isolation: Claude has both levels, Codex the sandbox alone; every other engine gets a fixed refusal per level', () => {
  expect(ENGINES.filter((e) => engineCaps(e).isolation)).toEqual(['claude', 'codex'])
  expect(ENGINES.filter((e) => engineCaps(e).container)).toEqual(['claude'])
  expect(isolationRefusal('codex', 'container')).toMatch(
    /^Container isolation is not available for Codex agents, so the run was not started/
  )
  expect(isolationRefusal('codex', null)).toMatch(/^Containers are not available for Codex agents/)
  for (const engine of ['acp', 'ag-ui'] as const) {
    for (const level of ['sandbox', 'container'] as const) {
      expect(isolationRefusal(engine, level)).toMatch(/not available/)
      expect(isolationRefusal(engine, level)).toMatch(/the run was not started/)
      expect(isolationRefusal(engine, level)).not.toMatch(/Codex|Claude(?!Bot)/)
    }
    expect(isolationRefusal(engine, null)).not.toMatch(/Codex|Claude(?!Bot)/)
  }
  expect(isolationRefusal('acp', 'sandbox')).toMatch(/^Sandboxed isolation is not available for ACP agents/)
  expect(isolationRefusal('ag-ui', 'container')).toMatch(/^Container isolation is not available for remote agents/)
})

test('commentAskRefusal: an agent without bridges answers no comment, named by engine', () => {
  expect(commentAskRefusal('acp', 'Gem')).toBe(
    "Gem is an ACP agent and gets none of ZumiBot's to-do tools, so it can't answer comments on a card."
  )
  expect(commentAskRefusal('ag-ui', 'Rem')).toBe(
    "Rem is a remote agent and gets none of ZumiBot's to-do tools, so it can't answer comments on a card."
  )
})

test('Compact is on wherever the summary turn can be held to a read-only session; a remote agent has none', () => {
  expect(ENGINES.filter((e) => engineCaps(e).compact)).toEqual(['claude', 'codex', 'agy', 'grok', 'acp', 'local'])
})
