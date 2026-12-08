import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { UserContent } from '../chat/controlProtocol'
import { LineSplitter, type ResultEvent, type RunEvent } from '../chat/streamParser'
import type { RunHandle, RunOutcome } from '../engines/engine'
import type { RunCost } from '../usage/runCost'
import { normalizeOllamaUrl } from './ollamaInfo'

const MAX_TOOL_ROUNDS = 15
const MAX_TOOL_OUTPUT = 24_000
const BASH_TIMEOUT_MS = 60_000

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  thinking?: string
  tool_calls?: OllamaToolCall[]
  tool_name?: string
}

interface OllamaToolCall {
  function: {
    name: string
    arguments: Record<string, unknown> | string
  }
}

interface OllamaChatChunk {
  model?: string
  message?: {
    role?: string
    content?: string
    thinking?: string
    tool_calls?: OllamaToolCall[]
  }
  done?: boolean
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

export interface OllamaRunOptions {
  url: string
  dataDir: string
  cwd: string
  model: string
  systemPrompt: string
  prompt: UserContent
  sessionId: string | null
  env?: NodeJS.ProcessEnv
  fetch?: typeof fetch
  onEvent(e: RunEvent): void
}

const OLLAMA_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'Read',
      description: 'Read a text file from disk. Returns line-numbered contents.',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Absolute or workspace-relative file path' },
          offset: { type: 'number', description: '1-based start line (optional)' },
          limit: { type: 'number', description: 'Maximum lines to read (optional, default 200)' }
        },
        required: ['file_path']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'Write',
      description: 'Create or overwrite a file with the given content.',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Absolute or workspace-relative file path' },
          content: { type: 'string', description: 'Full file contents to write' }
        },
        required: ['file_path', 'content']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'Edit',
      description: 'Replace an exact substring in an existing file.',
      parameters: {
        type: 'object',
        properties: {
          file_path: { type: 'string', description: 'Absolute or workspace-relative file path' },
          old_string: { type: 'string', description: 'Exact text to replace' },
          new_string: { type: 'string', description: 'Replacement text' }
        },
        required: ['file_path', 'old_string', 'new_string']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'Glob',
      description: 'List files in a directory tree (ignores node_modules and .git).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Directory to search (default: workspace cwd)' },
          pattern: { type: 'string', description: 'Optional substring or extension filter (e.g. ".ts")' }
        }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'Grep',
      description: 'Search for a text or regex pattern across files in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Text or regex pattern to search for' },
          path: { type: 'string', description: 'File or directory to search (default: workspace cwd)' }
        },
        required: ['pattern']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'Bash',
      description: 'Execute a shell command in the workspace directory.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: 'Shell command to execute' }
        },
        required: ['command']
      }
    }
  }
] as const

function promptToText(prompt: UserContent): string {
  if (typeof prompt === 'string') return prompt
  return prompt
    .map((block) => (block.type === 'text' ? block.text : `[${block.type}]`))
    .filter(Boolean)
    .join('\n')
}

function resolvePath(cwd: string, raw: string): string {
  return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
}

function truncate(s: string): string {
  return s.length <= MAX_TOOL_OUTPUT ? s : `${s.slice(0, MAX_TOOL_OUTPUT)}\n... [truncated ${s.length - MAX_TOOL_OUTPUT} chars]`
}

function listFiles(root: string, filter: string, out: string[], limit = 200): void {
  if (out.length >= limit) return
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (out.length >= limit) return
    if (e.name === 'node_modules' || e.name === '.git' || e.name === '__pycache__') continue
    const full = join(root, e.name)
    if (e.isDirectory()) {
      listFiles(full, filter, out, limit)
    } else if (!filter || full.toLowerCase().includes(filter.toLowerCase())) {
      out.push(full)
    }
  }
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal
): Promise<{ content: string; isError: boolean }> {
  try {
    if (name === 'Read') {
      const p = resolvePath(cwd, String(args.file_path ?? ''))
      const raw = readFileSync(p, 'utf8')
      const lines = raw.split('\n')
      const start = Math.max(1, Number(args.offset) || 1)
      const limit = Math.max(1, Math.min(500, Number(args.limit) || 200))
      const slice = lines.slice(start - 1, start - 1 + limit)
      const formatted = slice.map((l, idx) => `${start + idx}: ${l}`).join('\n')
      return { content: truncate(formatted || '(empty file)'), isError: false }
    }
    if (name === 'Write') {
      const p = resolvePath(cwd, String(args.file_path ?? ''))
      const content = String(args.content ?? '')
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, content, 'utf8')
      return { content: `Wrote ${content.length} bytes to ${relative(cwd, p) || p}`, isError: false }
    }
    if (name === 'Edit') {
      const p = resolvePath(cwd, String(args.file_path ?? ''))
      const oldStr = String(args.old_string ?? '')
      const newStr = String(args.new_string ?? '')
      if (!oldStr) return { content: 'old_string must be non-empty', isError: true }
      const raw = readFileSync(p, 'utf8')
      if (!raw.includes(oldStr)) return { content: 'old_string not found in file', isError: true }
      const updated = raw.replace(oldStr, newStr)
      writeFileSync(p, updated, 'utf8')
      return { content: `Edited ${relative(cwd, p) || p}`, isError: false }
    }
    if (name === 'Glob') {
      const dir = args.path ? resolvePath(cwd, String(args.path)) : cwd
      const filter = typeof args.pattern === 'string' ? args.pattern.replace(/\*/g, '') : ''
      const out: string[] = []
      listFiles(dir, filter, out, 200)
      return { content: out.map((f) => relative(cwd, f) || f).join('\n') || '(no matches)', isError: false }
    }
    if (name === 'Grep') {
      const pattern = String(args.pattern ?? '')
      if (!pattern) return { content: 'pattern is required', isError: true }
      const target = args.path ? resolvePath(cwd, String(args.path)) : cwd
      const re = new RegExp(pattern, 'i')
      const files: string[] = []
      if (existsSync(target) && statSync(target).isFile()) files.push(target)
      else listFiles(target, '', files, 300)
      const hits: string[] = []
      for (const f of files) {
        if (hits.length >= 100) break
        try {
          const text = readFileSync(f, 'utf8')
          const lines = text.split('\n')
          for (let i = 0; i < lines.length && hits.length < 100; i++) {
            if (re.test(lines[i]!)) hits.push(`${relative(cwd, f)}:${i + 1}: ${lines[i]!.trim()}`)
          }
        } catch {
          // skip unreadable/binary
        }
      }
      return { content: truncate(hits.join('\n') || '(no matches)'), isError: false }
    }
    if (name === 'Bash') {
      const cmd = String(args.command ?? '').trim()
      if (!cmd) return { content: 'command is required', isError: true }
      return await new Promise((res) => {
        execFile(
          'bash',
          ['-lc', cmd],
          { cwd, env, timeout: BASH_TIMEOUT_MS, maxBuffer: 1024 * 1024, signal },
          (err, stdout, stderr) => {
            const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
            if (err) {
              res({ content: truncate(combined || err.message), isError: true })
            } else {
              res({ content: truncate(combined || '(no output)'), isError: false })
            }
          }
        )
      })
    }
    return { content: `Unknown tool: ${name}`, isError: true }
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), isError: true }
  }
}

function sessionPath(dataDir: string, sessionId: string): string {
  const safe = sessionId.replace(/[^A-Za-z0-9_-]/g, '')
  return join(dataDir, 'ollama-sessions', `${safe}.json`)
}

function loadSession(dataDir: string, sessionId: string): OllamaMessage[] | null {
  try {
    const p = sessionPath(dataDir, sessionId)
    if (!existsSync(p)) return null
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as unknown
    return Array.isArray(parsed) ? (parsed as OllamaMessage[]) : null
  } catch {
    return null
  }
}

function saveSession(dataDir: string, sessionId: string, messages: OllamaMessage[]): void {
  try {
    const p = sessionPath(dataDir, sessionId)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(messages), 'utf8')
  } catch {
    // ignore persistence errors
  }
}

function parseArgs(raw: Record<string, unknown> | string | undefined): Record<string, unknown> {
  if (!raw) return {}
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  return raw
}

/** Run one streaming Ollama `/api/chat` turn with automatic multi-step tool calling. */
export function runOllamaTurn(opts: OllamaRunOptions): RunHandle {
  const ac = new AbortController()
  let stopped = false
  const f = opts.fetch ?? globalThis.fetch
  const baseUrl = normalizeOllamaUrl(opts.url)

  const done: Promise<RunOutcome> = (async (): Promise<RunOutcome> => {
    const sessionId = opts.sessionId ?? `ollama-${randomUUID()}`
    let messages: OllamaMessage[] = []
    if (opts.sessionId) {
      const loaded = loadSession(opts.dataDir, opts.sessionId)
      if (loaded) messages = loaded
    }
    if (messages.length === 0 && opts.systemPrompt.trim()) {
      messages.push({ role: 'system', content: opts.systemPrompt.trim() })
    } else if (messages[0]?.role === 'system' && opts.systemPrompt.trim()) {
      messages[0] = { role: 'system', content: opts.systemPrompt.trim() }
    }
    messages.push({ role: 'user', content: promptToText(opts.prompt) })

    opts.onEvent({ kind: 'init', sessionId })

    let useTools = true
    let numTurns = 0
    let lastPromptTokens = 0
    let totalInputTokens = 0
    let totalOutputTokens = 0

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (stopped || ac.signal.aborted) break
        numTurns++

        const res = await f(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: opts.model,
            messages,
            stream: true,
            ...(useTools ? { tools: OLLAMA_TOOLS } : {})
          }),
          signal: ac.signal
        })

        if (!res.ok) {
          const errText = await res.text().catch(() => `HTTP ${res.status}`)
          // Some local models do not support tool calling; retry once without tools.
          if (useTools && res.status === 400 && /does not support tools/i.test(errText)) {
            useTools = false
            round--
            numTurns--
            continue
          }
          const result: ResultEvent = {
            kind: 'result',
            subtype: 'error',
            isError: true,
            numTurns,
            sessionId,
            denials: [],
            windows: {},
            uuid: null,
            cost: null
          }
          opts.onEvent(result)
          return { exitCode: 1, signal: null, stderr: errText, spawnError: null, result, stopped }
        }

        const reader = res.body?.getReader()
        if (!reader) throw new Error('Ollama returned an empty response body')
        const decoder = new TextDecoder()
        const splitter = new LineSplitter()

        let text = ''
        let thinking = ''
        let thinkingStartedAt: number | undefined
        const toolCalls: OllamaToolCall[] = []

        const handleLine = (line: string) => {
          const trimmed = line.trim()
          if (!trimmed) return
          let chunk: OllamaChatChunk
          try {
            chunk = JSON.parse(trimmed) as OllamaChatChunk
          } catch {
            return
          }
          if (chunk.error) throw new Error(chunk.error)
          const msg = chunk.message
          if (msg?.thinking) {
            if (thinkingStartedAt === undefined) thinkingStartedAt = Date.now()
            thinking += msg.thinking
            opts.onEvent({ kind: 'thinkingDelta', text: msg.thinking })
          }
          if (msg?.content) {
            text += msg.content
            opts.onEvent({ kind: 'textDelta', text: msg.content })
          }
          if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
            toolCalls.push(...msg.tool_calls)
          }
          if (typeof chunk.prompt_eval_count === 'number' && chunk.prompt_eval_count > 0) {
            lastPromptTokens = chunk.prompt_eval_count
            totalInputTokens += chunk.prompt_eval_count
          }
          if (typeof chunk.eval_count === 'number' && chunk.eval_count > 0) {
            totalOutputTokens += chunk.eval_count
          }
        }

        while (true) {
          const { done: eof, value } = await reader.read()
          if (eof) break
          for (const line of splitter.push(decoder.decode(value, { stream: true }))) handleLine(line)
        }
        for (const line of splitter.flush()) handleLine(line)

        if (thinking) {
          opts.onEvent({ kind: 'thinking', text: thinking, startedAt: thinkingStartedAt })
        }
        if (text) {
          opts.onEvent({ kind: 'assistantText', text })
        }
        if (lastPromptTokens > 0) {
          opts.onEvent({ kind: 'context', model: opts.model, tokens: lastPromptTokens })
        }

        messages.push({
          role: 'assistant',
          content: text,
          ...(thinking ? { thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        })

        if (toolCalls.length === 0) break

        for (const tc of toolCalls) {
          if (stopped || ac.signal.aborted) break
          const toolId = `ollama-tool-${randomUUID().slice(0, 8)}`
          const toolName = tc.function?.name || 'unknown'
          const toolArgs = parseArgs(tc.function?.arguments)
          opts.onEvent({ kind: 'toolUse', id: toolId, name: toolName, input: toolArgs })
          const out = await runTool(toolName, toolArgs, opts.cwd, opts.env ?? process.env, ac.signal)
          opts.onEvent({ kind: 'toolResult', toolUseId: toolId, content: out.content, isError: out.isError })
          messages.push({ role: 'tool', tool_name: toolName, content: out.content })
        }
      }

      saveSession(opts.dataDir, sessionId, messages)
      const cost: RunCost | null =
        totalInputTokens > 0 || totalOutputTokens > 0
          ? {
              totalUsd: 0,
              models: {
                [opts.model]: {
                  input: totalInputTokens,
                  output: totalOutputTokens,
                  cacheRead: 0,
                  cacheWrite: 0,
                  costUsd: null
                }
              }
            }
          : null
      const result: ResultEvent = {
        kind: 'result',
        subtype: stopped ? 'interrupted' : 'success',
        isError: false,
        numTurns,
        sessionId,
        denials: [],
        windows: {},
        uuid: null,
        cost
      }
      opts.onEvent(result)
      return { exitCode: 0, signal: null, stderr: '', spawnError: null, result, stopped }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (stopped || ac.signal.aborted) {
        const result: ResultEvent = {
          kind: 'result',
          subtype: 'interrupted',
          isError: false,
          numTurns,
          sessionId,
          denials: [],
          windows: {},
          uuid: null,
          cost: null
        }
        opts.onEvent(result)
        return { exitCode: 0, signal: 'SIGTERM', stderr: '', spawnError: null, result, stopped: true }
      }
      const result: ResultEvent = {
        kind: 'result',
        subtype: 'error',
        isError: true,
        numTurns,
        sessionId,
        denials: [],
        windows: {},
        uuid: null,
        cost: null
      }
      opts.onEvent(result)
      return { exitCode: 1, signal: null, stderr: msg, spawnError: null, result, stopped: false }
    }
  })()

  return {
    stop() {
      stopped = true
      ac.abort()
    },
    send() {
      return false
    },
    done
  }
}
