import { engineChatModel } from '@zumibot/shared/chatModel'
import { engineChatEffort, type ServerMode } from '@zumibot/shared/chatRun'
import { assertNever, CODEX_REFUSALS, withChatEngine, type Engine } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentStore } from '../core/agents/agentStore'
import { askedSystem, askSystem } from '../core/asks/askPrompt'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import { addDirArgs } from '../core/attachments/content'
import type { AuditService } from '../core/audit/auditService'
import { parsePick, pickArgs, pickPrompt } from '../core/btw/sidePicker'
import { SideQuestions } from '../core/btw/sideQuestions'
import type { ChatService, SideBase } from '../core/chat/chatService'
import type { ChatTmp } from '../core/chat/chatTmp'
import { runClaude } from '../core/chat/claudeRunner'
import { buildBriefing, chatHandoffSection } from '../core/chat/groupPrompts'
import type { GroupService } from '../core/chat/groupService'
import { HOUSE_STYLE } from '../core/chat/houseStyle'
import { runJsonCall } from '../core/chat/moderator'
import { codexReadingsOnly, type CodexUsage } from '../core/codex/codexAccount'
import { codexModel } from '../core/codex/codexParams'
import { type CodexRunOptions, runCodex } from '../core/codex/codexRunner'
import type { DesktopApplication } from '../core/desktop/desktopApplication'
import { CONNECTORS_ALL_OFF } from '../core/extensions/agentRunConfig'
import type { WorktreeService } from '../core/git/worktrees'
import type { IsolationService } from '../core/isolation/isolationService'
import { RUN_SYSTEM } from '../core/processes/processPrompt'
import { MINIAPP_SYSTEM } from '../core/miniapps/miniAppPrompt'
import { WHITEBOARD_SYSTEM } from '@zumibot/shared/whiteboard'
import { SCREEN_SYSTEM } from '../core/screen/screenPrompt'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import { INPUT_SYSTEM } from '../core/terminalInput/inputPrompt'
import { TODO_SYSTEM } from '../core/todos/todoPrompt'
import type { createCostBaseline } from '../core/usage/costBaseline'
import type { UsageService } from '../core/usage/usageService'
import { VAULT_SYSTEM } from '../core/vault/vaultPrompt'
import { workflowSystem } from '../core/workflows/workflowPrompt'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv, wireEngineProbes } from './engines'
import type { wireExtensions } from './extensions'
import type { wireTerminalInput } from './terminalInput'

export interface SideNeeds {
  agents: AgentStore
  chats: ChatStore
  settings: SettingsStore
  chatService: ChatService
  groupService: GroupService
  files: AttachmentStore
  tmp: ChatTmp
  desktops: DesktopApplication
  inputs: Awaited<ReturnType<typeof wireTerminalInput>>['inputs']
  audit: AuditService
  isolation: IsolationService
  usage: UsageService
  costBaseline: ReturnType<typeof createCostBaseline>
  claude: ClaudeLocator
  runEnv: RunEnv
  codexLocate: () => Promise<string | null>
  codexEnvs: (o: CodexRunOptions) => CodexRunOptions
  codexUsage: CodexUsage
  thinkingProbe: ReturnType<typeof wireEngineProbes>['thinkingProbe']
  worktrees: WorktreeService
  engineOf: (agent: string) => Promise<Engine>
  agentRunConfig: ReturnType<typeof wireExtensions>['agentRunConfig']
  memoryNote: (agent: string) => Promise<string>
  askRosterOf: (agent: string) => Promise<{ name: string; description: string }[]>
  scrubOf: (agent: string) => ReadonlyMap<string, string>
  disallowedToolsFor: (n: string) => string[]
  permissionMode: ServerMode
}

/** `/btw` side questions (docs/architecture/side-questions.md): a read-only fork of a chat's session, built to match its main run's tools and prompt. */
export function wireSide(ctx: Pick<WiringContext, 'broadcast'>, needs: SideNeeds) {
  const {
    agents,
    chats,
    settings,
    chatService,
    groupService,
    files,
    tmp,
    desktops,
    inputs,
    audit,
    isolation,
    usage,
    costBaseline,
    claude,
    runEnv,
    codexLocate,
    codexEnvs,
    codexUsage,
    thinkingProbe,
    worktrees,
    engineOf,
    agentRunConfig,
    memoryNote,
    askRosterOf,
    scrubOf,
    disallowedToolsFor,
    permissionMode
  } = needs
  // An A to B chat's main run starts with this paragraph (askedTurn), so its side run must too, after a restart as well.
  // A workflow step's chat (or a step test's) starts with the workflow paragraph the same way: the cache prefix and
  // the material rule hold.
  const sideFirstPart = (meta: ChatMeta): string => {
    const workflowName = meta.workflow?.name ?? meta.workflowTest
    return meta.asked
      ? askedSystem(meta.asked.by, meta.asked.fromTitle, meta.asked.peer)
      : workflowName !== undefined
        ? workflowSystem(workflowName)
        : ''
  }
  // Like runTurn's `askable`: single chats only, never Zumi Bot.
  // The ask IPC is always wired here.
  const sideAskable = (meta: ChatMeta, agent: string): boolean => !meta.group && agent !== ZUMI_BOT_NAME
  // Like runTurn's `screenable`, as far as the chat tells: rooms count, an asked or workflow chat and Zumi Bot do not.
  const sideScreenable = (meta: ChatMeta, agent: string): boolean =>
    agent !== ZUMI_BOT_NAME && !meta.asked && !meta.workflow && meta.workflowTest === undefined
  const sideRoster = async (agent: string): Promise<string> => {
    // A failing roster read costs the side run its roster, never the run.
    try {
      return askSystem(await askRosterOf(agent))
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error('side ask roster not added:', typeof code === 'string' ? code : 'error')
      return ''
    }
  }
  // A room member's briefing, as its main run's spec.systemPrompt has it: the loadable members, the room's folder, role and handoff.
  // A continued single chat's handoff, which agentTurn puts at the same place (right after spec.systemPrompt).
  const roomBriefing = async (meta: ChatMeta, agent: string): Promise<string> => {
    if (!meta.group) return meta.handoff ? chatHandoffSection(meta.handoff) : ''
    const all = await agents.list()
    const members = meta.group.members.flatMap((name) => {
      const summary = all.find((a) => a.name === name && a.error === null)
      return summary ? [{ name, description: summary.description }] : []
    })
    return buildBriefing(agent, members, meta.cwd, meta.group.role, meta.group.handoff)
  }
  // A fresh base for a Codex agent: the instructions its main run's thread gets, in that order (the agent's body, then the
  // system parts: a room member's briefing first; no memory note, which Codex runs never get). No point: an idle base reads the
  // chat's stamps.
  const codexSideBase = async (meta: ChatMeta, agent: string): Promise<SideBase> => {
    // Thrown, so the entry reads the fixed sentence rather than "Claude CLI not found".
    const bin = await codexLocate()
    if (!bin) throw new Error(CODEX_REFUSALS.notFound)
    const def = await agents.definitionOf(agent).catch(() => null)
    const askable = sideAskable(meta, agent)
    const screenable = sideScreenable(meta, agent)
    const system = [
      sideFirstPart(meta),
      await roomBriefing(meta, agent),
      (await settings.get()).houseStyle ? HOUSE_STYLE : '',
      TODO_SYSTEM,
      VAULT_SYSTEM,
      RUN_SYSTEM,
      MINIAPP_SYSTEM,
      WHITEBOARD_SYSTEM,
      askable ? await sideRoster(agent) : '',
      screenable ? SCREEN_SYSTEM : ''
    ]
      .filter(Boolean)
      .join('\n\n')
    // A single chat's Codex pick by hand, as its main run's thread has it; a room member runs its agent file's.
    const model = codexModel((meta.group ? undefined : engineChatModel('codex', meta)) ?? def?.model)
    return {
      // The bridges are on every run, so the side turn makes them, as sideBrowser does for a Claude base.
      bin,
      cwd: meta.cwd,
      tmpDir: null,
      active: false,
      live: null,
      start: null,
      browser: true,
      asks: askable,
      ...(screenable ? { screen: true as const } : {}),
      ...(scrubOf(agent).size > 0 ? { scrub: new Map(scrubOf(agent)) } : {}),
      args: { agentName: agent, permissionMode, disallowedTools: [], extraArgs: [], appendSystemPrompt: '' },
      codex: {
        threadId: '',
        at: null,
        baseInstructions: [def?.body ?? '', system].filter(Boolean).join('\n\n'),
        ...(model !== undefined ? { model } : {})
      }
    }
  }
  const side = new SideQuestions({
    audit,
    store: chats,
    chats: chatService,
    groups: groupService,
    pick: async (input, cwd, signal, chatId) => {
      const bin = await claude.locate()
      if (!bin) return null
      // A throw here is a failed pick, which side questions already answer with the room fallback.
      await worktrees.ensureChat(chatId)
      await runEnv.ready()
      return runJsonCall({
        bin,
        cwd,
        env: runEnv.env(),
        args: pickArgs(),
        stdin: pickPrompt(input),
        signal,
        parse: (stdout) =>
          parsePick(
            stdout,
            input.members.map((m) => m.name)
          ),
        onCost: (cost, id) => usage.recordModerator(chatId, cost, id, Date.now())
      })
    },
    // The agent's engine now: a kept base of an engine the agent has left is dropped for baseFor's, so a side answer always
    // runs where the next main turn would (a room member too, on its own agent's engine; a chat Continue on… moved, on that engine).
    engineOf: async (agent: string, chatId?: string) => {
      const engine = await engineOf(agent)
      const meta = chatId === undefined ? null : await chats.get(chatId)
      return meta ? withChatEngine(meta, engine) : engine
    },
    ensure: (id) => worktrees.ensureChat(id),
    baseFor: async (chatId, agent) => {
      // Before the meta is read, and before either engine's base takes its cwd. A folder that can't be brought back means no base.
      try {
        await worktrees.ensureChat(chatId)
      } catch (err) {
        console.error('side base: worktree not ready:', err instanceof Error ? err.message : err)
        return null
      }
      const meta = await chats.get(chatId)
      // On the engine the agent's next main run would use: a Codex agent answers on Codex, from its own thread or seeded.
      if (meta) {
        const engine = withChatEngine(meta, await engineOf(agent))
        switch (engine) {
          case 'codex':
            return codexSideBase(meta, agent)
          case 'claude':
            break // the Claude base below
          // No side questions for Antigravity (`btw` off): ACP v1 has no read-only fork to answer from.
          case 'agy':
            return null
          // Nor for Grok (`btw` off): ACP v1 has no read-only fork to answer from.
          case 'grok':
            return null
          // No side questions for ACP (`btw` off): stable v1 has no read-only fork to answer from.
          case 'acp':
            return null
          // Nor for a remote agent (`btw` off): a side thread could not stop its server's own tools.
          case 'ag-ui':
            return null
          default:
            return assertNever(engine)
        }
      }
      const bin = await claude.locate()
      if (!meta || !bin) return null
      await runEnv.ready()
      const items = await chats.loadItems(chatId)
      const briefing = await roomBriefing(meta, agent)
      const firstPart = sideFirstPart(meta)
      let note = ''
      try {
        note = await memoryNote(agent)
      } catch (err) {
        console.error('side memory note failed:', err instanceof Error ? err.message : err)
      }
      const askable = sideAskable(meta, agent)
      const screenable = sideScreenable(meta, agent)
      const asks = askable ? await sideRoster(agent) : ''
      // The same builder as the agent's main runs, so a side answer gets the same servers, skills and plugins (and drops the same
      // unfillable server). A failing read costs the side run those parts, never the run, and turns every connector off (not open).
      let own = CONNECTORS_ALL_OFF
      try {
        own = await agentRunConfig(agent)
      } catch (err) {
        const code = (err as { code?: unknown } | null)?.code
        console.error('side agent run config not read:', typeof code === 'string' ? code : 'error')
      }
      return {
        // The to-do and vault bridges are on every run, so a side run always gets them (through sideBrowser), like the main run.
        // The ask bridge too when the main run would have it: a fresh base must match a main run's tools and prompt.
        bin,
        cwd: meta.cwd,
        tmpDir: await tmp.ensure(chatId).catch(() => null),
        active: false,
        live: null,
        start: null,
        browser: true,
        asks: askable,
        ...(screenable ? { screen: true as const } : {}),
        desktop: Boolean(desktops.turns),
        // The agent's API key values: a side answer is scrubbed with them, as its main run is.
        ...(scrubOf(agent).size > 0 ? { scrub: new Map(scrubOf(agent)) } : {}),
        // Its own servers' Vault values (granted API keys' values, so in the scrub map above).
        ...(Object.keys(own.env).length > 0 ? { env: { ...own.env } } : {}),
        args: {
          // The chat's model too (a command may have set it): a side run on another model would miss the cache. Its effort likewise.
          agentName: agent,
          ...(!meta.group && engineChatModel('claude', meta) ? { model: engineChatModel('claude', meta) } : {}),
          ...(!meta.group && engineChatEffort('claude', meta) ? { effort: engineChatEffort('claude', meta) } : {}),
          permissionMode,
          // The agent's parts right after the turn's own, as agentTurn stores them.
          disallowedTools: [
            ...disallowedToolsFor(agent),
            ...(meta.group?.members.filter((n) => n !== agent).map((n) => `Agent(${n})`) ?? []),
            ...own.disallowedTools
          ],
          extraArgs: [...addDirArgs(items, files.dirOf(chatId)), ...own.extraArgs],
          // The same parts in the same order as agentTurn's system prompt (the asked or workflow paragraph is its spec.systemPrompt, first).
          appendSystemPrompt: [
            firstPart,
            briefing,
            (await settings.get()).houseStyle ? HOUSE_STYLE : '',
            note,
            TODO_SYSTEM,
            VAULT_SYSTEM,
            RUN_SYSTEM,
            MINIAPP_SYSTEM,
            WHITEBOARD_SYSTEM,
            asks,
            screenable ? SCREEN_SYSTEM : '',
            // As runTurn's `inputable`: Claude only (this base), never a sandboxed or contained agent.
            inputs && screenable && isolation.levelOf(agent) === 'off' ? INPUT_SYSTEM : ''
          ]
            .filter(Boolean)
            .join('\n\n'),
          // As a main run asks it, so the side run's thinking settings match the session's.
          ...((await thinkingProbe(bin).catch(() => false)) ? { thinking: true } : {})
        }
      }
    },
    run: (o) => runClaude({ ...o, env: { ...runEnv.env(), ...o.env } }),
    codexRun: (o) => runCodex(codexEnvs(codexReadingsOnly(o, codexUsage))),
    broadcast: (chatId, entry) => ctx.broadcast({ event: 'btw:changed', payload: { chatId, entry } }),
    recordCost: (e) => usage.recordRun(e),
    costBaseline,
    now: () => Date.now()
  })
  return { side }
}
