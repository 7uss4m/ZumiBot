import type { AcpModelChoice } from '@zumibot/shared/acp'
import { COMMAND_MODELS, engineChatModel, isCommandModel, modelFits, turnModel, type CommandModel } from '@zumibot/shared/chatModel'
import { leadingCommand } from '@zumibot/shared/commands'
import { assertNever, ENGINE_LABEL, engineCaps, engineOfAgent, type Engine, type EngineCaps } from '@zumibot/shared/engine'
import { splitTodo } from '@zumibot/shared/todos'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'

const label = (m: string): string => m.charAt(0).toUpperCase() + m.slice(1)

/** The Agent Studio select for a command's model: '' is no key (the agent's model); a bad value from the file stays visible. */
export function commandModelOptions(current: string | undefined): [string, string][] {
  const out: [string, string][] = [['', "Agent's model"], ...[...COMMAND_MODELS].reverse().map((m): [string, string] => [m, label(m)])]
  if (current !== undefined && current !== '' && !isCommandModel(current)) out.push([current, `${current} (not valid)`])
  return out
}

/** What decides a single chat's next model: its stored model, whether the user picked it, and whether the next turn starts a session. */
export interface ModelSource {
  model?: string
  modelByHand?: true
  fresh: boolean
}

/** The server's own `fresh` (ChatService.turnModelOf): no session yet, or a reseed. */
export const chatModelSource = (chat: ChatMeta): ModelSource => ({
  ...(chat.model !== undefined ? { model: chat.model } : {}),
  ...(chat.modelByHand ? { modelByHand: true as const } : {}),
  fresh: chat.sessionId === null || (chat.next !== undefined && 'seed' in chat.next)
})

/** The new-chat screen: nothing ran yet, and a pick made there is the chat's hand pick once it exists. */
export const newChatModelSource = (pick: string | undefined): ModelSource =>
  pick ? { model: pick, modelByHand: true, fresh: true } : { fresh: true }

export interface ModelPicker {
  /** The button: the model the next message runs on, with the typed command when that command is what moves it. */
  label: string
  title: string
  /** The menu's checked option, from the chat as stored (not the typed command); null = Default. */
  current: string | null
  /** `hint`: a plain line under the name in the menu, for someone who doesn't know the models (Claude's only). */
  options: { model: string | null; label: string; hint?: string }[]
  /** A pick that changes the model makes a running conversation write its whole context again once. */
  reloads: boolean
}

/**
 * The model picker of a single chat or the new-chat screen, for the text typed now. Previews run the shared rule the
 * server runs (`turnModel`, `engineChatModel`), so the button always names the model the message will run on. `runOn`
 * is the chat's engine when Continue on… moved a Claude agent onto a native engine (`chatEngine`); absent, the agent's own.
 * A Codex, Antigravity or Grok list comes from that CLI. An ACP list is what the chat's last session advertised (`acpOffer`).
 * A remote agent has no standard model field, so it shows none. Null with no agent.
 */
export function modelPicker(
  src: ModelSource,
  agent: AgentSummary | undefined,
  text: string,
  engineModels?: readonly string[] | { codex?: readonly string[]; agy?: readonly string[]; ollama?: readonly string[]; grok?: readonly string[]; acp?: readonly AcpModelChoice[] },
  caps: (e: Engine) => EngineCaps = engineCaps,
  runOn?: Engine
): ModelPicker | null {
  if (!agent) return null
  const engine = runOn ?? engineOfAgent(agent)
  // The picker is the models cap's. AG-UI stays empty even with the cap forced on: forwardedProps is not a model field.
  if (!caps(engine).models) return null
  const isList = Array.isArray(engineModels)
  const byEngine = isList
    ? undefined
    : (engineModels as { codex?: readonly string[]; agy?: readonly string[]; ollama?: readonly string[]; grok?: readonly string[]; acp?: readonly AcpModelChoice[] } | undefined)
  const codexModels: readonly string[] = isList ? engineModels : (byEngine?.codex ?? [])
  const agyModels: readonly string[] = byEngine?.agy ?? []
  const ollamaModels: readonly string[] = byEngine?.ollama ?? []
  const grokModels: readonly string[] = byEngine?.grok ?? []
  switch (engine) {
    case 'local':
      return null // Task 8 supplies the installed model list.
    case 'codex':
      return listPicker('codex', src, agent, codexModels)
    case 'agy':
      return listPicker('agy', src, agent, agyModels)
    case 'ollama':
      return listPicker('ollama', src, agent, ollamaModels)
    case 'grok':
      return listPicker('grok', src, agent, grokModels)
    case 'acp':
      return acpPicker(src, byEngine?.acp ?? [])
    case 'claude':
      break // Claude's picker below
    case 'ag-ui':
      return null // a remote agent's model is its server's, whatever a cap says
    default:
      return assertNever(engine)
  }
  const agentModel = agent.model ?? null
  // "Default model", not a bare "Default": on its own the word named nothing (the chip read "Default").
  const own = agentModel && agentModel !== 'inherit' ? `Default (${nameOf(agentModel)})` : 'Default model'
  const shown = (m: string | undefined) => (m === undefined ? own : nameOf(m))
  // A Codex pick left from when the agent ran on Codex is no Claude model: the server runs as if the chat had none.
  const chatModel = engineChatModel('claude', src)
  const byHand = chatModel !== undefined && src.modelByHand === true
  const runOf = (picked?: CommandModel) => turnModel({ chatModel, byHand, agentModel, picked, fresh: src.fresh }).run
  const base = runOf()
  const cmd = typedCommand(agent, text)
  const run = cmd ? runOf(cmd.model) : base
  const moved = cmd !== null && run !== base
  return {
    label: moved ? `${shown(run)} · /${cmd.name}` : shown(base),
    title: moved
      ? `/${cmd.name} runs this message on ${shown(run)}.${src.fresh ? '' : ' The conversation reloads once.'}`
      : cmd && cmd.model !== (base ?? agentModel)
        ? byHand
          ? `/${cmd.name}'s ${nameOf(cmd.model)} is skipped: you picked ${shown(base)} for this chat.`
          : `/${cmd.name}'s ${nameOf(cmd.model)} is skipped: a running conversation only moves to a stronger model.`
        : byHand
          ? "Picked by hand: commands' models are skipped. Default goes back to the agent's model and its commands."
          : chatModel !== undefined
            ? "Set by a command. Default puts the chat back on the agent's model."
            : "The agent's model in Agent Studio. A command that names a model can change it.",
    current: chatModel ?? null,
    options: [
      { model: null, label: own, hint: "The agent's own choice" },
      ...[...COMMAND_MODELS].reverse().map((m) => ({ model: m, label: label(m), hint: MODEL_LINE[m] }))
    ],
    reloads: !src.fresh
  }
}

/** One plain line per Claude model, under its name in the menu: what picking it trades. */
const MODEL_LINE: Record<CommandModel, string> = {
  opus: 'Most capable, slower, uses more of your plan',
  sonnet: 'Strong and quicker, a good everyday pick',
  haiku: 'Fastest and lightest, for simple tasks'
}

const nameOf = (m: string): string => (isCommandModel(m) ? label(m) : m)

/**
 * An ACP chat's picker. Until a session has advertised models, only Default shows. A pick the agent has since dropped stays
 * in the menu so it can be seen and changed. Commands' Claude models are not previewed.
 */
function acpPicker(src: ModelSource, models: readonly AcpModelChoice[]): ModelPicker {
  const picked = engineChatModel('acp', src)
  const known = models.some((m) => m.id === picked)
  const extra = picked !== undefined && !known ? [{ id: picked, name: picked }] : []
  const nameOfId = (id: string) => models.find((m) => m.id === id)?.name || id
  return {
    label: picked !== undefined ? nameOfId(picked) : 'Default model',
    title:
      picked !== undefined
        ? 'Picked by hand. Default goes back to the model the agent starts on.'
        : "The model this agent starts on. The list is what it last advertised. A command's model is not used.",
    current: picked ?? null,
    options: [{ model: null, label: 'Default model' }, ...[...extra, ...models].map((m) => ({ model: m.id, label: m.name || m.id }))],
    reloads: !src.fresh
  }
}

/** A Codex, Antigravity, Ollama or Grok agent's picker: its file's model, its CLI's/server's own list, and no command previews. */
function listPicker(engine: 'codex' | 'agy' | 'ollama' | 'grok', src: ModelSource, agent: AgentSummary, models: readonly string[]): ModelPicker {
  const file = agent.model?.trim()
  // A Claude agent's file on this engine (Continue on… moved its chat here): its Claude model is not what the turn runs, so the
  // label must not name it. A native agent's own file model stays, a Claude model its engine hosts too.
  const moved = engineOfAgent(agent) === 'claude'
  const named = file && file.toLowerCase() !== 'inherit'
  const usable = named && (!moved || (modelFits(engine, file) && !file.toLowerCase().startsWith('claude')))
  const own = usable ? `Default (${file})` : 'Default model'
  const picked = engineChatModel(engine, src)
  // A pick stays in the menu, checked, before the CLI listing answers or after it stops listing that model.
  const list = picked !== undefined && !models.includes(picked) ? [picked, ...models] : models
  const name = ENGINE_LABEL[engine]
  return {
    label: picked ?? own,
    title:
      picked !== undefined
        ? "Picked by hand. Default goes back to the agent's model."
        : `The agent's model in Agent Studio. ${name} agents run no command models.`,
    current: picked ?? null,
    options: [{ model: null, label: own }, ...list.map((m) => ({ model: m, label: m }))],
    reloads: !src.fresh
  }
}

/** The agent's command leading the text (after a `/todo`), when it names a model: the server resolves the same one. */
function typedCommand(agent: AgentSummary, text: string): { name: string; model: CommandModel } | null {
  const lead = leadingCommand(splitTodo(text).rest)
  const cmd = lead ? agent.commands?.find((c) => c.name === lead.name) : undefined
  return cmd?.model ? { name: cmd.name, model: cmd.model } : null
}
