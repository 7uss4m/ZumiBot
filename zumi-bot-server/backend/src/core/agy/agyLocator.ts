import { defaultLocateDeps, locateBin, loginShellWhich, type LocateDeps } from '../chat/claudeLocator'

/** The same search as `locateClaude` and `locateCodex`, for the Antigravity `agy` binary. */
export const locateAgy = (d: LocateDeps): Promise<string | null> => locateBin('agy', d)

/**
 * `ZUMIBOT_AGY_BIN` is the override unless one is given; it is a user setting, so production reads it too.
 * `pathEnv` is the interactive shell's PATH: `agy` is usually under `~/.local/bin`, which a desktop-launched
 * server's own PATH may not include.
 */
export function defaultAgyLocateDeps(override: string | null, pathEnv?: string): LocateDeps {
  return {
    ...defaultLocateDeps(override ?? (process.env.ZUMIBOT_AGY_BIN?.trim() || null)),
    ...(pathEnv !== undefined ? { pathEnv } : {}),
    loginShellWhich: () => loginShellWhich('agy')
  }
}
