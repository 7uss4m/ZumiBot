import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_CORE_TOOLS, localMaxOutput, type LocalTools } from '@zumibot/shared/localModels'
import { mergeInlineJson } from '../chat/claudeRunner'

export interface LocalLaunch {
  /** The relay's (localRelay.ts), never the model server's address or token. */
  address: string
  secret: string
  model: string
  context: number
  tools: LocalTools
  agent: { name: string; description: string; body: string }
}

// Every provider setting, and every CLI switch: one of them picks another provider, another turns on telemetry that can carry
// prompts. Only the ones that say where things are stay.
const DROPPED = /^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE$)/i
const KEPT = new Set(['CLAUDE_CODE_TMPDIR', 'CLAUDE_CODE_GIT_BASH_PATH'])
const LOOPBACK = '127.0.0.1,localhost,::1'

const provider = (l: LocalLaunch): Record<string, string> => ({
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_BASE_URL: l.address,
  ANTHROPIC_AUTH_TOKEN: l.secret,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: l.model,
  CLAUDE_CODE_SUBAGENT_MODEL: l.model,
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(l.context),
  CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(localMaxOutput(l.context)),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
  // A CPU reads about 47 tokens a second, so a nearly full 32k window takes longer than the CLI's 10 minutes.
  API_TIMEOUT_MS: '1800000',
  CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1800000',
  CLAUDE_ENABLE_BYTE_WATCHDOG: '0'
})

/** The run's whole environment: nothing of the user's Claude sign-in or provider, and no proxy between the CLI and the relay. */
export function localRunEnv(base: NodeJS.ProcessEnv, l: LocalLaunch): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(Object.entries(base).filter(([k]) => KEPT.has(k) || !DROPPED.test(k)))
  const direct = [LOOPBACK, kept.NO_PROXY ?? kept.no_proxy].filter(Boolean).join(',')
  return { ...kept, NO_PROXY: direct, no_proxy: direct, ...provider(l) }
}

const settingsOf = (args: readonly string[]): string[] => args.flatMap((a, i) => (a === '--settings' ? [args[i + 1]] : []))

/** The run's settings: ZumiBot's own guards and hooks, and the relay again, since a settings `env` beats the process's. */
export const localSettings = (args: readonly string[], l: LocalLaunch): string =>
  mergeInlineJson([...settingsOf(args), JSON.stringify({ env: provider(l) })], '--settings')

/** `buildArgs`' arguments with the user's own configuration left out and the private files in. */
export function localArgs(args: readonly string[], l: LocalLaunch, files: { settings: string; agents: string }): string[] {
  const rest = args.filter((_, i) => !['--settings', '--model'].some((f) => args[i] === f || args[i - 1] === f))
  const [print, ...others] = rest
  // Right after -p: `--disallowedTools` takes every value after it, so it has to stay last.
  return [
    print,
    '--model',
    l.model,
    '--agents',
    files.agents,
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--settings',
    files.settings,
    '--tools',
    l.tools === 'core' ? LOCAL_CORE_TOOLS.join(',') : '',
    ...others
  ]
}

/** The files one run reads, in a folder of its own that only this user can open. */
export async function writeRunFiles(
  l: LocalLaunch,
  settings: string
): Promise<{ settings: string; agents: string; remove(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'zumibot-local-'))
  const remove = () => rm(dir, { recursive: true, force: true })
  const files = { settings: join(dir, 'settings.json'), agents: join(dir, 'agents.json') }
  const { name, description, body } = l.agent
  const prompt = [body.trim(), `You run on the model ${l.model}.`].filter(Boolean).join('\n\n')
  try {
    await writeFile(files.settings, settings, { mode: 0o600 })
    // The CLI drops an agent with no description.
    await writeFile(files.agents, JSON.stringify({ [name]: { description: description || name, prompt } }), { mode: 0o600 })
  } catch (err) {
    await remove()
    throw err
  }
  return { ...files, remove }
}
