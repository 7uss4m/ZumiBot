import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { zumiBotDenyRules } from '../core/agents/zumiBot'
import { constants as fsConstants, existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveBrowserRuntime } from '../core/browser/browserRuntime'
import { ChatTmp } from '../core/chat/chatTmp'
import { pauseHookOf } from '../core/chat/pauseSettings'
import { codexPauseHook } from '../core/codex/codexHooks'
import { SNAPSHOT_MAX_BYTES } from '../core/files/snapshotStore'
import type { WiringContext } from './context'

/** What every chat run gets from the server: its temp folder, the pause hook, and a bounded reader for edited files. */
export function wireChatRuntime(ctx: Pick<WiringContext, 'dataDir'>) {
  // Each chat's CLAUDE_CODE_TMPDIR, kept in the data dir so an agent's working files survive a reboot (never synced).
  const tmp = new ChatTmp(join(ctx.dataDir, 'claude-tmp'))
  // The pause hook every main run gets, resolved once like the bridges. Without it runs are as before, and Pause is
  // refused (ChatService.canPause), since nothing would block new tool calls. Codex's comes from the same entry, so a
  // server has both or neither.
  const pauseHooks = (() => {
    try {
      const rt = resolveBrowserRuntime()
      const claude = pauseHookOf(rt, existsSync)
      const codex = codexPauseHook(rt, existsSync)
      return claude && codex ? { claude, codex } : null
    } catch {
      return null
    }
  })()
  if (!pauseHooks) console.error('pause hook unavailable: Pause is refused')
  // A subagent's edited file: a regular file only (no FIFO or device can block the turn), read at most one byte past the cap.
  // O_NONBLOCK, so opening a FIFO returns at once and the stat check can refuse it.
  const readFile = async (path: string): Promise<Buffer> => {
    const fh = await open(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK)
    try {
      if (!(await fh.stat()).isFile()) throw new Error('not a regular file')
      const buf = Buffer.alloc(SNAPSHOT_MAX_BYTES + 1)
      let n = 0
      while (n < buf.length) {
        const { bytesRead } = await fh.read(buf, n, buf.length - n, n)
        if (bytesRead === 0) break
        n += bytesRead
      }
      return buf.subarray(0, n)
    } finally {
      await fh.close()
    }
  }
  return { tmp, pauseHooks, readFile }
}

/**
 * The CLI's in-session schedulers. Each run ends at its reply (`claudeRunner` closes stdin at `result`), so a job they set
 * dies with it while the agent tells the user it is set. Reminders go through `mcp__zumibot_todos__remind`, checks through `watch`.
 */
export const SESSION_SCHEDULER_TOOLS = ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'] as const

/** The tools a run of this agent may never use: the session schedulers for every agent, plus Zumi Bot's deny rules. */
export function disallowedToolsOf(agentsDir: string) {
  return (n: string): string[] => [...SESSION_SCHEDULER_TOOLS, ...(n === ZUMI_BOT_NAME ? zumiBotDenyRules(agentsDir) : [])]
}
