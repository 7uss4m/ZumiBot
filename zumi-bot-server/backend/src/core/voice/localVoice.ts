import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { VoiceCheck, VoiceFormat, VoiceLang, VoiceLocal } from '@zumibot/shared/voice'
import { CLEAN_SYSTEM, CLEAN_TIMEOUT_MS, looksCleaned, type Cleaner } from './cleaner'
import { VOICE_TIMEOUT_MS, type TranscribeResult, type Transcriber } from './transcriber'

const IDLE_KILL_MS = 10 * 60_000

function resolveScriptPath(): string | null {
  const fromEnv = (process.env['ZUMIBOT_VOICE_ENGINE_DIR'] ?? process.env['ZUMIBOT_JARVIS_DIR'])?.trim()
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    ...(fromEnv ? [join(resolve(fromEnv), 'transcribe_clip.py')] : []),
    resolve(here, '..', 'voice-engine', 'transcribe_clip.py'),
    resolve(here, '..', '..', '..', '..', 'voice-engine', 'transcribe_clip.py'),
    resolve(here, '..', '..', '..', 'voice-engine', 'transcribe_clip.py'),
    resolve(process.cwd(), 'voice-engine', 'transcribe_clip.py'),
    resolve(here, '..', '..', '..', '..', 'jarvis-voice', 'transcribe_clip.py'),
    resolve(process.cwd(), 'jarvis-voice', 'transcribe_clip.py')
  ]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return null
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

function hasLocalModel(kind: string): boolean {
  const cacheHome = process.env['XDG_CACHE_HOME'] || join(homedir(), '.cache')
  const dataHome = process.env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share')
  const files =
    kind === 'canary-180m'
      ? [
          join(cacheHome, 'jarvis', 'canary-180m-flash-q4_k_m.gguf'),
          join(dataHome, 'com.pais.handy', 'models', 'canary-180m-flash-q4_k_m.gguf'),
          join(dataHome, 'zumibot', 'models', 'canary-180m-flash-q4_k_m.gguf'),
          join(cacheHome, 'jarvis', 'Qwen3-ASR-0.6B-Q4_K_M.gguf'),
          join(dataHome, 'zumibot', 'models', 'Qwen3-ASR-0.6B-Q4_K_M.gguf')
        ]
      : [
          join(cacheHome, 'jarvis', 'Qwen3-ASR-0.6B-Q4_K_M.gguf'),
          join(dataHome, 'zumibot', 'models', 'Qwen3-ASR-0.6B-Q4_K_M.gguf')
        ]
  return files.some((f) => existsSync(f))
}

interface PendingJob {
  resolve(res: { ok: boolean; text?: string; error?: string }): void
}

export interface LocalVoiceDeps {
  local(): Promise<VoiceLocal>
  fetch?: typeof fetch
  timeoutMs?: number
  log?(line: string): void
}

/** Local speech-to-text via warm Python daemon (ffmpeg + Qwen3-ASR / Canary 180M). */
export function createLocalTranscriber(d: LocalVoiceDeps): Transcriber {
  const log = d.log ?? ((l: string) => console.error(l))
  const timeoutMs = d.timeoutMs ?? VOICE_TIMEOUT_MS

  let proc: ChildProcess | null = null
  let readyPromise: Promise<void> | null = null
  let buf = ''
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  const pending = new Map<string, PendingJob>()

  const failAll = (reason: string) => {
    for (const [, job] of pending) job.resolve({ ok: false, error: reason })
    pending.clear()
  }

  const bumpIdle = () => {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      if (proc && pending.size === 0) {
        try {
          proc.kill('SIGTERM')
        } catch {
          // ignore
        }
        proc = null
        readyPromise = null
      }
    }, IDLE_KILL_MS)
    idleTimer.unref?.()
  }

  const ensureDaemon = async (): Promise<ChildProcess> => {
    if (proc && proc.exitCode === null && readyPromise) {
      await readyPromise
      return proc
    }
    const python = resolvePythonBin()
    const script = resolveScriptPath()
    if (!python || !script) throw new Error('local voice runtime not installed')

    const child = spawn(python, [script, '--daemon'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1' }
    })
    proc = child
    buf = ''

    readyPromise = new Promise<void>((res, rej) => {
      let settled = false
      const onLine = (line: string) => {
        if (!line) return
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        if (msg.ready === true && !settled) {
          settled = true
          res()
          return
        }
        const id = typeof msg.id === 'string' ? msg.id : ''
        const job = pending.get(id)
        if (job) {
          pending.delete(id)
          job.resolve({
            ok: msg.ok === true,
            text: typeof msg.text === 'string' ? msg.text : undefined,
            error: typeof msg.error === 'string' ? msg.error : undefined
          })
        }
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let idx = buf.indexOf('\n')
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          onLine(line)
          idx = buf.indexOf('\n')
        }
      })

      child.on('error', (err) => {
        if (!settled) {
          settled = true
          rej(err)
        }
        proc = null
        readyPromise = null
        failAll('daemon error')
      })

      child.on('exit', () => {
        if (!settled) {
          settled = true
          rej(new Error('local voice daemon exited'))
        }
        if (proc === child) {
          proc = null
          readyPromise = null
        }
        failAll('daemon exited')
      })
    })

    await readyPromise
    return child
  }

  return {
    transcribe: async (audio: Buffer, format: VoiceFormat, lang: VoiceLang, signal?: AbortSignal): Promise<TranscribeResult> => {
      const cfg = await d.local()
      if (!resolvePythonBin() || !resolveScriptPath() || !hasLocalModel(cfg.sttModel)) {
        log(`voice(local): runtime or model missing (${audio.length} bytes)`)
        return { ok: false, error: 'off' }
      }
      const ext = format === 'm4a' ? 'm4a' : format
      const tmpPath = join(tmpdir(), `zumibot-clip-${randomUUID()}.${ext}`)
      try {
        await fs.writeFile(tmpPath, audio, { mode: 0o600 })
        if (signal?.aborted) return { ok: false, error: 'upstream' }
        const child = await ensureDaemon()
        const id = randomUUID()
        const res = await new Promise<{ ok: boolean; text?: string; error?: string; timedOut?: boolean }>((resolveJob) => {
          const timer = setTimeout(() => {
            pending.delete(id)
            resolveJob({ ok: false, timedOut: true })
          }, timeoutMs)
          const onAbort = () => {
            clearTimeout(timer)
            pending.delete(id)
            resolveJob({ ok: false, error: 'aborted' })
          }
          signal?.addEventListener('abort', onAbort, { once: true })
          pending.set(id, {
            resolve: (r) => {
              clearTimeout(timer)
              signal?.removeEventListener('abort', onAbort)
              resolveJob(r)
            }
          })
          child.stdin?.write(`${JSON.stringify({ id, path: tmpPath, lang, model: cfg.sttModel, prompt: cfg.sttPrompt })}\n`)
        })
        bumpIdle()
        if (res.timedOut) {
          log(`voice(local): timed out (${audio.length} bytes)`)
          return { ok: false, error: 'timeout' }
        }
        if (!res.ok) {
          if (!signal?.aborted) log(`voice(local): failed (${audio.length} bytes)`)
          return { ok: false, error: 'upstream' }
        }
        return { ok: true, text: (res.text ?? '').trim() }
      } catch (err) {
        if (!signal?.aborted) log(`voice(local): error (${err instanceof Error ? err.name : 'error'}, ${audio.length} bytes)`)
        return { ok: false, error: 'upstream' }
      } finally {
        void fs.unlink(tmpPath).catch(() => {})
      }
    },

    check: async (): Promise<VoiceCheck> => {
      const cfg = await d.local()
      if (!resolvePythonBin() || !resolveScriptPath() || !hasLocalModel(cfg.sttModel)) {
        return { ok: false, reason: 'local-missing' }
      }
      return { ok: true }
    }
  }
}

/** Local transcript cleanup via Ollama (/api/chat, think: false). Never throws; returns null on failure. */
export function createLocalCleaner(d: LocalVoiceDeps): Cleaner {
  const fetchFn = d.fetch ?? fetch
  const log = d.log ?? ((l: string) => console.error(l))
  const timeoutMs = d.timeoutMs ?? CLEAN_TIMEOUT_MS

  return {
    rewrite: async (text, signal) => {
      const cfg = await d.local()
      const base = cfg.ollamaUrl.replace(/\/+$/, '')
      const size = `${text.length} chars`
      const timeout = AbortSignal.timeout(timeoutMs)
      const both = signal ? AbortSignal.any([signal, timeout]) : timeout
      const failed = (what: string): null => {
        if (timeout.aborted) log(`voice(local): clean timed out (${size})`)
        else if (!signal?.aborted) log(`voice(local): clean ${what} (${size})`)
        return null
      }
      try {
        const res = await fetchFn(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: cfg.ollamaModel,
            stream: false,
            think: false,
            options: { temperature: 0.1 },
            messages: [
              { role: 'system', content: CLEAN_SYSTEM },
              { role: 'user', content: `<transcript>\n${text}\n</transcript>` }
            ]
          }),
          signal: both
        })
        if (!res.ok) {
          void res.body?.cancel().catch(() => {})
          return failed(`HTTP ${res.status}`)
        }
        let body: unknown
        try {
          body = JSON.parse(await res.text())
        } catch {
          return failed('answer was not JSON')
        }
        const rawContent = (body as { message?: { content?: unknown } } | null)?.message?.content
        if (typeof rawContent !== 'string') return failed('answer had no text')
        const out = rawContent.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
        return looksCleaned(text, out) ? out : failed('answer did not look like a cleaned transcript')
      } catch (err) {
        return failed(`request failed (${err instanceof Error ? err.name : 'error'})`)
      }
    }
  }
}
