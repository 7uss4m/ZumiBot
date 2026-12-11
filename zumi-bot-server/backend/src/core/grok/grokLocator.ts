import { defaultLocateDeps, locateBin, loginShellWhich, type LocateDeps } from '../chat/claudeLocator'

/** The same search as `locateClaude` and `locateAgy`, for the Grok Build `grok` binary. */
export const locateGrok = (d: LocateDeps): Promise<string | null> => locateBin('grok', d)

/**
 * `ZUMIBOT_GROK_BIN` is the override unless one is given; it is a user setting, so production reads it too.
 * `pathEnv` is the interactive shell's PATH: `grok` is usually under `~/.local/bin`, which a desktop-launched
 * server's own PATH may not include.
 */
export function defaultGrokLocateDeps(override: string | null, pathEnv?: string): LocateDeps {
  return {
    ...defaultLocateDeps(override ?? (process.env.ZUMIBOT_GROK_BIN?.trim() || null)),
    ...(pathEnv !== undefined ? { pathEnv } : {}),
    loginShellWhich: () => loginShellWhich('grok')
  }
}
