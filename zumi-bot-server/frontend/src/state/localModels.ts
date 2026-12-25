// Pure rules for Local agents in Agent Studio and Settings › Local models.
import type { Engine } from '@zumibot/shared/engine'
import { isPrivateChat } from '@zumibot/shared/privateChat'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  LOCAL_GOOD_CONTEXT,
  LOCAL_TEXT,
  contextRefusal,
  looksLikeClaude,
  type LocalCheck,
  type LocalModel,
  type LocalTools
} from '@zumibot/shared/localModels'

export const LOCAL_PRIVATE_NOTE = "Private: ZumiBot does not send this agent's chats to hosted models."
export const LOCAL_COMMANDS_NOTE = 'Commands you approve can still use the network.'
export const LOCAL_SERVER_LABEL = { ollama: 'Ollama', lmstudio: 'LM Studio' } as const

export interface LocalModelChoice {
  value: string
  label: string
  disabled: boolean
  title?: string
}

/** Why a model the server lists can't be picked, or null. */
export const modelRefusal = (m: LocalModel): string | null =>
  m.cloud ? LOCAL_TEXT.cloud : looksLikeClaude(m.id) ? LOCAL_TEXT.claudeName : null

/** The model list: what the server has, and the saved model even when it is gone, so a save never drops it unseen. */
export function localModelChoices(model: string | null, check: LocalCheck | null): LocalModelChoice[] {
  const listed = check?.ok ? check.models : []
  const out = listed.map((m): LocalModelChoice => {
    const refusal = modelRefusal(m)
    return { value: m.id, label: m.id, disabled: refusal !== null, ...(refusal ? { title: refusal } : {}) }
  })
  if (model === null || listed.some((m) => m.id === model)) return out
  // Only a list that was read says a model is missing.
  return [{ value: model, label: check?.ok ? `${model} (not installed)` : model, disabled: false }, ...out]
}

/** What to say about a known window, or null when it is large enough or not known yet. */
export function localNote(context: number | null, tools: LocalTools): string | null {
  if (context === null) return null
  const refusal = contextRefusal(context, tools)
  if (refusal) return refusal
  return tools === 'core' && context < LOCAL_GOOD_CONTEXT ? 'Long cards may struggle below 64,000 tokens.' : null
}

/** The window the chosen model is loaded with; null while it is not loaded or the server doesn't say. */
export const loadedContext = (model: string | null, check: LocalCheck | null): number | null =>
  (check?.ok ? check.models.find((m) => m.id === model)?.context : null) ?? null

/** A model's line in Settings. */
export const modelLine = (m: LocalModel): string =>
  modelRefusal(m) ??
  (m.context === null ? 'Not loaded: its context size shows once it is.' : `${m.context.toLocaleString('en-US')} tokens of context`)

/** What a private chat's controls may offer: each of these sends the chat's text to a hosted model or off this machine, and the server refuses it. */
export function privateControls(meta: Pick<ChatMeta, 'private'>): { hostedVoice: boolean; aiRename: boolean; continueOn: boolean } {
  const open = !isPrivateChat(meta)
  return { hostedVoice: open, aiRename: open, continueOn: open }
}

/** The line under a running reply before any of it has arrived. A local model on a CPU may take minutes to load and read its prompt. */
export const waitingText = (engine: Engine, hasOutput: boolean): string =>
  engine === 'local' && !hasOutput ? 'The model is reading. This can take a few minutes…' : 'Working…'
