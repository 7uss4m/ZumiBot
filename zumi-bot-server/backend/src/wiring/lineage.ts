import { LineageService } from '../core/lineage/lineageService'
import type { ChatStore } from '../core/store/chatStore'
import type { Git } from '../core/git/git'
import type { GitChangesService } from '../core/git/changes'
import type { SnapshotStore } from '../core/files/snapshotStore'
import type { UsageStore } from '../core/usage/usageStore'
import type { WiringContext } from './context'
export function wireLineage(
  ctx: Pick<WiringContext, 'undo'>,
  needs: { chats: ChatStore; git: Git; changes: GitChangesService; snapshots: SnapshotStore; usage: UsageStore }
) {
  const service = new LineageService(needs)
  const unwatch = needs.chats.observeHistory((id, items) => service.note(id, items))
  ctx.undo.push('lineage', async () => {
    unwatch()
  })
  return service
}
