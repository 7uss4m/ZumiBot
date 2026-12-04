import { promises as fs } from 'node:fs'
import { uptime } from 'node:os'
import type { ExtensionsService } from '../core/extensions/extensionsService'
import { cliVersion, createDiagnostics, folderBytes } from '../core/diagnostics/diagnostics'
import type { WiringContext } from './context'

/** Settings › Diagnostics (docs/architecture/diagnostics.md): CLI versions, MCP health, disk and uptime. */
export function wireDiagnostics(
  ctx: Pick<WiringContext, 'dataDir' | 'home' | 'now'>,
  needs: {
    claude: { locate(): Promise<string | null> }
    codexLocate(): Promise<string | null>
    runEnv: { ready(): Promise<unknown>; env(): NodeJS.ProcessEnv }
    extensions: Pick<ExtensionsService, 'loadout'>
  }
) {
  const { runEnv } = needs
  const diagnostics = createDiagnostics({
    dataDir: ctx.dataDir,
    home: ctx.home,
    locateClaude: () => needs.claude.locate(),
    locateCodex: () => needs.codexLocate(),
    // The run env, so a CLI found through the user's shell PATH runs as it does for a chat.
    version: async (bin) => {
      await runEnv.ready()
      return cliVersion(bin, runEnv.env())
    },
    // The same probe and cache as Settings › Claude Code for the home folder, with no agent.
    loadout: (folder, refresh) => needs.extensions.loadout(folder, null, refresh),
    statfs: (p) => fs.statfs(p),
    folderBytes,
    serverUptimeSec: () => process.uptime(),
    hostUptimeSec: () => uptime(),
    now: () => ctx.now()
  })
  return { diagnostics }
}
