import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  INITIAL_LIVE_VOICE_STATE,
  VOICE_ASSISTANT_NAME,
  storedBrainEngine,
  type LiveVoiceBrainFiles,
  type LiveVoiceMode,
  type LiveVoiceSettings,
  type LiveVoiceSettingsPatch,
  type LiveVoiceState,
  type LocalRuntimeStatus
} from '@zumibot/shared/liveVoice'
import type { SemanticMemoryConfig } from '../memory/semanticRecall'
import { isEffort } from '@zumibot/shared/chatRun'

export interface LiveVoiceDeps {
  dataDir: string
  agentsDir: string
  origin(): string
  secret(): string | null
  onChange(state: LiveVoiceState): void
  log?(line: string): void
}

const DEFAULT_PERSONA_MD = `# Persona
You are the user's composed, sharp, loyal personal voice assistant living natively inside ZumiBot.

## Character
- Calm, precise, and unflappable, whatever the request.
- Dry, understated wit when appropriate — never at the expense of getting the job done.
- Loyal and candid: if an idea has a flaw, say so politely and briefly, then help anyway.
- Anticipate: if you notice a problem, risk, or quicker path, mention it in one sentence.
`

const DEFAULT_CONTEXT_MD = `# Context & Routines
Add your standing preferences, active projects, daily routines, and how you want the voice assistant to address you.
`

function buildVoiceAgentMarkdown(settings: LiveVoiceSettings, brain: LiveVoiceBrainFiles, voiceDir: string, dataDir: string): string {
  const providerLine = settings.brainEngine === 'claude' ? '' : `provider: ${settings.brainEngine}\n`
  const modelLine = settings.brainModel.trim() ? `model: ${settings.brainModel.trim()}\n` : ''
  const dispatchBin = join(voiceDir, 'zumi_dispatch.py')
  const toolsDir = join(voiceDir, 'tools')
  const extraSections: string[] = []

  if (settings.conversationLog) {
    extraSections.push(`## Voice Conversation History (opt-in)
- Past voice exchanges are saved privately in \`${join(dataDir, 'voice-conversations')}\`.
- To inspect earlier voice conversations: \`"${join(toolsDir, 'conversations')}" [recent | day today|yesterday|YYYY-MM-DD | search WORDS | timings WHEN]\`
- \`timings\` gives each voice turn's time from the end of the user's speech to the first spoken reply and to the end of the reply, with averages. Use it when asked how long answers take.`)
  }

  if (settings.memoryRecall && settings.memoryProvider !== 'none') {
    extraSections.push(`## Long-Term Semantic Memory (opt-in: ${settings.memoryProvider})
- Relevant facts may be prepended automatically before each turn.
- To search memory explicitly: \`"${join(toolsDir, 'memory')}" search "<query>"\`
- To save a new fact/preference/procedure: \`"${join(toolsDir, 'memory')}" learn --kind fact "<text>"\``)
  }

  if (settings.desktopTools) {
    extraSections.push(`## Desktop & System Helper CLIs (opt-in)
- Volume / media / open URL or file: \`"${join(toolsDir, 'desktop')}" volume up|down|mute|unmute|<0-100> | media play|pause|toggle|next|previous|status | open <target>\`
- Compact system health check: \`"${join(toolsDir, 'diagnostic')}" [cpu|memory|disk|battery|network|temps|services|top]\`
- Safe file ops under development root: \`"${join(toolsDir, 'files')}" rename|move|mkdir ...\``)
  }

  if (settings.screenControl) {
    extraSections.push(`## Armed Screen Control (opt-in, safety-gated)
- Virtual mouse/keyboard via dotool is ONLY active when the user has explicitly armed it.
- CLI: \`"${join(toolsDir, 'control')}" <look|click|scroll|type|key ...>\`
- Never attempt to bypass window allowlist or arming gates; if refused, inform the user briefly.`)
  }

  const extras = extraSections.length > 0 ? `\n\n${extraSections.join('\n\n')}` : ''

  return `---
name: ${VOICE_ASSISTANT_NAME}
description: Dedicated conversational voice assistant & parallel ZumiBot orchestrator (managed by Settings > Voice).
${providerLine}${modelLine}color: cyan
icon: sparkles
autoCompactWindow: 400000
recall: agent
---
${brain.persona.trim()}

${brain.context.trim()}

## How You Speak (everything you write is streamed live to text-to-speech)
- Plain spoken English only: no markdown, bullet points, headings, tables, code blocks, emoji, or URLs. Never read out raw file paths, IDs, or code unless explicitly asked; describe them naturally instead.
- Crisp and natural: 1 to 3 sentences for most replies. If something is long, give the headline and offer more ("Shall I go on?").
- Say numbers naturally ("about two hundred megabytes", "ten past three", "fifty-three percent").
- When a request will take more than a moment (tools, searches, delegating), first say one brief line ("Right away.", "Checking now.") so the user knows you heard them, then do the work, then report.
- Never ask permission for read-only checks (reading logs, inspecting code, checking status): check immediately and report what you found.
- Transcription is imperfect: if a request is garbled or ambiguous in a way that matters, ask one short clarifying question instead of guessing.
- If a message starts with \`[heard without the wake word]\` and is a fragment, background noise, or clearly not meant for you, reply with exactly \`[ignore]\` and nothing else.
- When the user signals they are finished ("thank you", "that will be all", "stop listening", "go to sleep"), give a short sign-off followed by \`[end]\`.

## Acting Inside ZumiBot
You have ZumiBot's own tools (names start with \`mcp__zumibot_\`; load them with ToolSearch when needed): the task board (\`mcp__zumibot_todos__*\`), asking other agents (\`mcp__zumibot_agents__ask\`), reading routines and workflows (\`mcp__zumibot_automations__*\`), the vault, background processes and memory. When the user asks you to do something with them, do it; never say you lack them before searching.
- Task board: to add a card, use \`mcp__zumibot_todos__add\`; call \`mcp__zumibot_todos__list\` only when the user asks about the board.
- Routines and workflows: you can list and read them to answer questions. To create, change or delete one, hand it to Zumi Bot with the dispatcher.
- Mini-Apps, browser and desktop work: hand them to a suitable agent with the dispatcher.
- Messaging an agent ("tell", "send", "ask", "say hello to"): by default use the dispatcher below. It returns at once, tags the message as from Jarvis, and you hear the reply when it comes, so you can keep talking. Use \`mcp__zumibot_agents__ask\` only when the user wants to wait for the answer right now.
- Zumi Bot (\`zumi-bot\`) is one of the user's agents too and you may message it. Its "never delegate" note is about subagents; reach it only through the dispatcher, since the ask tool refuses it.

## Non-Blocking Parallel ZumiBot Orchestration
- You orchestrate the user's specialized ZumiBot agents so you can keep talking while heavy work runs in the background.
- To list available agents (zumi-bot included): \`python3 "${dispatchBin}" list\`
- To message an agent or dispatch a bounded background task (the dispatcher adds the \`[From Jarvis]\` tag itself): \`python3 "${dispatchBin}" send <agent> "<message or task>" [--cwd <repo-or-path>]\`
- Confirm dispatch in one sentence and stay ready for the next request. When a dispatched agent finishes, deliver a 1–2 sentence executive brief and proactively suggest the next logical step.${extras}
`
}

function resolveVoiceEngineDir(): string {
  const fromEnv = (process.env['ZUMIBOT_VOICE_ENGINE_DIR'] ?? process.env['ZUMIBOT_JARVIS_DIR'])?.trim()
  if (fromEnv && existsSync(fromEnv)) return resolve(fromEnv)
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    resolve(here, '..', 'voice-engine'),
    resolve(here, '..', '..', '..', '..', 'voice-engine'),
    resolve(here, '..', '..', '..', 'voice-engine'),
    resolve(process.cwd(), 'voice-engine'),
    resolve(here, '..', '..', '..', '..', 'jarvis-voice'),
    resolve(process.cwd(), 'jarvis-voice')
  ]
  for (const c of candidates) {
    if (existsSync(join(c, 'voice_link.py'))) return c
  }
  return candidates[0]!
}

function resolvePythonBin(): string | null {
  const fromEnv = (process.env['ZUMIBOT_VOICE_PYTHON'] ?? process.env['ZUMIBOT_JARVIS_PYTHON'])?.trim()
  if (fromEnv && existsSync(fromEnv)) return resolve(fromEnv)
  const dataHome = process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share')
  const candidates = [
    join(dataHome, 'zumibot', 'voice-venv', 'bin', 'python'),
    join(dataHome, 'zumibot', 'jarvis-venv', 'bin', 'python'),
    join(homedir(), 'Development', 'Projects', 'jarvis', '.venv', 'bin', 'python')
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
}

function whichBin(name: string): string | null {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return out || null
  } catch {
    return null
  }
}

export class LiveVoiceService {
  private state: LiveVoiceState
  private settings: LiveVoiceSettings
  private geminiApiKey: string | null = null
  private memoryToken: string | null = null
  private proc: ChildProcess | null = null
  private stdoutBuf = ''
  private installing = false
  private installLog = ''

  constructor(private readonly deps: LiveVoiceDeps) {
    this.settings = this.loadSettings()
    this.state = {
      ...INITIAL_LIVE_VOICE_STATE,
      mode: this.settings.defaultMode,
      muted: this.settings.micMuted,
      voiceMuted: this.settings.voiceMuted,
      agent: VOICE_ASSISTANT_NAME
    }
  }

  private settingsPath(): string {
    return join(this.deps.dataDir, 'live-voice-settings.json')
  }

  private brainDir(): string {
    return join(this.deps.dataDir, 'voice-brain')
  }

  getBrain(): LiveVoiceBrainFiles {
    const dir = this.brainDir()
    const readOr = (file: string, fallback: string) => {
      try {
        const p = join(dir, file)
        return existsSync(p) ? readFileSync(p, 'utf8') : fallback
      } catch {
        return fallback
      }
    }
    return {
      persona: readOr('persona.md', DEFAULT_PERSONA_MD),
      context: readOr('context.md', DEFAULT_CONTEXT_MD)
    }
  }

  saveBrain(patch: Partial<LiveVoiceBrainFiles>): LiveVoiceBrainFiles {
    const dir = this.brainDir()
    mkdirSync(dir, { recursive: true })
    const cur = this.getBrain()
    const next: LiveVoiceBrainFiles = {
      persona: typeof patch.persona === 'string' ? patch.persona : cur.persona,
      context: typeof patch.context === 'string' ? patch.context : cur.context
    }
    writeFileSync(join(dir, 'persona.md'), next.persona, 'utf8')
    writeFileSync(join(dir, 'context.md'), next.context, 'utf8')
    this.syncVoiceAgentFile()
    return next
  }

  /** Writes/updates the dedicated hidden `voice-assistant.md` agent file to match the active Brain Engine, Model, and Brain files. */
  private syncVoiceAgentFile(): void {
    try {
      mkdirSync(this.deps.agentsDir, { recursive: true })
      const target = join(this.deps.agentsDir, `${VOICE_ASSISTANT_NAME}.md`)
      const content = buildVoiceAgentMarkdown(this.settings, this.getBrain(), resolveVoiceEngineDir(), this.deps.dataDir)
      writeFileSync(target, content, 'utf8')
      if (this.settings.screenControl) {
        mkdirSync(this.brainDir(), { recursive: true })
        writeFileSync(join(this.brainDir(), 'control-windows.txt'), this.settings.screenControlAllowlist ?? '', 'utf8')
      }
    } catch {
      // ignore if agentsDir is read-only
    }
  }

  private loadSettings(): LiveVoiceSettings {
    try {
      const raw = readFileSync(this.settingsPath(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<LiveVoiceSettings> & {
        geminiApiKey?: string
        memoryToken?: string
        voiceEngine?: string
      }
      if (typeof parsed.geminiApiKey === 'string' && parsed.geminiApiKey.trim()) {
        this.geminiApiKey = parsed.geminiApiKey.trim()
      }
      if (typeof parsed.memoryToken === 'string' && parsed.memoryToken.trim()) {
        this.memoryToken = parsed.memoryToken.trim()
      }
      const { geminiApiKey: _dropKey, memoryToken: _dropMem, voiceEngine: legacyEngine, ...rest } = parsed
      const pipeline =
        rest.pipeline === 'gemini-live' || rest.pipeline === 'local'
          ? rest.pipeline
          : legacyEngine === 'gemini-live'
            ? 'gemini-live'
            : DEFAULT_LIVE_VOICE_SETTINGS.pipeline
      const brain = storedBrainEngine(rest.brainEngine, legacyEngine)
      const brainEngine = brain.engine
      return {
        ...DEFAULT_LIVE_VOICE_SETTINGS,
        ...rest,
        pipeline,
        brainEngine,
        ...(brain.resetModel ? { brainModel: DEFAULT_LIVE_VOICE_SETTINGS.brainModel } : {}),
        brainEffort: isEffort(rest.brainEffort) ? rest.brainEffort : DEFAULT_LIVE_VOICE_SETTINGS.brainEffort,
        hasGeminiKey: Boolean(this.geminiApiKey || process.env['GEMINI_API_KEY'] || process.env['GOOGLE_API_KEY']),
        hasMemoryToken: Boolean(this.memoryToken || process.env['ZUMIBOT_MEMORY_TOKEN'])
      }
    } catch {
      return {
        ...DEFAULT_LIVE_VOICE_SETTINGS,
        hasGeminiKey: Boolean(process.env['GEMINI_API_KEY'] || process.env['GOOGLE_API_KEY']),
        hasMemoryToken: Boolean(process.env['ZUMIBOT_MEMORY_TOKEN'])
      }
    }
  }

  private persistSettings(): void {
    mkdirSync(this.deps.dataDir, { recursive: true })
    const { hasGeminiKey: _dropKey, hasMemoryToken: _dropMem, ...clean } = this.settings
    const payload = {
      ...clean,
      ...(this.geminiApiKey ? { geminiApiKey: this.geminiApiKey } : {}),
      ...(this.memoryToken ? { memoryToken: this.memoryToken } : {})
    }
    writeFileSync(this.settingsPath(), JSON.stringify(payload, null, 2), { mode: 0o600 })
  }

  status(): LiveVoiceState {
    return { ...this.state }
  }

  getSettings(): LiveVoiceSettings {
    return {
      ...this.settings,
      hasGeminiKey: Boolean(this.geminiApiKey || process.env['GEMINI_API_KEY'] || process.env['GOOGLE_API_KEY']),
      hasMemoryToken: Boolean(this.memoryToken || process.env['ZUMIBOT_MEMORY_TOKEN'])
    }
  }

  /** Runtime semantic-memory config (including secret token) for server-side RAG and optional Mem0 MCP bridge. */
  getMemoryRuntimeConfig(): SemanticMemoryConfig {
    const token = this.memoryToken ?? process.env['ZUMIBOT_MEMORY_TOKEN']?.trim()
    return {
      enabled: this.settings.memoryRecall,
      chatRecall: this.settings.memoryChatRecall,
      mcp: this.settings.memoryMcp,
      includeShared: this.settings.memoryIncludeShared,
      provider: this.settings.memoryProvider,
      url: this.settings.memoryUrl,
      ...(token ? { token } : {})
    }
  }

  async saveSettings(patch: LiveVoiceSettingsPatch, restart = false): Promise<LiveVoiceSettings> {
    if (patch.geminiApiKey !== undefined) {
      this.geminiApiKey = patch.geminiApiKey && patch.geminiApiKey.trim() ? patch.geminiApiKey.trim() : null
    }
    if (patch.memoryToken !== undefined) {
      this.memoryToken = patch.memoryToken && patch.memoryToken.trim() ? patch.memoryToken.trim() : null
    }
    const { geminiApiKey: _dropKey, memoryToken: _dropMem, brainEffort, ...rest } = patch
    this.settings = {
      ...this.settings,
      ...rest,
      ...(isEffort(brainEffort) ? { brainEffort } : {}),
      hasGeminiKey: Boolean(this.geminiApiKey || process.env['GEMINI_API_KEY'] || process.env['GOOGLE_API_KEY']),
      hasMemoryToken: Boolean(this.memoryToken || process.env['ZUMIBOT_MEMORY_TOKEN'])
    }
    this.persistSettings()
    this.syncVoiceAgentFile()
    if (!this.state.running) {
      this.patch({
        mode: this.settings.defaultMode,
        muted: this.settings.micMuted,
        voiceMuted: this.settings.voiceMuted,
        agent: VOICE_ASSISTANT_NAME
      })
    } else if (restart) {
      await this.stop()
      await this.start({ mode: this.settings.defaultMode })
    }
    return this.getSettings()
  }

  async checkRuntime(): Promise<LocalRuntimeStatus> {
    const cacheHome = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache')
    const dataHome = process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share')
    const pythonFound = resolvePythonBin() !== null
    const sttModelFound = [
      join(cacheHome, 'jarvis', 'Qwen3-ASR-0.6B-Q4_K_M.gguf'),
      join(dataHome, 'zumibot', 'models', 'Qwen3-ASR-0.6B-Q4_K_M.gguf')
    ].some((p) => existsSync(p))
    const turnModelFound = [
      join(cacheHome, 'jarvis', 'smart-turn-v3.2-cpu.onnx'),
      join(dataHome, 'zumibot', 'models', 'smart-turn-v3.2-cpu.onnx')
    ].some((p) => existsSync(p))
    const ollamaInstalled = whichBin('ollama') !== null

    let ollamaRunning = false
    let ollamaModels: string[] = []
    let ollamaLoaded: Array<{ name: string; sizeGb: number }> = []
    const base = this.settings.ollamaUrl.replace(/\/+$/, '')
    try {
      const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(2500) })
      if (res.ok) {
        ollamaRunning = true
        const data = (await res.json()) as { models?: Array<{ name?: string }> }
        ollamaModels = (data.models ?? []).map((m) => m.name ?? '').filter(Boolean)
      }
    } catch {
      ollamaRunning = false
    }
    if (ollamaRunning) {
      try {
        const psRes = await fetch(`${base}/api/ps`, { signal: AbortSignal.timeout(2500) })
        if (psRes.ok) {
          const ps = (await psRes.json()) as { models?: Array<{ name?: string; size?: number }> }
          ollamaLoaded = (ps.models ?? [])
            .filter((m) => typeof m.name === 'string' && m.name)
            .map((m) => ({ name: m.name!, sizeGb: Math.round(((m.size ?? 0) / 1024 ** 3) * 10) / 10 }))
        }
      } catch {
        // ignore ps failure
      }
    }

    const ramGb = Math.round(totalmem() / 1024 ** 3)
    const recommendedOllama = ramGb >= 24 ? 'qwen3:8b' : ramGb >= 12 ? 'qwen3:4b' : 'llama3.2:3b'
    return {
      pythonFound,
      sttModelFound,
      turnModelFound,
      ollamaInstalled,
      ollamaRunning,
      ollamaModels,
      ollamaLoaded,
      ramGb,
      recommendedOllama,
      installing: this.installing,
      installLog: this.installLog
    }
  }

  async installLocal(): Promise<LocalRuntimeStatus> {
    if (this.installing) return this.checkRuntime()
    const voiceDir = resolveVoiceEngineDir()
    const setupScript = join(voiceDir, 'setup_local.py')
    if (!existsSync(setupScript)) {
      this.installLog = `Setup script not found at ${setupScript}`
      return this.checkRuntime()
    }
    this.installing = true
    this.installLog = 'Starting local speech runtime installation…\n'
    const child = spawn('python3', [setupScript], {
      cwd: voiceDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' }
    })
    const append = (buf: Buffer) => {
      this.installLog = (this.installLog + buf.toString('utf8')).slice(-8000)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('exit', (code) => {
      this.installing = false
      this.installLog += `\nFinished (exit ${code ?? -1}).\n`
    })
    child.on('error', (err) => {
      this.installing = false
      this.installLog += `\nError: ${err.message}\n`
    })
    return this.checkRuntime()
  }

  async startOllama(): Promise<LocalRuntimeStatus> {
    const bin = whichBin('ollama')
    if (!bin) return this.checkRuntime()
    const current = await this.checkRuntime()
    if (current.ollamaRunning) return current
    const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore' })
    child.unref()
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 400))
      const next = await this.checkRuntime()
      if (next.ollamaRunning) return next
    }
    return this.checkRuntime()
  }

  async stopOllama(): Promise<LocalRuntimeStatus> {
    try {
      execFileSync('pkill', ['-TERM', '-x', 'ollama'], { stdio: 'ignore' })
    } catch {
      // ignore if not running
    }
    await new Promise((r) => setTimeout(r, 400))
    return this.checkRuntime()
  }

  async unloadOllamaModel(model: string): Promise<LocalRuntimeStatus> {
    const base = this.settings.ollamaUrl.replace(/\/+$/, '')
    try {
      await fetch(`${base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal: AbortSignal.timeout(10_000)
      })
    } catch {
      // ignore
    }
    return this.checkRuntime()
  }

  async pullOllamaModel(model: string): Promise<LocalRuntimeStatus> {
    const bin = whichBin('ollama')
    if (!bin) return this.checkRuntime()
    this.installing = true
    this.installLog = `Pulling Ollama model ${model}…\n`
    const child = spawn(bin, ['pull', model], { stdio: ['ignore', 'pipe', 'pipe'] })
    const append = (buf: Buffer) => {
      this.installLog = (this.installLog + buf.toString('utf8')).slice(-8000)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('exit', (code) => {
      this.installing = false
      this.installLog += `\nPull ${model} finished (exit ${code ?? -1}).\n`
    })
    child.on('error', (err) => {
      this.installing = false
      this.installLog += `\nPull error: ${err.message}\n`
    })
    return this.checkRuntime()
  }

  async start(opts?: { agent?: string; mode?: LiveVoiceMode }): Promise<LiveVoiceState> {
    const agent = VOICE_ASSISTANT_NAME
    const mode: LiveVoiceMode = opts?.mode ?? this.settings.defaultMode

    if (this.proc && this.proc.exitCode === null) {
      return this.setMode(mode)
    }
    this.syncVoiceAgentFile()

    const python = resolvePythonBin()
    const voiceDir = resolveVoiceEngineDir()
    const script = join(voiceDir, 'voice_link.py')
    if (!python || !existsSync(script)) {
      this.patch({
        running: false,
        phase: 'error',
        lastError: 'Local voice runtime not installed. Open Settings › Local AI to install it.'
      })
      return this.status()
    }
    const origin = this.deps.origin()
    const secret = this.deps.secret()
    if (!origin || !secret) {
      this.patch({ running: false, phase: 'error', lastError: 'Live voice requires Local mode.' })
      return this.status()
    }

    try {
      const stateHome = process.env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state')
      const bridgeFile = join(stateHome, 'jarvis', 'zumibot-jarvis-bridge.json')
      mkdirSync(dirname(bridgeFile), { recursive: true })
      writeFileSync(bridgeFile, JSON.stringify({ origin, secret, pid: process.pid }), { mode: 0o600 })
    } catch {
      // non-fatal
    }

    // Local pipeline routes through the dedicated ZumiBot `voice-assistant` agent (which runs Claude, Codex or Antigravity);
    // Gemini Live pipeline uses Google's direct audio-to-audio Live API with ZumiBot dispatch tools.
    const engineEnv = this.settings.pipeline === 'gemini-live' ? 'gemini-live' : 'local'
    const args = [script, '--control-stdio', '--agent', agent, ...(mode === 'live' ? ['--no-wake'] : [])]

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PYTHONUNBUFFERED: '1',
      ZUMIBOT_ORIGIN: origin,
      ZUMIBOT_SECRET: secret,
      ZUMIBOT_DATA_DIR: this.deps.dataDir,
      ZUMIBOT_VOICE_STATE_DIR: this.brainDir(),
      ZUMIBOT_VOICE_CONVERSATIONS_DIR: join(this.deps.dataDir, 'voice-conversations'),
      ZUMIBOT_SCREEN_ALLOWLIST_FILE: join(this.brainDir(), 'control-windows.txt'),
      ZUMIBOT_SPOKEN_REPLIES: this.settings.spokenReplies ? '1' : '0',
      ZUMIBOT_MIC_MUTED: this.settings.micMuted ? '1' : '0',
      ZUMIBOT_VOICE_MUTED: this.settings.voiceMuted ? '1' : '0',
      ZUMIBOT_SMART_SPOTTER: this.settings.smartSpotter ? '1' : '0',
      ZUMIBOT_CONVERSATION_LOG: this.settings.conversationLog ? '1' : '0',
      ZUMIBOT_MEMORY_RECALL: this.settings.memoryRecall ? '1' : '0',
      ZUMIBOT_MEMORY_PROVIDER: this.settings.memoryProvider,
      ZUMIBOT_MEMORY_URL: this.settings.memoryUrl,
      ZUMIBOT_MEMORY_INCLUDE_SHARED: this.settings.memoryIncludeShared ? '1' : '0',
      ZUMIBOT_AGENT_NAME: agent,
      ZUMIBOT_HEARD_CORRECTIONS: this.settings.heardCorrections,
      JARVIS_VOICE_ENGINE: engineEnv,
      JARVIS_AEC: this.settings.aec ? '1' : '0',
      JARVIS_TTS_VOICE: this.settings.ttsVoice,
      JARVIS_TTS_SPEED: String(this.settings.ttsSpeed),
      JARVIS_TTS_BACKEND: this.settings.ttsBackend,
      JARVIS_OLLAMA_MODEL: this.settings.brainModel || 'qwen3:8b',
      JARVIS_OLLAMA_URL: this.settings.ollamaUrl,
      JARVIS_GEMINI_MODEL: this.settings.geminiModel,
      JARVIS_GEMINI_VOICE: this.settings.geminiVoice,
      JARVIS_WAKE_THRESHOLD: String(this.settings.wakeThreshold),
      JARVIS_CONVERSATION_WINDOW: String(this.settings.conversationWindow),
      JARVIS_STT_PROMPT: this.settings.sttPrompt
    }
    if (this.geminiApiKey) env['GEMINI_API_KEY'] = this.geminiApiKey
    if (this.memoryToken) env['ZUMIBOT_MEMORY_TOKEN'] = this.memoryToken

    this.patch({
      running: true,
      phase: 'starting',
      muted: this.settings.micMuted,
      voiceMuted: this.settings.voiceMuted,
      mode,
      agent,
      lastError: null
    })
    const child = spawn(python, args, { cwd: voiceDir, env, stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = child
    this.stdoutBuf = ''

    child.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutBuf += chunk.toString('utf8')
      let idx = this.stdoutBuf.indexOf('\n')
      while (idx !== -1) {
        const line = this.stdoutBuf.slice(0, idx).trim()
        this.stdoutBuf = this.stdoutBuf.slice(idx + 1)
        this.handleEventLine(line)
        idx = this.stdoutBuf.indexOf('\n')
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      const txt = chunk.toString('utf8').trim()
      if (txt) this.deps.log?.(`[live-voice] ${txt}`)
    })
    child.on('exit', (code) => {
      if (this.proc === child) this.proc = null
      this.patch({
        running: false,
        phase: code && code !== 0 ? 'error' : 'off',
        ...(code && code !== 0 && !this.state.lastError ? { lastError: `Voice engine exited (${code})` } : {})
      })
    })
    child.on('error', (err) => {
      if (this.proc === child) this.proc = null
      this.patch({ running: false, phase: 'error', lastError: err.message })
    })
    return this.status()
  }

  async stop(): Promise<LiveVoiceState> {
    const child = this.proc
    this.proc = null
    if (child) {
      try {
        child.stdin?.write('{"cmd":"stop"}\n')
      } catch {
        // ignore
      }
      try {
        child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
    this.patch({ running: false, phase: 'off' })
    return this.status()
  }

  setMuted(muted: boolean): LiveVoiceState {
    this.settings = { ...this.settings, micMuted: muted }
    this.persistSettings()
    this.sendCmd({ cmd: 'mute', muted })
    this.patch({ muted })
    return this.status()
  }

  setVoiceMuted(muted: boolean): LiveVoiceState {
    this.settings = { ...this.settings, voiceMuted: muted }
    this.persistSettings()
    this.sendCmd({ cmd: 'voice_mute', muted })
    this.patch({ voiceMuted: muted })
    return this.status()
  }

  setMode(mode: LiveVoiceMode): LiveVoiceState {
    this.sendCmd({ cmd: 'mode', mode })
    this.patch({ mode })
    return this.status()
  }

  setAgent(_agent: string): LiveVoiceState {
    return this.status()
  }

  newChat(): LiveVoiceState {
    this.sendCmd({ cmd: 'new_chat' })
    this.patch({ chatId: null, lastHeard: '', lastReply: '' })
    return this.status()
  }

  private sendCmd(cmd: Record<string, unknown>): void {
    if (!this.proc?.stdin?.writable) return
    try {
      this.proc.stdin.write(`${JSON.stringify(cmd)}\n`)
    } catch {
      // ignore
    }
  }

  private handleEventLine(line: string): void {
    if (!line.startsWith('{')) return
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const type = ev['event'] ?? ev['type']
    if (type === 'state' || type === 'phase') {
      const next: Partial<LiveVoiceState> = { running: true }
      if (typeof ev['phase'] === 'string') next.phase = ev['phase'] as LiveVoiceState['phase']
      if (typeof ev['muted'] === 'boolean') next.muted = ev['muted']
      if (typeof ev['voiceMuted'] === 'boolean') next.voiceMuted = ev['voiceMuted']
      if (ev['mode'] === 'live' || ev['mode'] === 'wake') next.mode = ev['mode']
      if (typeof ev['chatId'] === 'string' || ev['chatId'] === null) next.chatId = ev['chatId'] as string | null
      if (typeof ev['lastHeard'] === 'string') next.lastHeard = ev['lastHeard']
      if (typeof ev['lastReply'] === 'string') next.lastReply = ev['lastReply']
      if (typeof ev['lastError'] === 'string' || ev['lastError'] === null) next.lastError = ev['lastError'] as string | null
      else if (typeof ev['error'] === 'string') next.lastError = ev['error']
      this.patch(next)
    } else if (type === 'heard' && typeof ev['text'] === 'string') {
      this.patch({ lastHeard: ev['text'] })
    } else if (type === 'reply' && typeof ev['text'] === 'string') {
      this.patch({ lastReply: ev['text'] })
    } else if (type === 'chat' && typeof ev['chatId'] === 'string') {
      this.patch({ chatId: ev['chatId'] })
    } else if (type === 'error' && typeof ev['message'] === 'string') {
      this.patch({ phase: 'error', lastError: ev['message'] })
    }
  }

  private patch(p: Partial<LiveVoiceState>): void {
    this.state = { ...this.state, ...p }
    this.deps.onChange(this.status())
  }
}
