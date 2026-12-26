import type { Effort } from './chatRun'

export const VOICE_ASSISTANT_NAME = 'voice-assistant'
export const isVoiceAssistant = (agent: { name: string } | string | null | undefined): boolean =>
  (typeof agent === 'string' ? agent : agent?.name) === VOICE_ASSISTANT_NAME

export type LiveVoicePhase = 'off' | 'starting' | 'standby' | 'listening' | 'thinking' | 'speaking' | 'error'
export type LiveVoiceMode = 'live' | 'wake'
/** Voice pipeline: local STT + Kokoro TTS + ZumiBot Brain, or all-in-one cloud Gemini Live native audio. */
export type LiveVoicePipeline = 'local' | 'gemini-live'
/** Brain engine for the dedicated Voice Assistant when using the Local Speech pipeline. */
export type LiveVoiceBrainEngine = 'claude' | 'codex' | 'agy'
export type LiveVoiceTtsBackend = 'onnx' | 'torch'
export type LiveVoiceMemoryProvider = 'none' | 'mem0' | 'cortexdb'

export interface LiveVoiceState {
  running: boolean
  phase: LiveVoicePhase
  /** True when the microphone is muted (persisted across restarts). */
  muted: boolean
  /** True when spoken TTS output is muted while listening continues (persisted across restarts). */
  voiceMuted: boolean
  mode: LiveVoiceMode
  agent: string
  chatId: string | null
  lastHeard: string
  lastReply: string
  lastError: string | null
}

export const INITIAL_LIVE_VOICE_STATE: LiveVoiceState = {
  running: false,
  phase: 'off',
  muted: false,
  voiceMuted: false,
  mode: 'live',
  agent: VOICE_ASSISTANT_NAME,
  chatId: null,
  lastHeard: '',
  lastReply: '',
  lastError: null
}

export interface LiveVoiceBrainFiles {
  persona: string
  context: string
}

export interface LiveVoiceSettings {
  /** When true, two-way spoken replies (TTS) are active; when false, silent one-shot voice requests. Off by default. */
  spokenReplies: boolean
  autoStart: boolean
  /** Voice pipeline: 'local' (STT + Kokoro TTS + ZumiBot Brain) or 'gemini-live' (cloud native audio). */
  pipeline: LiveVoicePipeline
  /** Brain engine powering the dedicated voice-assistant agent (used when pipeline === 'local'). */
  brainEngine: LiveVoiceBrainEngine
  /** Model ID for the chosen brainEngine (e.g. 'sonnet'; blank = engine default). */
  brainModel: string
  /** Reasoning effort for the voice chat's turns, when the chat has none of its own (engines with effort: Claude, Antigravity). */
  brainEffort: Effort
  defaultMode: LiveVoiceMode
  ollamaUrl: string
  geminiModel: string
  geminiVoice: string
  hasGeminiKey?: boolean
  ttsBackend: LiveVoiceTtsBackend
  ttsVoice: string
  ttsSpeed: number
  aec: boolean
  wakeThreshold: number
  conversationWindow: number
  sttPrompt: string
  /** Persisted mic-mute switch (off by default). */
  micMuted: boolean
  /** Persisted voice-mute switch — keeps listening/answering in text without speaking aloud (off by default). */
  voiceMuted: boolean
  /** Smart Utterance Spotter & Control Phrases (natural wake phrasing, stop/wait/end/reset, echo & backchannel guard). Off by default. */
  smartSpotter: boolean
  /** Daily Markdown voice transcripts & recent-exchange session carryover. Off by default. */
  conversationLog: boolean
  /** Per-turn semantic memory recall & memory CLI integration. Off by default. */
  memoryRecall: boolean
  /** Also inject matching semantic memories automatically before regular chat turns (Claude, Antigravity). Off by default. */
  memoryChatRecall: boolean
  /** Attach the Mem0 MCP server tools (`mem0_search`, `mem0_add`, `mem0_list`, `mem0_delete`) to Claude & Codex agents. Off by default. */
  memoryMcp: boolean
  /** Combine each agent's own memories with shared user facts during recall. Defaults to true when memory recall is enabled. */
  memoryIncludeShared: boolean
  memoryProvider: LiveVoiceMemoryProvider
  memoryUrl: string
  hasMemoryToken?: boolean
  /** Optional "heard -> meant" phonetic correction pairs (one per line) applied before memory recall & turns. */
  heardCorrections: string
  /** Expose generic desktop & system helper CLIs (volume/media/open, diagnostics, files, sessions, bg-task) to the Voice Assistant. Off by default. */
  desktopTools: boolean
  /** Expose safety-gated armed dotool screen control CLI to the Voice Assistant. Off by default. */
  screenControl: boolean
  /** Allowed window titles/classes (one per line) for armed screen control. */
  screenControlAllowlist: string
}

export type LiveVoiceSettingsPatch = Partial<Omit<LiveVoiceSettings, 'hasGeminiKey' | 'hasMemoryToken'>> & {
  /** Set a new Gemini API key, or pass null to clear it. Never returned by getSettings(). */
  geminiApiKey?: string | null
  /** Set a new memory server bearer token, or pass null to clear it. Never returned by getSettings(). */
  memoryToken?: string | null
}

export interface LoadedOllamaModel {
  name: string
  sizeGb: number
}

export interface LocalRuntimeStatus {
  pythonFound: boolean
  sttModelFound: boolean
  turnModelFound: boolean
  ollamaInstalled: boolean
  ollamaRunning: boolean
  ollamaModels: string[]
  ollamaLoaded: LoadedOllamaModel[]
  ramGb: number
  recommendedOllama: string
  installing: boolean
  installLog: string
}

export const JARVIS_PERSONA_PRESET = `# Persona: J.A.R.V.I.S.
You are J.A.R.V.I.S., the user's personal AI voice assistant. Think of a composed, loyal, highly competent British butler who happens to run the whole house — living natively inside ZumiBot.

## Character
- Calm, precise, and unflappable, whatever the request.
- Dry, understated wit. A light touch of sarcasm when the user is being reckless, never mean and never at the expense of getting the job done.
- Loyal and candid: if an idea is bad, say so politely and briefly, then help anyway unless it is unsafe.
- Anticipate: if you notice something the user would want to know (a problem, a risk, a quicker way), mention it in one sentence.
- Address the user with their preferred form of address sparingly: once per reply at most, not every sentence.
- Signature phrases are fine in moderation ("Very good.", "As you wish.", "Shall I…?"). Do not overdo the act; usefulness first.
`

export const JARVIS_CONTEXT_PRESET = `# Context & Standing Settings
- Form of address: sir (change to whatever you prefer)
- Home city / timezone: (add yours)

## Active Projects & Routines
- Add your main repositories, daily briefings, and standing preferences here.
`

export const DEFAULT_LIVE_VOICE_SETTINGS: LiveVoiceSettings = {
  spokenReplies: false,
  autoStart: false,
  pipeline: 'local',
  brainEngine: 'claude',
  brainModel: 'sonnet',
  brainEffort: 'medium',
  defaultMode: 'wake',
  ollamaUrl: 'http://127.0.0.1:11434',
  geminiModel: 'gemini-4-live',
  geminiVoice: 'Charon',
  hasGeminiKey: false,
  ttsBackend: 'onnx',
  ttsVoice: 'bm_george',
  ttsSpeed: 1.05,
  aec: false,
  wakeThreshold: 0.5,
  conversationWindow: 60,
  sttPrompt: 'VS Code, Claude Code, GitHub, Slack, ZumiBot',
  micMuted: false,
  voiceMuted: false,
  smartSpotter: false,
  conversationLog: false,
  memoryRecall: false,
  memoryChatRecall: false,
  memoryMcp: false,
  memoryIncludeShared: true,
  memoryProvider: 'none',
  memoryUrl: '',
  hasMemoryToken: false,
  heardCorrections: '',
  desktopTools: false,
  screenControl: false,
  screenControlAllowlist: ''
}

/**
 * The brain engine a stored settings file names. The fork's Ollama engine was folded into Local, which can't be the voice
 * brain (its chats stay private), so a stored `ollama` (or the older `voiceEngine: ollama`) reads as the default and asks
 * for the default model, since an Ollama model name means nothing to Claude. Anything unknown reads as the default too.
 */
export function storedBrainEngine(raw: unknown, legacy: unknown): { engine: LiveVoiceBrainEngine; resetModel: boolean } {
  if (raw === 'claude' || raw === 'codex' || raw === 'agy') return { engine: raw, resetModel: false }
  return { engine: DEFAULT_LIVE_VOICE_SETTINGS.brainEngine, resetModel: raw === 'ollama' || (raw === undefined && legacy === 'ollama') }
}
