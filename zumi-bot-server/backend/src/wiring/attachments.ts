import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { AttachmentStore } from '../core/attachments/attachmentStore'
import { SnapshotStore } from '../core/files/snapshotStore'
import { createItemsFeed } from '../rpc/itemsFeed'
import type { WiringContext } from './context'

/** The chat items feed, uploaded attachments and the Files panel's snapshots (docs/architecture/files-panel.md). */
export function wireAttachments(ctx: Pick<WiringContext, 'dataDir'>) {
  const feed = createItemsFeed()
  const files = new AttachmentStore(join(ctx.dataDir, 'attachments'), () => randomUUID())
  const snapshots = new SnapshotStore(join(ctx.dataDir, 'file-snapshots'))
  return { feed, files, snapshots }
}
