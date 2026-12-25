import { assertNever, isSwitchEngine, markEngine, SWITCH_ENGINES } from '@zumibot/shared/engine'
import { acpRecord, aguiRecord } from '../../core/acp/launchTrust'
import { agentSaveChecks } from '../../core/agents/agentSaveChecks'
import { AGUI_TEXT, type AguiLaunch, type AguiTestResult } from '@zumibot/shared/agui'
import { ACP_TEXT, type AcpLaunch, type AcpTestResult } from '@zumibot/shared/acp'
import { EXT_TEXT } from '@zumibot/shared/extensions'
import type { EngineCommands } from '@zumibot/shared/engineCommands'
import { parseAgent } from '@zumibot/shared/frontmatter'
import { extFolder, savedAgentName, str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type AgentsHandlerDeps = Pick<
  HandlerDeps,
  | 'acpTest'
  | 'agents'
  | 'aguiEndpoint'
  | 'aguiTest'
  | 'agyInfo'
  | 'ollamaInfo'
  | 'grokInfo'
  | 'turnTimes'
  | 'approvals'
  | 'browsers'
  | 'channels'
  | 'chatService'
  | 'chats'
  | 'coach'
  | 'coachChanged'
  | 'codexInfo'
  | 'councilService'
  | 'desktops'
  | 'extensions'
  | 'feed'
  | 'groupService'
  | 'home'
  | 'isolation'
  | 'launchTrust'
  | 'memory'
  | 'miniAppStore'
  | 'peers'
  | 'ratings'
  | 'recordings'
  | 'recordingsChanged'
  | 'routineStore'
  | 'routinesChanged'
  | 'settings'
  | 'side'
  | 'sidebar'
  | 'vault'
  | 'voice'
  | 'voiceChanged'
  | 'workflowStore'
  | 'workflowsChanged'
>

/** The agents:* RPC methods: Agent Studio's list, read, save (with everything a rename moves), test and trash. */
export function createAgentsHandlers(d: AgentsHandlerDeps, ctx: Pick<HandlerContext, 'caps' | 'told'>): AreaHandlers {
  const { agents, chats, settings, sidebar, approvals, routineStore, workflowStore, chatService, groupService, councilService, feed } = d
  const { caps, told } = ctx
  return {
    'agents:list': () => agents.list(),
    'agents:codexInfo': () => (d.codexInfo ? d.codexInfo() : Promise.resolve({ found: false, models: [] })),
    'agents:agyInfo': () => (d.agyInfo ? d.agyInfo() : Promise.resolve({ found: false, models: [] })),
    'agents:ollamaInfo': () => (d.ollamaInfo ? d.ollamaInfo() : Promise.resolve({ found: false, models: [] })),
    'agents:grokInfo': () => (d.grokInfo ? d.grokInfo() : Promise.resolve({ found: false, models: [] })),
    'agents:read': (filePath) => agents.read(str(filePath, 'filePath')),
    // Only the saved file's launch, and only once it is confirmed: never a command typed into the browser.
    'agents:testAcp': async (name): Promise<AcpTestResult> => {
      const agent = savedAgentName(name)
      return d.acpTest ? d.acpTest(agent) : { error: ACP_TEXT.testUnavailable }
    },
    // What Save confirmed on this machine, for Agent Studio to show beside the form's launch.
    'agents:acpLaunch': async (name): Promise<AcpLaunch | null> => {
      const confirmed = d.launchTrust?.confirmed(savedAgentName(name)) ?? null
      // Only an ACP launch: a remote agent's confirmed endpoint is no command.
      return confirmed?.provider === 'acp'
        ? { command: confirmed.command, args: [...confirmed.args], authEnv: [...confirmed.authEnv] }
        : null
    },
    // The same for a remote agent: the saved file's endpoint, once confirmed. It connects and sends nothing.
    'agents:testAgui': async (name): Promise<AguiTestResult> => {
      const agent = savedAgentName(name)
      return d.aguiTest ? d.aguiTest(agent) : { error: AGUI_TEXT.testUnavailable }
    },
    'agents:aguiLaunch': async (name): Promise<AguiLaunch | null> => {
      const confirmed = d.launchTrust?.confirmed(savedAgentName(name)) ?? null
      return confirmed?.provider === 'ag-ui'
        ? { endpoint: confirmed.endpoint, authKey: confirmed.authKey, authHeader: confirmed.authHeader }
        : null
    },
    // Optional folder arrives as null (the new-chat screen before one is picked): home, as the extensions page uses.
    'agents:engineCommands': async (agent, folder, runOn): Promise<EngineCommands | null> => {
      const name = str(agent, 'agent')
      if (!(await agents.list()).some((a) => a.name === name && a.error === null)) throw new Error(EXT_TEXT.notFound)
      const f = folder === undefined || folder === null ? d.home : await extFolder(folder)
      if (runOn != null && !isSwitchEngine(runOn)) throw new TypeError(`runOn must be one of ${SWITCH_ENGINES.join(', ')}`)
      const found = runOn == null ? await d.extensions.engineCommands(f, name) : await d.extensions.engineCommands(f, name, runOn)
      // `path` is Codex's SKILL.md on this machine: it never leaves the server.
      if (!found) return null
      const commands = found.rows.map(({ name, description, hint, kind }) =>
        hint ? { name, description, hint, kind } : { name, description, kind }
      )
      return { engine: found.engine, commands }
    },
    'agents:save': async (original, raw) => {
      const from = original === null ? null : str(original, 'originalFilePath')
      const text = str(raw, 'raw')
      const parsed = parseAgent(text)
      // The checks a pack install runs too; only this save records launch trust (below).
      const refusal = parsed.ok ? await agentSaveChecks(parsed.fields, { caps, aguiEndpoint: d.aguiEndpoint }) : null
      if (refusal !== null) return { ok: false, error: refusal }
      const result = await agents.save(from, text)
      // Launch trust, queued before any await so it lands in this order: a rename moves the entry first, then the launch the
      // user just saved is confirmed under the saved name (or dropped, for a save that is no longer an ACP or remote agent with one).
      let trusted: Promise<unknown> | null = null
      if (result.ok && parsed.ok && d.launchTrust) {
        const lt = d.launchTrust
        const steps: Promise<void>[] = []
        if (result.renamedFrom && result.renamedFrom !== result.name) steps.push(lt.rename(result.renamedFrom, result.name))
        const { acp, agui } = parsed.fields
        const engine = markEngine(parsed.fields.provider ?? undefined)
        switch (engine) {
          case 'acp':
            steps.push(acp ? lt.confirm(result.name, acpRecord(acp)) : lt.remove([result.name]))
            break
          case 'ag-ui':
            steps.push(agui ? lt.confirm(result.name, aguiRecord(agui)) : lt.remove([result.name]))
            break
          case 'claude':
          case 'codex':
          case 'agy':
          case 'ollama':
          case 'grok':
          case 'local':
            steps.push(lt.remove([result.name]))
            break
          default:
            assertNever(engine)
        }
        // Only the code: the file holds commands, arguments and endpoints. A failure leaves the launch unconfirmed, so a run refuses it.
        trusted = Promise.all(steps).catch((err) =>
          console.error(
            'confirming the agent launch failed:',
            typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code : 'error'
          )
        )
      }
      // A loadout is keyed on the agent file's text too; this only makes the next one probe without waiting for the watcher.
      if (result.ok) d.extensions.forget()
      if (result.ok && result.renamedFrom && result.renamedFrom !== result.name) {
        // First, before any await: the watcher's removal pass for the old file must find the rules already moved.
        void approvals.renameAgent(result.renamedFrom, result.name).catch((err) => console.error('moving approvals failed:', err))
        void d.turnTimes?.renameAgent(result.renamedFrom, result.name).catch((err) => console.error('moving turn times failed:', err))
        // The same for the names exposed to paired servers (in memory at once, the write queued).
        d.peers?.renameAgent(result.renamedFrom, result.name)
        // Isolation moves in memory before its first await too, so the renamed agent never runs as Off for a moment.
        void d.isolation
          ?.rename(result.renamedFrom, result.name)
          .catch((err) => console.error('moving isolation failed:', err instanceof Error ? err.name : 'error'))
        // The vault's grants move in memory before its first await too; the log names no item.
        void d.vault
          .renameAgent(result.renamedFrom, result.name)
          .catch((err) => console.error('moving vault grants failed:', err instanceof Error ? err.message : 'unknown error'))
        // Browser recordings follow too, before the removal pass; caught like the vault's, and the log names no recording.
        void d.recordings
          .renameAgent(result.renamedFrom, result.name)
          .then(d.recordingsChanged, (err) =>
            console.error('moving browser recordings failed:', err instanceof Error ? err.message : 'unknown error')
          )
        // Same reason: the memory folder moves (or waits for a running turn) before the watcher's removal pass.
        d.memory.turns.renamed(result.renamedFrom, result.name)
        // Running group rooms first, so none of them saves the old name back over the rewritten chats.
        d.side.renameAgent(result.renamedFrom, result.name)
        groupService.renameAgent(result.renamedFrom, result.name)
        councilService.renameAgent(result.renamedFrom, result.name)
        chatService.renameAgent(result.renamedFrom, result.name)
        // Same reason: both profile moves start before any await.
        await Promise.all([
          d.browsers?.renameAgent(result.renamedFrom, result.name),
          d.desktops?.renameAgent(result.renamedFrom, result.name)
        ])
        await chats.renameAgent(result.renamedFrom, result.name)
        await d.miniAppStore
          ?.renameAgent(result.renamedFrom, result.name)
          .catch((err: unknown) =>
            console.error('renaming mini-app creators failed:', err instanceof Error ? err.message : 'unknown error')
          )
        feed.reset()
        await settings.renameAgent(result.renamedFrom, result.name)
        told(await sidebar.renameAgent(result.renamedFrom, result.name))
        // Voice talk settings (default agent, spoken aliases): caught, a failure here must not skip the routines or fail the save.
        await d.voice.store.renameAgent(result.renamedFrom, result.name).then(
          (status) => {
            if (status) d.voiceChanged(status)
          },
          (err) => console.error('renaming voice talk agent failed:', err instanceof Error ? err.message : 'unknown error')
        )
        // Coach proposals and the agent's switch entry follow the agent; caught like voice.
        await d.coach
          .renameAgent(result.renamedFrom, result.name)
          .then(d.coachChanged, (err) =>
            console.error('renaming coach agent failed:', err instanceof Error ? err.message : 'unknown error')
          )
        // Reply ratings follow the agent; caught like voice.
        await d.ratings
          .renameAgent(result.renamedFrom, result.name)
          .catch((err) => console.error('renaming reply ratings failed:', err instanceof Error ? err.message : 'unknown error'))
        // Channel switches follow the agent; caught like voice.
        await d.channels?.store.renameAgent(result.renamedFrom, result.name).catch(() => console.error('renaming channel agents failed'))
        // Last and caught: a routines-store failure must not skip the renames above or fail a saved agent.
        await routineStore
          .renameAgent(result.renamedFrom, result.name)
          .then(d.routinesChanged, (err) => console.error('renaming routine agents failed:', err instanceof Error ? err.message : err))
        await workflowStore
          .renameAgent(result.renamedFrom, result.name)
          .then(d.workflowsChanged, (err) => console.error('renaming workflow agents failed:', err instanceof Error ? err.message : err))
      }
      // Before the answer: a send right after Save must find its launch confirmed.
      await trusted
      return result
    },
    // A copy differs from its source only in name, so the source's fields get the checks a save runs. Launch trust is
    // not copied: an ACP or remote copy runs once the user saves it in Agent Studio, as a new agent would.
    'agents:duplicate': async (filePath) => {
      const path = str(filePath, 'filePath')
      const parsed = parseAgent(await agents.read(path))
      const refusal = parsed.ok ? await agentSaveChecks(parsed.fields, { caps, aguiEndpoint: d.aguiEndpoint }) : null
      if (refusal !== null) return { ok: false, error: refusal }
      const result = await agents.duplicate(path)
      if (result.ok) d.extensions.forget()
      return result
    },
    'agents:trash': async (filePath) => {
      const path = str(filePath, 'filePath')
      const old = (await agents.list()).find((a) => a.filePath === path && a.error === null)
      await agents.trash(path)
      if (old && !(await agents.list()).some((a) => a.name === old.name)) {
        await Promise.all([d.browsers?.removeAgents([old.name]), d.desktops?.removeAgents([old.name])])
        await d.recordings
          .removeAgents([old.name])
          .then(d.recordingsChanged, (err) =>
            console.error('dropping browser recordings failed:', err instanceof Error ? err.message : 'unknown error')
          )
        await d.launchTrust?.remove([old.name]).catch(() => console.error('dropping the agent launch failed'))
        await d.memory.turns.deleted(old.name)
      }
    }
  }
}
