import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { AcpHookGuard } from '../acp/acpRunner'
import { writeFileAtomic } from '../fsutil'
import type { HookRuntime } from '../isolation/sandboxSettings'
import { vaultGuardCommand, type GuardPaths } from '../vault/vaultGuard'
import { encodePrivate } from './grokPathGuard'

// The hooks ZumiBot gives a Grok run. Grok loads a plugin folder named on its argv for that one process and trusts it, and runs
// its `PreToolUse` hook before every other check: for reads it never asks about, MCP calls and a subagent's calls too. A failed
// hook lets a call run unless `failClosed` is set. Nothing is written in the user's `~/.grok`. The runner asks Grok for its
// loaded hooks before the prompt (acpRunner's `hookGuard`), since an organization's policy or a disabled hook would skip ours
// silently.

const TIMEOUT_SEC = 30
const SIDE_DENY = "echo 'No tools in a side answer' >&2; exit 2"

/**
 * One guard in a plugin folder of its own under `root`. `args` is Grok's argv with it: `--no-leader`, because a shared leader
 * process finds its own plugins and ignores the flag.
 */
function guardIn(root: string, name: string, command: string): AcpHookGuard {
  const dir = join(root, name)
  return {
    command,
    args: ['--permission-mode', 'default', 'agent', '--no-leader', '--plugin-dir', dir, 'stdio'],
    // Written before every run, so a changed file never outlives the run it was changed in.
    prepare: async () => {
      await fs.mkdir(join(dir, 'hooks'), { recursive: true, mode: 0o700 })
      const manifest = { name: `zumibot-${name}`, version: '1.0.0', description: 'ZumiBot keeps this agent off its private files.' }
      const hooks = { PreToolUse: [{ hooks: [{ type: 'command', command, timeout: TIMEOUT_SEC, failClosed: true }] }] }
      await writeFileAtomic(join(dir, 'plugin.json'), JSON.stringify(manifest), 0o600)
      await writeFileAtomic(join(dir, 'hooks', 'hooks.json'), JSON.stringify({ hooks }), 0o600)
    }
  }
}

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** The text test every engine's guard runs, then Grok's own path check (grokPathGuard.ts), which stands for Claude's deny rules. */
function vaultCommand(paths: GuardPaths & { connectorsFile: string }, hook: HookRuntime): string {
  const priv = encodePrivate({
    vault: [dirname(resolve(paths.keyFile)), resolve(paths.vaultFile), resolve(paths.connectorsFile)],
    audit: paths.auditDir === undefined ? [] : [resolve(paths.auditDir)]
  })
  const node = `${hook.electronNode ? 'ELECTRON_RUN_AS_NODE=1 ' : ''}${quote(hook.node)} ${quote(hook.entry)} ${priv}`
  return `c=$(cat); printf '%s' "$c" | ( ${vaultGuardCommand(paths, true)} ) || exit 2; printf '%s' "$c" | ${node}; [ $? -eq 0 ] && exit 0; exit 2`
}

/**
 * The vault guard of a turn and the block-all guard of a side run. None on Windows (no `sh` is sure to be there), and none in a
 * build without the path check: those runs get no keys.
 */
export function grokGuards(
  root: string,
  paths: GuardPaths & { connectorsFile: string },
  hook: HookRuntime | null
): { vault: AcpHookGuard | null; side: AcpHookGuard } | null {
  if (process.platform === 'win32') return null
  return { vault: hook && guardIn(root, 'vault-guard', vaultCommand(paths, hook)), side: guardIn(root, 'side-guard', SIDE_DENY) }
}

/** Env names Grok reads for itself (its sign-in, its endpoints, its hooks): an API key is never passed under one. */
export const isGrokOwnEnv = (name: string): boolean => /^(GROK|XAI|CURSOR)_/i.test(name)
