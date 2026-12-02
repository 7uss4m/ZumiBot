import { join } from 'node:path'
import { userInfo } from 'node:os'
import { AccountService, claudeConfigFile } from '../core/claudeAccount'
import { CodexUsage } from '../core/codex/codexAccount'
import type { CodexRunOptions } from '../core/codex/codexRunner'
import type { WiringContext } from './context'
import type { RunEnv } from './engines'

/** The rail's Usage popover: the Claude account's readings and Codex's, and the env a Codex run gets. */
export function wireAccount(ctx: Pick<WiringContext, 'dataDir'>, needs: { runEnv: Pick<RunEnv, 'env'> }) {
  const { runEnv } = needs
  const account = new AccountService({
    configFile: claudeConfigFile(),
    usageFile: join(ctx.dataDir, 'usage.json'),
    osUser: () => userInfo().username,
    now: () => Date.now()
  })
  const codexUsage = new CodexUsage(() => Date.now())
  // The shell's env under a Codex run's own, and under its hook pre-flight's when it has one (that one lacks the agent's keys).
  const codexEnvs = (o: CodexRunOptions): CodexRunOptions => ({
    ...o,
    env: { ...runEnv.env(), ...o.env },
    ...(o.hookTrustEnv ? { hookTrustEnv: { ...runEnv.env(), ...o.hookTrustEnv } } : {})
  })
  return { account, codexUsage, codexEnvs }
}
