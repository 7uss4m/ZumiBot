import { join } from 'node:path'
import { runAutoskill } from '../core/autoskill/autoskillCall'
import { AutoskillService } from '../core/autoskill/autoskillService'
import { AutoskillStore } from '../core/autoskill/autoskillStore'
import type { ChatStore } from '../core/store/chatStore'
import type { SettingsStore } from '../core/store/settingsStore'
import type { UsageService } from '../core/usage/usageService'
import type { WiringContext } from './context'
import type { ClaudeLocator, RunEnv } from './engines'

export interface AutoskillNeeds {
  chats: ChatStore
  settings: Pick<SettingsStore, 'get'>
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordAutoskill'>
  /** Existing user skill names; late, since the extensions service is built further down. */
  skillNames(): Promise<string[]>
}

/** Autoskill (docs/architecture/autoskill.md): a sweep finds repeated multi-step requests and offers each as a skill or /command. */
export function wireAutoskill(ctx: Pick<WiringContext, 'dataDir' | 'home' | 'broadcast'>, needs: AutoskillNeeds) {
  const { claude, runEnv } = needs
  // An empty payload: an offer's text never rides an event, the tab asks autoskill:list.
  const autoskillChanged = (): void => ctx.broadcast({ event: 'autoskill:changed', payload: {} })
  const autoskill = new AutoskillService({
    store: new AutoskillStore(join(ctx.dataDir, 'autoskill.json')),
    chats: needs.chats,
    enabled: async () => (await needs.settings.get()).autoskill,
    skillNames: () => needs.skillNames(),
    read: async (input, signal) => {
      const bin = await claude.locate()
      if (!bin) return null
      await runEnv.ready()
      // No tools and no session: the home folder is only where the call starts.
      return runAutoskill({
        source: 'open', // The sweep excludes private chats before collecting requests.
        bin,
        cwd: ctx.home,
        env: runEnv.env(),
        input,
        signal,
        onCost: (c, id) => needs.usage.recordAutoskill(c, id, Date.now())
      })
    },
    changed: autoskillChanged,
    now: () => Date.now()
  })
  return { autoskill }
}
