/** Rules and fixed texts of agents that run on an Ollama or LM Studio model on this machine (docs/architecture/local-models.md). */

/** What a Local agent may use: nothing, or the CLI's own file and shell tools. */
export type LocalTools = 'none' | 'core'
export const LOCAL_CORE_TOOLS = ['Read', 'Edit', 'Write', 'Bash', 'Glob', 'Grep'] as const

/** What Settings › Local models shows. The token itself is never sent back. */
export interface LocalStatus {
  address: string | null
  tokenSet: boolean
}
export interface LocalModel {
  id: string
  /** Served through the local address but run elsewhere, so never usable. */
  cloud: boolean
  /** The window it is loaded with; null while it is not loaded or the server doesn't say. */
  context: number | null
}
export type LocalCheck = { ok: true; kind: 'ollama' | 'lmstudio'; models: LocalModel[] } | { ok: false; error: string }

export const LOCAL_TOKEN_MAX = 4_000

/** Below this the CLI's own prompt leaves no room for a chat. */
export const LOCAL_MIN_CONTEXT = 8_000
export const LOCAL_CORE_CONTEXT = 32_000
export const LOCAL_GOOD_CONTEXT = 64_000
/** The range an agent file's `localContext` accepts. */
export const LOCAL_CONTEXT_MIN = 1_000
export const LOCAL_CONTEXT_MAX = 10_000_000

export const LOCAL_PRESETS = { ollama: 'http://127.0.0.1:11434', lmstudio: 'http://127.0.0.1:1234' } as const

export const LOCAL_TEXT = {
  unreachable: "Can't reach your local model server. Start Ollama or LM Studio, then try again.",
  noModel: "This model isn't installed on your local server. Pick another in Agent Studio.",
  cloud: "This model runs in the cloud, so it can't be used by a Local agent.",
  claudeName: 'Rename this model on your server: Claude Code would mistake it for a Claude model.',
  address: 'The address must be http:// on this machine, such as http://127.0.0.1:11434.',
  small: "This model's context is too small to chat. Set it to at least 8,000 tokens in Ollama or LM Studio.",
  smallForTools: "This model's context is too small for cards. Set it to at least 32,000 tokens, or choose Chat only.",
  unknownContext: "ZumiBot can't read this model's context size. Enter it in Agent Studio.",
  needsModel: 'A Local agent needs a model.',
  oldCli: 'Local agents need a newer Claude Code. Update it, then try again.',
  failed: 'The local model stopped with an error.',
  noAddress: "Set your local model server's address in Settings › Local models first.",
  token: 'Your local model server refused the token. Check it in Settings › Local models.',
  board: 'The board is shared: your other agents can read this card.'
} as const

// Matched on the text as typed: URL would turn `http://2130706433` or `http://127.1` into a loopback address no one can read as one.
const LOOPBACK = /^http:\/\/(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::[1-9]\d{0,4})?\/?$/i

/** The origin of a model server on this machine, or null for any other address: a chat must never leave it. */
export function localAddress(v: unknown): string | null {
  if (typeof v !== 'string' || !LOOPBACK.test(v.trim())) return null
  try {
    return new URL(v.trim()).origin
  } catch {
    return null
  }
}

/** A reply may take a quarter of the window, up to what the CLI handles well. */
export const localMaxOutput = (context: number): number => Math.min(8_192, Math.floor(context / 4))

/** Whether Claude Code would read this name as one of Anthropic's models and assume their limits and features. */
export const looksLikeClaude = (model: string): boolean => /claude|opus|sonnet|haiku|fable/i.test(model)

/** Why a window can't be used, or null. An unknown one is refused, never guessed: a wrong guess loses the start of the chat. */
export function contextRefusal(context: number | null, tools: LocalTools): string | null {
  if (context === null) return LOCAL_TEXT.unknownContext
  if (context < LOCAL_MIN_CONTEXT) return LOCAL_TEXT.small
  return tools === 'core' && context < LOCAL_CORE_CONTEXT ? LOCAL_TEXT.smallForTools : null
}

/** `localTools:` in an agent file. Strict, like `provider:`. */
export const parseLocalTools = (v: unknown): LocalTools | null => (v === 'none' || v === 'core' ? v : null)

/** `localContext:` in an agent file. */
export const parseLocalContext = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= LOCAL_CONTEXT_MIN && v <= LOCAL_CONTEXT_MAX ? v : null
